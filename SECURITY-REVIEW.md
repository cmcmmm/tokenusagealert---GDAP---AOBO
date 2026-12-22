# Security Review

**Review date:** 2026-12-21
**Scope:** Static review of application authentication and the Container Apps deployment/configuration path. This review did not inspect the live Azure environment or execute penetration tests.

For the full Security Team presentation (product, architecture, identity matrix and all findings), see [docs/security-review-briefing.md](docs/security-review-briefing.md). The finding below corresponds to F-01 there.

## Findings

### HIGH — Public ingress can be deployed before authentication is enforced

**Confidence:** 9/10
**Affected files:**

- `apps/web/server/src/auth.ts:21-39`
- `infra/bicep/main.bicep:649-676`
- `infra/bicep/scripts/configure-entra-auth.ps1:25-45`
- `infra/bicep/README.md:197-205`

In `easyauth` mode, the application resolves the current user from `x-ms-client-principal-id` and `x-ms-client-principal-name` request headers. The Bicep template creates the web Container App with external ingress, but the reviewed resource configuration does not enable Easy Auth. Authentication is configured separately by a PowerShell script, and the deployment documentation describes this as a post-deployment step.

Consequently, a deployment that exposes the app before the script successfully enables Easy Auth may allow clients to supply those identity headers themselves. The live configuration was not inspected, so this finding describes a deployment/configuration gap; it does not establish that a currently running deployment is unauthenticated.

**Impact:** If the gap occurs, unauthenticated callers could be treated as an operations user and access protected application functionality or data.

**Recommended remediation:**

1. Make authentication enforcement part of the deployment or keep ingress private until it has been configured and verified.
2. Ensure deployment/onboarding cannot proceed unless unauthenticated requests are redirected or rejected and only assigned Entra users can sign in.
3. Keep the application reachable only through a trusted authentication proxy; do not treat caller-supplied identity headers as proof of identity.

**Suggested verification:** In a non-production deployment, confirm that anonymous requests cannot access `/api/v1/tenants`, forged `x-ms-client-principal-*` headers do not authenticate a caller, an assigned user can sign in, and an unassigned user is denied.

## Review limitations

This was a bounded static review, not a complete security audit. It did not validate live Azure Easy Auth settings, Entra assignments, Managed Identity permissions, secrets, dependency advisories, or runtime behavior.
