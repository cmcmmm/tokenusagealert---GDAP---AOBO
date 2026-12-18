import { describe, expect, it, vi } from 'vitest'
import { ArmSubscriptionDiscovery } from './authorization.js'
import { CspSubscriptionDiscovery, cspUsageToken } from './csp.js'
import type { AuthorizationSyncRun } from '@tokenusagealert/schemas'

const managing = '11111111-1111-4111-8111-111111111111'
const customer = '22222222-2222-4222-8222-222222222222'
const subscription = {
  subscriptionId: '33333333-3333-4333-8333-333333333333', displayName: 'Customer subscription',
  tenantId: customer, state: 'Enabled',
}
const credential = { async getToken() { return { token: 'test-only-not-a-real-token' } } }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'retry-after': '0' } })

describe('CSP delegated access', () => {
  const host = '44444444-4444-4444-8444-444444444444'
  const missing = '55555555-5555-4555-8555-555555555555'
  const denied = '66666666-6666-4666-8666-666666666666'
  const auth = { tenantId: managing, clientId: host, clientSecret: 'fixture', refreshToken: 'fixture' }
  it('follows both directories, reports inaccessible customers and restricts collection to verified subscription IDs', async () => {
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input))
      const headers = new Headers(init?.headers)
      if (url.hostname === 'login.microsoftonline.com') {
        if (url.pathname.includes(customer)) {
          expect(new URLSearchParams(String(init?.body)).get('scope')).toBe('https://management.azure.com//.default')
        }
        if (url.pathname.includes(denied)) return json({ error_codes: [65001], error_description: 'private' }, 400)
        return json({ access_token: url.pathname.split('/')[1] })
      }
      if (url.hostname === 'api.partnercenter.microsoft.com') {
        if (headers.get('MS-ContinuationToken') === 'second') return json({ items: [{ id: denied }, { id: missing }] })
        return json({ items: [{ id: customer, companyProfile: { companyName: 'CSP customer' } }],
          links: { next: { uri: '/v1/customers?seekOperation=Next', headers: [{ key: 'MS-ContinuationToken', value: 'second' }] } } })
      }
      if (url.hostname === 'graph.microsoft.com') {
        if (url.searchParams.has('next')) return json({ value: [{ customer: { tenantId: denied }, status: 'active' }] })
        return json({ value: [{ customer: { tenantId: customer }, status: 'active' },
          { customer: { tenantId: missing }, status: 'active', endDateTime: '2020-01-01T00:00:00Z' }],
          '@odata.nextLink': `${url.origin}${url.pathname}?next=1` })
      }
      expect(headers.get('authorization')).toBe(`Bearer ${customer}`)
      return json({ value: [subscription, { ...subscription, tenantId: host }] })
    })
    const discovery = new CspSubscriptionDiscovery(host, async () => auth, fetcher)
    expect(await discovery.listVisibleSubscriptions()).toEqual([subscription])
    expect(discovery.cspCustomers).toMatchObject([
      { tenantId: customer, displayName: 'CSP customer', arm: 'accessible' },
      { tenantId: denied, arm: 'denied', detail: expect.stringContaining('AADSTS65001') },
      { tenantId: missing, gdap: 'missing', arm: 'notChecked' },
    ])
    expect(JSON.stringify(discovery.cspCustomers)).not.toContain('private')
    expect(fetcher.mock.calls.some(([input]) => String(input).includes(missing))).toBe(false)
    const now = new Date().toISOString()
    const run: AuthorizationSyncRun = { schemaVersion: 1, status: 'succeededWithWarnings', runId: host,
      startedAtUtc: now, finishedAtUtc: now, visibleSubscriptionCount: 1, discoveredTenantCount: 1,
      updatedTenantCount: 1, errors: [], cspCustomers: discovery.cspCustomers }
    const get = cspUsageToken(auth, run, fetcher)
    const ids = new Set([subscription.subscriptionId])
    const signal = AbortSignal.timeout(5000)
    await expect(get(customer, ids, signal)).resolves.toEqual({ token: customer })
    await expect(get(denied, ids, signal)).rejects.toThrow()
    await expect(get(customer, new Set([missing]), signal)).rejects.toThrow()
    expect(() => cspUsageToken(auth, { ...run, status: 'failed' })).toThrow()
    expect(() => cspUsageToken(auth, { ...run, finishedAtUtc: '2020-01-01T00:00:00Z' })).toThrow()
  })

  it('does not mistake a Graph outage for revoked GDAP or forward tokens to a foreign page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ access_token: 'fixture' }))
      .mockResolvedValueOnce(json({ items: [{ id: customer }] }))
      .mockResolvedValueOnce(json({ access_token: 'fixture' }))
      .mockResolvedValueOnce(json({ value: [], '@odata.nextLink': 'https://wrong.example/v1.0/tenantRelationships/delegatedAdminRelationships' }))
    const discovery = new CspSubscriptionDiscovery(host, async () => auth, fetcher)
    await expect(discovery.listVisibleSubscriptions()).rejects.toThrow(/Graph/)
    expect(discovery.cspCustomers).toMatchObject([{ tenantId: customer, gdap: 'unknown', arm: 'notChecked' }])
    expect(fetcher).toHaveBeenCalledTimes(4)
  })
})

describe('authorization discovery evidence', () => {
  it('keeps disabled subscriptions visible and follows every page before returning a complete snapshot', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ value: [{ ...subscription, state: 'Disabled' }], nextLink: 'https://management.azure.com/subscriptions?api-version=2022-12-01&$skiptoken=next' }))
      .mockResolvedValueOnce(json({ value: [{ ...subscription, subscriptionId: '44444444-4444-4444-8444-444444444444' }], nextLink: null }))
    const source = new ArmSubscriptionDiscovery(managing, undefined, { fetcher, credential })
    const values = await source.listVisibleSubscriptions()
    expect(values.map((item) => item.state)).toEqual(['Disabled', 'Enabled'])
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('rejects a failed second page, unsafe nextLink and repeated pagination', async () => {
    for (const nextLink of ['https://untrusted.example/subscriptions', 'https://management.azure.com/subscriptions?api-version=2022-12-01']) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ value: [subscription], nextLink }))
      await expect(new ArmSubscriptionDiscovery(managing, undefined, { fetcher, credential }).listVisibleSubscriptions()).rejects.toThrow()
    }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ value: [subscription], nextLink: 'https://management.azure.com/subscriptions?$skiptoken=next' }))
      .mockResolvedValue(json({ error: { code: 'ServerBusy' } }, 503))
    await expect(new ArmSubscriptionDiscovery(managing, undefined, { fetcher, credential }).listVisibleSubscriptions()).rejects.toThrow(/503/)
  })

  it.each([[403, 'AuthorizationFailed'], [404, 'SubscriptionNotFound']] as const)(
    'recognizes an independent access-loss check (%s/%s)', async (status, code) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ error: { code } }, status))
      const source = new ArmSubscriptionDiscovery(managing, undefined, { fetcher, credential })
      expect(await source.verifyMissingSubscription(subscription.subscriptionId, customer)).toEqual({ status: 'removed' })
      expect(fetcher.mock.calls[0]?.[1]?.method).not.toBe('DELETE')
    },
  )

  it.each([[401, 'InvalidAuthenticationToken'], [403, 'ForbiddenByPolicy'], [404, 'InvalidResourceType'], [429, 'TooManyRequests'], [500, 'InternalError']] as const)(
    'does not treat HTTP %s/%s as proof of revoked authorization', async (status, code) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json({ error: { code } }, status))
      await expect(new ArmSubscriptionDiscovery(managing, undefined, { fetcher, credential })
        .verifyMissingSubscription(subscription.subscriptionId, customer)).rejects.toThrow()
    },
  )

  it('retains a subscription when a direct GET proves it is still accessible', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(subscription))
    expect(await new ArmSubscriptionDiscovery(managing, undefined, { fetcher, credential })
      .verifyMissingSubscription(subscription.subscriptionId, customer)).toMatchObject({ status: 'visible', subscription })
  })

  it('recognizes the Lighthouse wrong-tenant response only after a complete same-identity discovery proves absence', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input))
      return url.pathname === '/subscriptions'
        ? json({ value: [], nextLink: null })
        : json({ error: { code: 'InvalidAuthenticationTokenTenant' } }, 401)
    })
    const source = new ArmSubscriptionDiscovery(managing, undefined, { fetcher, credential })
    await expect(source.verifyMissingSubscription(subscription.subscriptionId, customer)).rejects.toThrow(/401/)
    await source.listVisibleSubscriptions()
    expect(await source.verifyMissingSubscription(subscription.subscriptionId, customer)).toEqual({ status: 'removed' })
    await expect(source.verifyMissingSubscription(subscription.subscriptionId, managing)).rejects.toThrow(/401/)
  })

  it('does not use an older successful snapshot when the next enumeration fails', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ value: [], nextLink: null }))
      .mockResolvedValueOnce(json({ error: { code: 'InvalidAuthenticationToken' } }, 401))
      .mockResolvedValueOnce(json({ error: { code: 'InvalidAuthenticationTokenTenant' } }, 401))
    const source = new ArmSubscriptionDiscovery(managing, undefined, { fetcher, credential })
    await source.listVisibleSubscriptions()
    await expect(source.listVisibleSubscriptions()).rejects.toThrow(/401/)
    await expect(source.verifyMissingSubscription(subscription.subscriptionId, customer)).rejects.toThrow(/401/)
  })
})
