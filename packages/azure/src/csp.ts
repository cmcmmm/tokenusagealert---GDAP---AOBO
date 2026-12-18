import { randomUUID } from 'node:crypto'
import { ManagedIdentityCredential } from '@azure/identity'
import { mapConcurrent } from '@tokenusagealert/domain'
import { TenantIdSchema, type AuthorizationSyncRun, type CspCustomer } from '@tokenusagealert/schemas'
import { z } from 'zod'
import { ArmSubscriptionDiscovery, SubscriptionListError, type SubscriptionDiscovery, type VisibleSubscription } from './authorization.js'

const partner = 'https://api.partnercenter.microsoft.com'
const graph = 'https://graph.microsoft.com'
// ARM's resource identifier includes the trailing slash, giving the v2 scope a double slash.
const arm = 'https://management.azure.com/'
const secretSchema = z.object({
  tenantId: TenantIdSchema, clientId: TenantIdSchema, clientSecret: z.string().min(1), refreshToken: z.string().min(1),
})
type Delegation = z.infer<typeof secretSchema>

export async function readCspDelegation(vaultName: string, identityClientId: string): Promise<Delegation> {
  if (!/^[a-z][a-z0-9-]{2,23}$/i.test(vaultName)) throw new Error('CSP Key Vault 名称无效。')
  const identity = new ManagedIdentityCredential({ clientId: z.uuid().parse(identityClientId) })
  const access = await identity.getToken('https://vault.azure.net/.default')
  const response = await fetch(`https://${vaultName}.vault.azure.net/secrets/csp-sam?api-version=7.4`, {
    headers: { authorization: `Bearer ${access.token}` }, redirect: 'error', signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw new Error(`无法读取 CSP Key Vault（HTTP ${response.status}），检查 csp-sam、网络和 Collector RBAC。`)
  const secret = z.object({ value: z.string(), attributes: z.object({ exp: z.number() }) }).safeParse(await response.json())
  if (!secret.success || secret.data.attributes.exp * 1000 <= Date.now()) {
    throw new Error('CSP 凭据缺少有效期限或已过期，请重新执行授权脚本。')
  }
  try {
    return secretSchema.parse(JSON.parse(secret.data.value))
  } catch {
    throw new Error('CSP Key Vault 凭据格式不正确，请重新执行授权脚本。')
  }
}

class DelegationError extends Error {
  constructor(readonly denied: boolean, message: string) { super(message) }
}

async function delegatedToken(auth: Delegation, tenantId: string, resource: string, signal: AbortSignal, fetcher: typeof fetch) {
  const tenant = TenantIdSchema.parse(tenantId)
  const response = await fetcher(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    body: new URLSearchParams({
      client_id: auth.clientId, client_secret: auth.clientSecret, grant_type: 'refresh_token',
      refresh_token: auth.refreshToken, scope: `${resource}/.default`,
    }),
  })
  if (!response.ok) {
    const result = z.object({ error_codes: z.array(z.number().int()).optional() }).safeParse(await response.json())
    const code = result.success ? result.data.error_codes?.[0] : undefined
    throw new DelegationError([400, 401, 403].includes(response.status),
      `${resource} 委托认证失败（${code ? `AADSTS${code}` : `HTTP ${response.status}`}），检查应用同意、MFA、条件访问和凭据有效期。`)
  }
  const result = z.object({ access_token: z.string().min(1) }).safeParse(await response.json())
  if (!result.success) throw new Error('Entra 委托认证响应不完整。')
  return { token: result.data.access_token }
}

const partnerPage = z.object({
  items: z.array(z.object({
    id: TenantIdSchema,
    companyProfile: z.object({ tenantId: TenantIdSchema.nullish(), companyName: z.string().nullish() }).nullish(),
  })),
  links: z.object({ next: z.object({
    uri: z.string().min(1),
    headers: z.array(z.object({ key: z.string(), value: z.string() })).nullish(),
  }).nullish() }).optional(),
  continuationToken: z.string().nullish(),
})
const graphPage = z.object({
  value: z.array(z.object({
    customer: z.object({ tenantId: TenantIdSchema }), status: z.string(), endDateTime: z.iso.datetime({ offset: true }).nullish(),
  })),
  '@odata.nextLink': z.string().min(1).nullish(),
})

async function readPage(url: URL, token: string, continuation: string | undefined, signal: AbortSignal, fetcher: typeof fetch) {
  const response = await fetcher(url, {
    headers: {
      authorization: `Bearer ${token}`, accept: 'application/json',
      ...(url.origin === partner ? { 'MS-RequestId': randomUUID(), 'MS-CorrelationId': randomUUID() } : {}),
      ...(continuation ? { 'MS-ContinuationToken': continuation } : {}),
    },
    redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  })
  if (!response.ok) throw new Error(`${url.hostname} 清单读取失败（HTTP ${response.status}）。`)
  return response.json()
}

async function listCustomers(auth: Delegation, signal: AbortSignal, fetcher: typeof fetch) {
  const { token } = await delegatedToken(auth, auth.tenantId, partner, signal, fetcher)
  const customers = new Map<string, string>()
  let next = '/v1/customers?size=500'
  let continuation: string | undefined
  const seen = new Set<string>()
  while (next) {
    const url = new URL(next, partner)
    const pageId = `${url.href}:${continuation ?? ''}`
    if (url.origin !== partner || url.pathname !== '/v1/customers' || seen.has(pageId) || seen.size >= 1000) {
      throw new Error('Partner Center 分页地址无效或重复。')
    }
    seen.add(pageId)
    const page = partnerPage.safeParse(await readPage(url, token, continuation, signal, fetcher))
    if (!page.success) throw new Error('Partner Center 客户清单格式不正确。')
    for (const item of page.data.items) {
      const id = item.companyProfile?.tenantId ?? item.id
      customers.set(id, item.companyProfile?.companyName?.trim().slice(0, 120) || id)
    }
    const link = page.data.links?.next
    continuation = link?.headers?.find((entry) => entry.key.toLowerCase() === 'ms-continuationtoken')?.value ??
      page.data.continuationToken ?? undefined
    next = link?.uri ?? (continuation ? '/v1/customers?size=500&seekOperation=Next' : '')
  }
  return customers
}

async function activeGdap(auth: Delegation, signal: AbortSignal, fetcher: typeof fetch) {
  const { token } = await delegatedToken(auth, auth.tenantId, graph, signal, fetcher)
  const path = '/v1.0/tenantRelationships/delegatedAdminRelationships'
  const active = new Set<string>()
  const seen = new Set<string>()
  let next = `${path}?$top=300&$select=customer,status,endDateTime&$filter=status eq 'active'`
  while (next) {
    const url = new URL(next, graph)
    if (url.origin !== graph || url.pathname !== path || seen.has(url.href) || seen.size >= 1000) {
      throw new Error('Graph GDAP 分页地址无效或重复。')
    }
    seen.add(url.href)
    const page = graphPage.parse(await readPage(url, token, undefined, signal, fetcher))
    for (const relation of page.value) {
      if (relation.status === 'active' && (!relation.endDateTime || Date.parse(relation.endDateTime) > Date.now())) {
        active.add(relation.customer.tenantId)
      }
    }
    next = page['@odata.nextLink'] ?? ''
  }
  return active
}

export class CspSubscriptionDiscovery implements SubscriptionDiscovery {
  readonly cspCustomers: CspCustomer[] = []
  private readonly sources = new Map<string, ArmSubscriptionDiscovery>()

  constructor(
    private readonly hostTenantId: string,
    private readonly load: () => Promise<Delegation>,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async listVisibleSubscriptions(signal = AbortSignal.timeout(600_000)) {
    this.cspCustomers.length = 0
    this.sources.clear()
    const auth = await this.load()
    const customers = await listCustomers(auth, signal, this.fetcher)
    let active: Set<string>
    try {
      active = await activeGdap(auth, signal, this.fetcher)
    } catch (error) {
      signal.throwIfAborted()
      for (const [tenantId, displayName] of customers) {
        this.cspCustomers.push({ tenantId, displayName, gdap: 'unknown', arm: 'notChecked', enabledSubscriptions: [],
          detail: error instanceof DelegationError ? error.message : 'GDAP 清单读取失败，检查 Graph 委托权限和分页。' })
      }
      throw new Error('Graph GDAP 清单不可用，本轮暂停采集，不推断客户未授权。')
    }
    const results = await mapConcurrent([...customers], 6, async ([tenantId, displayName]) => {
      const customer: CspCustomer = {
        tenantId, displayName, gdap: active.has(tenantId) ? 'active' : 'missing',
        arm: 'notChecked', enabledSubscriptions: [], detail: '',
      }
      this.cspCustomers.push(customer)
      if (tenantId === auth.tenantId || tenantId === this.hostTenantId) {
        customer.detail = '排除总代及平台租户。'
        return []
      }
      if (!active.has(tenantId)) {
        customer.detail = '未发现有效 GDAP，未请求客户订阅。'
        return []
      }
      try {
        const access = await delegatedToken(auth, tenantId, arm, signal, this.fetcher)
        const source = new ArmSubscriptionDiscovery(auth.tenantId, undefined, {
          fetcher: this.fetcher, credential: { async getToken() { return access } },
        })
        const subscriptions = (await source.listVisibleSubscriptions(signal)).filter((item) => item.tenantId === tenantId)
        customer.enabledSubscriptions = subscriptions.filter((item) => item.state.toLowerCase() === 'enabled').map((item) => item.subscriptionId)
        if (!customer.enabledSubscriptions.length) {
          customer.arm = subscriptions.length ? 'noEnabled' : 'noSubscriptions'
          customer.detail = subscriptions.length ? '仅发现非 Enabled 订阅。' : '无可见订阅，检查是否有 Azure 订阅及 AOBO/RBAC。'
          return []
        }
        customer.arm = 'accessible'
        this.sources.set(tenantId, source)
        return subscriptions
      } catch (error) {
        signal.throwIfAborted()
        const denied = error instanceof DelegationError ? error.denied :
          error instanceof SubscriptionListError && [401, 403].includes(error.status)
        customer.arm = denied ? 'denied' : 'failed'
        customer.detail = error instanceof DelegationError ? error.message : denied
          ? 'ARM 拒绝访问，检查 AOBO 安全组、RBAC 与应用同意。' : '订阅读取失败，请检查限流、网络和分页后重试。'
        return []
      }
    }, signal)
    signal.throwIfAborted()
    const subscriptions: VisibleSubscription[] = []
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason
      subscriptions.push(...result.value)
    }
    return subscriptions
  }

  async verifyMissingSubscription(subscriptionId: string, tenantId: string, signal?: AbortSignal) {
    const source = this.sources.get(tenantId)
    if (!source) throw new Error('没有完整的客户订阅清单，保留原记录。')
    return source.verifyMissingSubscription(subscriptionId, tenantId, signal)
  }
}

export function cspUsageToken(auth: Delegation, run: AuthorizationSyncRun | null, fetcher: typeof fetch = fetch) {
  if (!run?.cspCustomers || !['succeeded', 'succeededWithWarnings'].includes(run.status) ||
      !run.finishedAtUtc || Date.now() - Date.parse(run.finishedAtUtc) > 2 * 3_600_000) {
    throw new Error('CSP 授权同步未完成、失败或已过期。')
  }
  const failed = new Set(run.errors.map((error) => error.tenantId))
  const allowed = new Map(run.cspCustomers.filter((item) =>
    item.gdap === 'active' && item.arm === 'accessible' && !failed.has(item.tenantId),
  ).map((item) => [item.tenantId, new Set(item.enabledSubscriptions)]))
  return async (tenantId: string, ids: Set<string>, signal: AbortSignal) => {
    const scope = allowed.get(tenantId)
    if (!scope || !ids.size || [...ids].some((id) => !scope.has(id))) throw new Error('本轮未确认该客户或订阅的访问权限。')
    return delegatedToken(auth, tenantId, arm, signal, fetcher)
  }
}
