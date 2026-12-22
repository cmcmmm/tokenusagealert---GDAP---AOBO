---
title: Azure OpenAI 用量费用告警平台 — Security Team 评审演示文档
description: 产品功能、架构、信任边界、身份权限、威胁建模、安全发现与整改计划
---

# Azure OpenAI 用量费用告警平台（tokenusagealert）Security Review 演示文档

| 项 | 内容 |
| --- | --- |
| 文档用途 | 向公司 Security Team 演示产品与架构，并作为安全评审输入 |
| 评审基线 | 仓库 `main` 分支当前源码、Bicep 模板、部署脚本与设计文档（2026-12-22） |
| 评审方式 | 静态代码 / IaC / 文档审阅；**未**检查线上 Azure 实际配置，**未**做渗透测试 |
| 相关文档 | [技术设计](technical-design.md)、[安装与移交指南](partner-installation.md)、[运维手册](operations-handbook.md)、[既有安全发现](../SECURITY-REVIEW.md) |

> 阅读提示：第 1–3 章用于向安全团队介绍“系统是什么、怎么连”；第 4–6 章是评审重点
> （信任边界、权限、威胁和现有控制）；第 7 章是发现与整改建议；第 8 章是现场演示脚本；
> 第 9 章是需要安全团队拍板的决策项。

---

## 0. 一页摘要（Executive Summary）

- **产品定位**：合作伙伴（CSP / MSP）对多个客户租户中的 Azure OpenAI / Foundry 部署进行
  **近实时 token 用量采集 + 零售价费用估算 + 超阈值邮件告警**的内部运维平台。
  它**不是**账单系统，**不读取**任何 prompt / completion 内容，**不修改**客户资源。
- **两种客户授权模式**：
  1. **Lighthouse 模式（默认）**：客户在订阅上部署 Lighthouse 模板，委派合作伙伴托管身份
     `Reader`，另有一个独立身份仅可删除该委派。**无任何客户凭据落地**。
  2. **CSP / GDAP + AOBO 模式（`cspEnabled=true`）**：使用 Partner Center Secure Application
     Model（App + User 委托），在 Key Vault 中保存**一个合作伙伴用户的 refresh token +
     应用 client secret**，用于逐客户换取 ARM 令牌。**这是本系统最大的风险集中点。**
- **技术栈**：TypeScript（Fastify + React）、Azure Container Apps（1 个 Web + 4 类 Job）、
  Blob Storage（JSON，无数据库）、Key Vault（仅 CSP）、Microsoft Graph（发信）、Bicep IaC。
- **安全亮点**：全链路托管身份、Storage 禁用 Shared Key / 匿名访问、ACR 关闭 admin、
  身份按职责拆分、Exchange 单邮箱 scoped `Mail.Send`、收件域白名单、ETag 并发控制、
  同源 JSON 校验、审计记录、非 root 容器、生产禁止开发认证 / 连接字符串。
- **需重点讨论的风险（详见第 7 章）**：

| 编号 | 级别 | 主题 |
| --- | --- | --- |
| F-01 | **High** | Web 外部 Ingress 在 IaC 中未内置 Easy Auth；应用信任 `x-ms-client-principal-*` 头 |
| F-02 | **High**（仅 CSP 模式） | Key Vault 中的 refresh token 继承合作伙伴用户的全部 GDAP/AOBO 权限，爆炸半径覆盖所有客户 |
| F-03 | Medium | 应用内无角色授权：所有被分配用户都可执行解除委派、改邮件设置等高影响操作 |
| F-04 | Medium | 缺少安全响应头（CSP / HSTS / frame-ancestors / nosniff）与 API 限流 |
| F-05 | Medium | 无 CI/CD 安全流水线：无 SAST / 依赖与镜像扫描 / SBOM / 签名；基础镜像未 pin digest |
| F-06 | Medium | Key Vault、ACR 为公网可达；CSP 密钥访问缺少专门告警 |
| F-07 | Low | `POST /api/v1/authorization/sync` 缺少同源校验（可被跨站触发启动 Job） |
| F-08 | Low | 审计日志可被具有 Blob Data Contributor 的身份改写，非 WORM |
| F-09 | Low | Collector 托管身份未加删除锁；误删将导致所有客户需重新授权 |
| F-10 | Low | 邮件收件限制仅在应用层；未配置 Exchange transport rule |
| F-11 | Info | 仓库中 `command.txt` 含真实合作伙伴租户 ID / 订阅 ID |
| F-12 | Info | 单一生产环境；无独立故障告警通道；Web 使用多 revision 模式 |

---

## 1. 产品功能

### 1.1 业务背景

合作伙伴需要集中监控客户通过 Azure Lighthouse 或 CSP（GDAP/AOBO）授权的订阅，按小时读取
Azure OpenAI / Foundry deployment 的 token 用量，按 Azure 公开零售价估算费用；当某客户
小时费用超过预设阈值时向合作伙伴运维发邮件。

### 1.2 功能清单

| 模块 | 功能 | 安全相关点 |
| --- | --- | --- |
| 租户与授权 | 发现已授权客户 / 订阅；预登记待授权租户；显式启用；编辑名称与 USD/小时阈值；删除待授权登记 | 写操作有 ETag、同源校验、审计 |
| 解除管理（Lighthouse 模式） | 预览并删除客户订阅上的 Lighthouse 委派 | 使用**独立**解除身份，仅有 assignment delete 权限；执行前校验委派定义精确匹配 |
| 用量采集 | 每小时读取 Azure Monitor `InputTokens/OutputTokens` 等平台指标；1–16 分片并发 | 仅 GET；单客户失败只影响自身，标记 `partial` |
| 价格同步 | 每日拉取 Azure Retail Prices（公开 API，无令牌）；保存 90 天历史；支持手动缺价规则 | 不向公开 API 发送任何令牌；手动价有版本与审计 |
| 费用计算与告警 | 小时费用 / 区间估算；超限首次告警与 6 小时提醒；Outbox 持久化 | 告警幂等；缺数据不按 0 处理 |
| 邮件投递 | Mail Job 通过 Graph 从专用邮箱发送纯文本邮件；测试邮件 | Exchange 单邮箱 scope；收件域白名单；不渲染 HTML |
| Dashboard | 所有租户 24 小时概览；单租户 10 天趋势；价格 JSON 下载 | 只读；`cache-control: no-store` |
| 运行状态 | 授权 / 采集 / 价格 / 邮件 Job 运行摘要；Outbox 人工核对 | 人工核对需原因与 ETag，并记录操作者 |

### 1.3 明确的非目标（降低攻击面）

- 不采集 prompt、completion、system message、embedding 内容，不保存 Azure OpenAI API key；
- 不做请求级用户归因；客户方用户不能登录本系统；
- 不自动修改 / 停止客户的任何 deployment；
- 不保存客户用户凭据、邮箱密码。（**例外**：CSP 模式保存合作伙伴自身用户的 refresh token，见 F-02。）

---

## 2. 架构

### 2.1 逻辑架构与数据流

```mermaid
flowchart LR
    Op[合作伙伴运维人员<br/>浏览器] -->|HTTPS 443<br/>Entra ID Easy Auth| Web

    subgraph Host[托管订阅（合作伙伴 / 平台租户）]
        Web[Container App: Web<br/>Fastify API + React SPA<br/>外部 Ingress]
        AuthSync[Job: Authorization Sync<br/>每小时 / 手动]
        Usage[Job: Usage Collector<br/>每小时, 1–16 分片]
        Pricing[Job: Pricing Sync<br/>每日]
        Mail[Job: Mail Dispatcher<br/>每 2 分钟]
        Blob[(Blob Storage<br/>JSON 文档)]
        KV[(Key Vault<br/>csp-sam 仅 CSP 模式)]
        ACR[(Container Registry)]
        Logs[Log Analytics / App Insights]
    end

    Web <-->|MI + RBAC| Blob
    Web -->|Jobs Operator<br/>仅固定 Job| AuthSync & Usage & Pricing & Mail
    AuthSync <--> Blob
    Usage <--> Blob
    Pricing --> Blob
    Mail <--> Blob
    AuthSync & Usage -->|仅 CSP| KV

    subgraph Customers[客户租户 1..N / 订阅 1..N]
        AOAI[Azure OpenAI / Foundry<br/>资源与 deployment]
        Mon[Azure Monitor Metrics]
        LH[Lighthouse 委派]
    end

    AuthSync -->|ARM GET 订阅枚举| Customers
    Usage -->|ARM GET 资源 / Metrics GET| AOAI & Mon
    Web -->|解除身份: DELETE<br/>registrationAssignment| LH
    Pricing -->|匿名 HTTPS| Retail[Azure Retail Prices API]
    Mail -->|Graph sendMail<br/>专用 MI| Graph[Microsoft Graph / Exchange Online]
    AuthSync -->|仅 CSP: Partner Center<br/>Graph GDAP 清单| PC[Partner Center / Graph]
```

### 2.2 组件清单

| 组件 | 形态 | 入站 | 出站 | 运行身份 |
| --- | --- | --- | --- | --- |
| Web | Container App，`external: true`，`allowInsecure: false`，min 1 / max 3 replica | HTTPS 443 | Blob、ARM（启动 Job、解除委派） | Web MI；附加 Offboarding MI |
| Authorization Sync | Container Apps Job（定时 + 手动） | 无 | ARM、Blob、（CSP）Key Vault / Partner Center / Graph / Entra token | Collector MI |
| Usage Collector | Container Apps Job，按分片 | 无 | ARM、Azure Monitor、Blob、（CSP）Key Vault / Entra token | Collector MI |
| Pricing Sync | Container Apps Job（每日） | 无 | Retail Prices（匿名）、Blob | Pricing MI |
| Mail Dispatcher | Container Apps Job（每 2 分钟） | 无 | Graph、Blob | Mail MI |
| Blob Storage | StorageV2，ZRS | Private Endpoint（private 模式）或公网 + RBAC（public 模式） | — | — |
| Key Vault | 仅 `cspEnabled=true`；RBAC 授权、Purge Protection | 公网（未配置 networkAcls） | — | — |
| ACR | admin 关闭，MI `AcrPull` | 公网 | — | — |

### 2.3 部署形态

- 全部 ARM 资源由 `infra/bicep/main.bicep` 及子模块（`usage/pricing/mail.bicep`）声明；
  镜像以 **SHA-256 digest** 引用（`containerImage` 参数）。
- 网络：`storageAccessMode=private`（默认）→ VNet + Blob Private Endpoint + Private DNS，
  Storage `publicNetworkAccess: Disabled`；`public` → 无 VNet，Storage 公网但仍禁用 Shared Key / 匿名访问。
- Entra 登录、Exchange 发件授权、CSP 委托由**部署后的管理员脚本**完成：
  `configure-entra-auth.ps1`、`configure-mailbox-rbac.ps1`、`configure-csp-delegation.ps1`。

### 2.4 数据存储与分类

| Blob 容器 | 内容 | 分类 |
| --- | --- | --- |
| `configuration` | 租户配置（ID、名称、阈值、状态）、邮件设置 | 合作伙伴内部机密 |
| `inventory` | 客户 tenant / subscription 清单 | 合作伙伴内部机密 |
| `audit` | 租户与授权变更审计（操作者 object ID、correlation ID） | 合作伙伴内部机密 |
| `operations` | Job 运行摘要、告警状态、Outbox、手动价历史、解除管理审计 | 合作伙伴内部机密 |
| pricing / usage 相关容器 | 零售价快照（90 天）、小时用量与费用（10 天） | 内部 |

**不保存**：prompt/completion、API key、客户用户凭据、邮件正文模板以外的内容、访问令牌。
**Key Vault `csp-sam`**（仅 CSP）：`{tenantId, clientId, clientSecret, refreshToken}`，60 天过期 → **最高敏感度**。

---

## 3. 客户授权模式（安全团队最关心的部分）

### 3.1 模式 A：Azure Lighthouse（默认）

```mermaid
sequenceDiagram
    participant C as 客户订阅管理员
    participant LH as 客户订阅 (Lighthouse)
    participant Col as Collector MI (合作伙伴)
    participant Off as Offboarding MI (合作伙伴)
    C->>LH: 部署 infra/lighthouse/subscription.bicep
    Note over LH: authorizations:<br/>Collector → Reader<br/>Offboarding → Registration assignment Delete Role
    Col->>LH: GET 订阅 / 资源 / Metrics（只读）
    Off->>LH: DELETE registrationAssignment（仅运维在 GUI 显式执行）
    C-->>LH: 客户可随时在 Service providers 页面撤销
```

- **无任何密钥 / 令牌落地**；客户在 Portal 可见被授权的租户、主体、角色、范围。
- 解除身份仅有内置角色 `91c1777a-…`（assignment read/delete + operationStatuses/read），
  不具备客户业务资源权限；执行前代码校验 `managedByTenantId`、offer 名称、authorization
  组合与预期**精确一致**，防止误删其他服务商的委派（`packages/azure/src/offboarding-arm.ts`）。
- 配置校验强制 Offboarding 身份 ≠ Collector 身份（`apps/web/server/src/config.ts`）。

### 3.2 模式 B：CSP / GDAP + AOBO（`cspEnabled=true`）

```mermaid
sequenceDiagram
    participant U as 合作伙伴委托用户 A（MFA）
    participant S as configure-csp-delegation.ps1（受信机器）
    participant KV as Key Vault csp-sam
    participant J as Auth Sync / Usage Job（Collector MI）
    participant E as Entra token endpoint
    participant PC as Partner Center / Graph
    participant ARM as 客户 ARM
    U->>S: 输入应用 secret + 交互式授权码登录
    S->>KV: 写入 {clientSecret, refreshToken}，60 天过期
    J->>KV: MI 读取（Key Vault Secrets User）
    J->>E: refresh_token → Partner Center / Graph 令牌
    J->>PC: GET /v1/customers；GET delegatedAdminRelationships（active）
    loop 每个 GDAP active 客户
        J->>E: refresh_token → 客户租户 ARM 令牌
        J->>ARM: GET 订阅 / 资源 / Metrics
    end
```

**已有控制**（`packages/azure/src/csp.ts`）：
- 仅对 GDAP 状态 `active` 且未过期的客户请求 ARM；排除总代自身与托管租户；
- 所有出站请求 `redirect: 'error'`、超时、分页地址校验（限定 origin/path、防循环、上限 1000 页）；
- 采集前要求最近 2 小时内成功的授权同步，且仅对本轮确认可访问的订阅签发令牌；
- Key Vault 名称正则校验；密钥缺少到期时间或已过期即拒绝；错误信息不回显令牌。

**固有风险**：refresh token 代表一个**真人用户**，其 ARM 有效权限 = 该用户在各客户的
GDAP 角色 + AOBO（CSP Azure 订阅上通常为 **Owner**）。代码只发 GET，但**令牌本身不受代码约束**。
→ 见 F-02。

---

## 4. 信任边界

```mermaid
flowchart TB
    subgraph TB1[边界 1：互联网 ↔ Web Ingress]
        I1[浏览器] --> I2[ACA Easy Auth] --> I3[Fastify API]
    end
    subgraph TB2[边界 2：合作伙伴托管订阅内部]
        I3 --> B[(Blob)]
        J[Jobs] --> B
        J --> K[(Key Vault)]
    end
    subgraph TB3[边界 3：合作伙伴 ↔ 客户租户]
        J --> C[客户 ARM / Monitor]
        I3 --> L[客户 Lighthouse 委派]
    end
    subgraph TB4[边界 4：合作伙伴 ↔ Microsoft 365]
        J --> G[Graph / Exchange]
    end
    subgraph TB5[边界 5：出站公开 API]
        J --> R[Retail Prices]
    end
```

| 边界 | 关键假设 | 若假设失效 |
| --- | --- | --- |
| 1 | Easy Auth 已启用且“需要用户分配”已打开；外部无法直达容器端口 | 身份头可伪造 → 完全绕过认证（F-01） |
| 2 | 只有受信管理员可修改 Job 定义、镜像、MI 绑定、Key Vault RBAC | 可窃取 CSP refresh token 或篡改数据（F-02/F-06） |
| 3 | 客户授权范围最小（Reader / 删除委派） | CSP 模式下取决于委托用户的权限（F-02） |
| 4 | Exchange scope 仅含专用发件邮箱 | Mail MI 被滥用时可向任意收件人发信（F-10） |
| 5 | Retail Prices 为公开数据，不发令牌 | 价格数据被投毒仅影响估算，有 schema 校验 |

---

## 5. 身份与权限矩阵

| 身份 | 类型 | 授予的权限 | 显式不授予 | 依据 |
| --- | --- | --- | --- | --- |
| Web 登录应用 | Entra 单租户 App Registration（client secret） | 用户登录 | 客户资源、Blob、Graph | `configure-entra-auth.ps1` |
| Web MI | User-assigned MI | 配置 / audit / inventory / operations Blob Data Contributor；价格 / usage Reader；4 个**指定** Job 的 Jobs Operator；AcrPull | 客户资源、Graph 发信 | `main.bicep`、`usage.bicep`、`mail.bicep`、`pricing.bicep` |
| Offboarding MI | User-assigned MI（**CanNotDelete 锁**） | 客户侧 Lighthouse assignment read/delete | 客户业务资源、Blob、Graph | `main.bicep:141`、`subscription.bicep` |
| Collector MI | User-assigned MI | 客户侧 Lighthouse `Reader`；合作伙伴侧多个 Blob 容器 Contributor；（CSP）Key Vault Secrets User | 修改客户资源、Graph | `main.bicep`、`usage.bicep` |
| Pricing MI | User-assigned MI | 价格 / operations Blob Contributor | 客户资源、Graph | `pricing.bicep` |
| Mail MI | User-assigned MI | Exchange `Application Mail.Send`（单邮箱 scope）；configuration / 价格 Reader；operations Contributor；AcrPull | 读取邮箱、租户级 Graph `Mail.Send` | `mail.bicep`、`configure-mailbox-rbac.ps1` |
| CSP 采集应用 | 多租户 App Registration（client secret）+ 委托用户 refresh token | Partner Center `user_impersonation`、Graph `DelegatedAdminRelationship.Read.All`、ARM `user_impersonation`（**委托，实际权限由用户决定**） | Application 权限、AdminAgents 中的应用 | `partner-installation.md`、`csp.ts` |
| 部署身份 | 人工管理员 | 部署资源、分配 RBAC | 运行时业务访问 | — |

**最小权限评价**：Lighthouse 模式下各 MI 拆分合理、作用域到容器 / Job 级别；CSP 模式下
“应用只做 GET”≠“凭据只读”，需通过委托用户的 GDAP 角色设计来约束。

---

## 6. 已实现的安全控制

### 6.1 认证与会话
- 生产配置强制 `AUTH_MODE=easyauth`；`NODE_ENV=production` 时禁止 development 认证（Zod 校验启动即失败）。
- 所有 `/api/*` 由 `preHandler` 统一要求主体，缺失返回 `401`。
- Easy Auth 配置脚本设置 `RedirectToLoginPage`，失败即抛错并提示“不得接入租户”。

### 6.2 输入校验与请求安全
- 所有参数 / 查询 / 请求体经 Zod 校验（tenant ID 必须为 GUID、长度上限、`.strict()` 禁止多余字段）。
- 修改类接口（PATCH / DELETE 租户、邮件设置、测试邮件、手动价、Outbox 核对、解除管理、
  价格 / 用量同步）要求：`Content-Type: application/json` + Origin 与 Host 一致 + 拒绝
  `Sec-Fetch-Site: cross-site`（`request-safety.ts`）。
- 乐观并发：强 ETag `If-Match`（缺失 `428`、冲突 `412`），Blob 租约防并发写。
- 启动 Job 的接口不接受自定义 URL、窗口、执行模板，避免 SSRF / 命令注入。

### 6.3 出站请求安全
- 外部请求统一 `redirect: 'error'` + `AbortSignal.timeout`；分页 URL 限定 origin 与 path；
  响应体 Zod 校验。
- Retail Prices 调用不携带任何令牌。

### 6.4 数据与密钥保护
- Storage：`allowSharedKeyAccess: false`、`allowBlobPublicAccess: false`、`minimumTlsVersion: TLS1_2`、
  `defaultToOAuthAuthentication: true`、`networkAcls.bypass: None`；private 模式下公网禁用。
- 生产禁止 `AZURE_STORAGE_CONNECTION_STRING`（只允许 MI）。
- Key Vault：RBAC 授权、Purge Protection、仅 Collector MI 获 Secrets User（vault 级作用域）。
- CSP 脚本：`SecureString` 读取、`Disable-AzContextAutosave`、校验目标租户 / 订阅 / vault 资源 ID、
  `finally` 中清除内存变量；文档要求不在命令行 / 日志 / 工单中出现凭据。
- 日志脱敏：`authorization`、`x-ms-client-principal`、`x-ms-token-aad-access-token` 头被 redact；
  错误处理返回通用 `problem+json`，不回显内部异常。
- `.gitignore` / `.dockerignore` 排除 `.env*`、本地参数文件；Git 历史未发现真实密钥（仅测试 fixture）。

### 6.5 邮件
- Exchange Application RBAC：`Application Mail.Send` 限定到**恰好一个**发件邮箱（脚本验证 scope 内收件人数 = 1，
  并用 `Test-ServicePrincipalAuthorization` 复核）；明确不授予租户级 Graph `Mail.Send`。
- 应用层收件域白名单（`MAIL_ALLOWED_DOMAINS`）；更换发件邮箱自动关闭通知；默认 `mailAuthorizationReady=false`。
- 纯文本邮件，无 HTML 模板注入面。

### 6.6 容器与供应链
- 多阶段构建、`pnpm install --frozen-lockfile`、仅生产依赖、`USER node`（非 root）。
- 部署使用镜像 digest；ACR admin 关闭、MI 拉取。

### 6.7 审计与可观测性
- 租户 / 授权 / 邮件设置 / 手动价 / 补算 / 解除管理均有审计记录（操作者 object ID、时间、correlation ID）。
- 每个请求返回 `x-correlation-id`；Jobs 输出结构化运行摘要。

---

## 7. 安全发现与整改建议

> 级别口径：High = 可直接导致越权或大范围凭据滥用；Medium = 显著削弱纵深防御；
> Low = 有限影响或需要前置条件；Info = 卫生 / 治理项。

### F-01 High — Web 外部 Ingress 未在 IaC 中强制认证，应用信任身份头

- **位置**：`apps/web/server/src/auth.ts:31-39`、`infra/bicep/main.bicep:664-669`、`infra/bicep/scripts/configure-entra-auth.ps1`
- **描述**：`easyauth` 模式下应用直接读取 `x-ms-client-principal-id/name` 作为身份。Bicep 创建外部
  Ingress 但**不**声明 `authConfigs`；Easy Auth 由部署后脚本启用。在脚本成功执行前（或被误关闭后），
  任何人可伪造请求头以运维身份访问全部 API（包括解除客户委派、修改邮件收件人）。
  “需要用户分配”同样为人工步骤。
- **建议**：
  1. 在 Bicep 中声明 `Microsoft.App/containerApps/authConfigs`（`unauthenticatedClientAction: Return401/RedirectToLoginPage`），
     或在 Easy Auth 验证通过前保持 `ingress.external=false`；
  2. 应用侧增加纵深防御：校验 `x-ms-client-principal`（Base64 JSON）中的 `tid`/`aud`，或要求
     Easy Auth 令牌存储并验证 `x-ms-token-aad-id-token` 签名；
  3. 增加部署后自动化验收：匿名请求 / 伪造头请求 `/api/v1/tenants` 必须被拒绝；未分配用户登录被拒。
- **验证**：非生产环境执行 `curl -H 'x-ms-client-principal-id: x' -H 'x-ms-client-principal-name: y' https://<fqdn>/api/v1/session` 应得到 302/401。

### F-02 High（仅 CSP 模式）— 委托 refresh token 的爆炸半径

- **位置**：`infra/bicep/scripts/configure-csp-delegation.ps1`、`packages/azure/src/csp.ts`、`infra/bicep/main.bicep:110-134`
- **描述**：`csp-sam` 同时保存应用 client secret 与**真人用户** refresh token。任何能以 Collector MI
  身份执行代码的人（可修改 Job 镜像 / 命令 / 环境变量、可给自己赋予 Key Vault 角色或 MI 绑定的托管订阅管理员）
  都可取出该凭据，并以该用户身份对**所有** GDAP 客户换取 ARM 令牌；若该用户在 AOBO 范围内，
  可能对客户 CSP 订阅具有 **Owner** 权限。refresh token 为滑动续期，60 天到期仅是 Key Vault 元数据，
  不等于令牌本身失效。
- **建议**：
  1. 使用**专用服务账户型**委托用户：仅加入一个专用 GDAP 安全组，组内角色尽量最小
     （如仅目录读者 + 在客户订阅 IAM 中的 Reader / Monitoring Reader），**不**加入 AdminAgents / AOBO Owner 组；
  2. 对该用户启用条件访问（限制登录位置 / 设备、风险策略）与登录告警；
  3. Key Vault 启用防火墙 / Private Endpoint，开启诊断日志并对 `SecretGet` 非 Collector 调用者告警；
  4. 对托管订阅的 Contributor / Owner / User Access Administrator 角色进行 PIM 管控与访问审查；
  5. 制定泄露应急：撤销用户会话（`Revoke-MgUserSignInSession`）、轮换 client secret、重新授权；
  6. 评估以 Lighthouse 或客户侧 Reader 授权替代 AOBO 委托的可行性。

### F-03 Medium — 应用内缺少角色授权（无 Admin / Viewer 区分）

- **位置**：`apps/web/server/src/app.ts`（所有路由只检查“已认证”）
- **描述**：所有被分配用户权限相同，可执行删除客户委派、修改收件人 / 发件邮箱、手动价格、Outbox 核对等。
  访问控制完全依赖 Enterprise Application 的用户分配。
- **建议**：使用 Entra App Roles（如 `Viewer`、`Operator`、`Admin`），在 `preHandler` 中按路由校验
  `x-ms-client-principal` 中的 `roles` claim；解除委派、邮件设置等高影响操作仅限 `Admin`，并考虑双人审批。

### F-04 Medium — 缺少安全响应头与 API 限流

- **描述**：未设置 `Content-Security-Policy`、`Strict-Transport-Security`、`X-Frame-Options`/`frame-ancestors`、
  `X-Content-Type-Options`、`Referrer-Policy`；无业务 API 速率限制（设计文档 §5.2 已承认）。
- **建议**：引入 `@fastify/helmet`（严格 CSP，`frame-ancestors 'none'`）与 `@fastify/rate-limit`；
  对启动 Job 的接口单独限频。

### F-05 Medium — 供应链与 CI/CD 安全缺失

- **描述**：仓库无 `.github/workflows`；无 CodeQL / 依赖审计 / 镜像扫描 / SBOM / 镜像签名；
  基础镜像为 `node:24-alpine` 浮动标签；未声明只读根文件系统；部署由人工 CLI 执行。
- **建议**：建立 GitHub Actions（OIDC 登录 Azure，无长期密钥）+ CodeQL + Dependabot + `pnpm audit`
  + Trivy/Defender for Containers 扫描 + SBOM；基础镜像 pin digest；开启 Secret Scanning 与 Push Protection；
  `main` 分支保护与必需审查。

### F-06 Medium — Key Vault 与 ACR 公网可达，缺少威胁检测

- **位置**：`infra/bicep/main.bicep:110-122`（Key Vault 无 `networkAcls`）、`main.bicep:403-404`（ACR `publicNetworkAccess: Enabled`）
- **建议**：private 模式下为 Key Vault / ACR 增加 Private Endpoint 或防火墙；开启 Defender for Key Vault /
  Storage / Containers；所有资源诊断日志接入 Log Analytics 并配置告警。

### F-07 Low — `POST /api/v1/authorization/sync` 缺少同源校验

- **位置**：`apps/web/server/src/app.ts:415`
- **描述**：其他启动 Job 的接口（价格、用量）均校验同源 JSON，此接口没有；且 Fastify 默认接受
  `text/plain` 请求体。若 Easy Auth 会话 Cookie 在跨站 POST 中被发送，第三方页面可诱导已登录运维
  触发授权同步 Job（CSP 模式下会使用委托令牌访问 Partner Center / 客户 ARM）。影响限于触发只读同步与资源消耗。
  同类：`POST /api/v1/tenants`、`POST /api/v1/tenants/:id/enable` 依赖 body schema 间接阻断，建议统一显式校验。
- **建议**：对所有非 GET 路由统一应用 `isSameOriginJson`（可作为全局 `preHandler`），并补充测试。

### F-08 Low — 审计日志非不可变

- **描述**：审计写入使用条件创建，但 Web / Collector MI 拥有 audit 容器 Blob Data Contributor，可覆盖 / 删除；
  无 immutability policy。
- **建议**：audit 容器启用时间型 immutability（WORM）或将审计事件同时发送到 Log Analytics；
  将 audit 写权限改为“仅追加”模式的独立身份。

### F-09 Low — Collector 身份无删除锁

- **描述**：Offboarding MI 有 `CanNotDelete` 锁，Collector MI 没有；其 object ID 被所有客户 Lighthouse
  委派引用，误删后无法恢复，所有客户需重新授权（可用性风险）。
- **建议**：为 Collector MI 增加同样的资源锁。

### F-10 Low — 收件限制仅在应用层

- **描述**：Exchange scope 限制“谁可以作为发件人”，不限制收件人。若 Mail MI 被滥用，可以专用邮箱名义向任意外部地址发信（钓鱼 / 数据外泄通道）。
- **建议**：为专用发件邮箱配置 Exchange transport rule 仅允许内部 / 白名单域收件；监控该邮箱外发量。

### F-11 Info — 仓库中存在环境标识信息

- **位置**：`command.txt`（含合作伙伴租户 ID、订阅 ID、资源组名）；多处默认值硬编码个人邮箱 `chx@ms-ext.biz`。
- **说明**：租户 / 订阅 ID 不是密钥，但有助于侦察与钓鱼。
- **建议**：从仓库移除 `command.txt`（已被 `.dockerignore` 排除但仍在 Git 中）；默认邮箱改为占位符或专用共享邮箱。

### F-12 Info — 运维与可用性治理

- 仅一个生产环境，无 nonprod 验证环境；
- 无独立故障告警通道（Graph 故障时只能在 GUI / 日志发现）；
- Web `activeRevisionsMode: Multiple`，需确认旧 revision 不再接收流量或已停用，避免旧版本漏洞残留；
- Web Easy Auth client secret 未存 Key Vault，需到期监控与轮换。

### 7.1 整改优先级建议

| 优先级 | 项目 | 建议时限 |
| --- | --- | --- |
| P0（上线前必须） | F-01 认证 IaC 化 + 负面测试；CSP 模式启用前完成 F-02 的委托用户最小化与条件访问 | 上线前 |
| P1 | F-03 App Roles；F-05 CI 安全流水线；F-06 Key Vault 私网与 Defender | 30 天 |
| P2 | F-04 安全头与限流；F-07 统一同源校验；F-08 审计 WORM；F-09 资源锁；F-10 transport rule | 60 天 |
| P3 | F-11、F-12 治理项 | 90 天 |

---

## 8. 现场演示脚本（约 30 分钟）

| 时段 | 内容 | 演示要点 |
| --- | --- | --- |
| 0–5 分 | 产品与业务背景 | 第 0、1 章；强调“只读估算，不读内容” |
| 5–12 分 | 架构与数据流 | 第 2 章图；Web 是唯一入站面；Jobs 无入站端口 |
| 12–18 分 | 两种授权模式对比 | 第 3 章；在 Portal 展示客户侧 Service providers 中可见的 Reader + Delete 委派 |
| 18–22 分 | 认证与请求安全实测 | 匿名访问被重定向；伪造 `x-ms-client-principal-*` 头被拒；跨站 `Origin` 的 PATCH 返回 `403`；缺 `If-Match` 返回 `428` |
| 22–26 分 | 权限矩阵与密钥 | 第 5 章；展示 Storage `allowSharedKeyAccess=false`、ACR admin 关闭、Exchange scope 验证输出 |
| 26–30 分 | 风险与整改计划 | 第 7 章；请求安全团队对第 9 章决策项给出意见 |

演示前在**非生产**环境准备：已登录 / 未分配两个测试账号、`curl` 命令、Portal 截图。

---

## 9. 需要 Security Team 决策 / 确认的事项

1. **CSP 模式是否允许使用**？若允许，委托用户的 GDAP 角色、AOBO 范围与条件访问策略的最低要求是什么？
2. 是否接受“所有分配用户同权”作为第一版，还是必须在上线前实现 App Roles（F-03）？
3. Storage `public` 模式（无 VNet、依赖 Entra RBAC）是否可接受，还是强制 `private`？
4. Key Vault / ACR 是否必须私网化（F-06）？
5. 审计日志是否需要满足 WORM / 保留期合规要求（F-08）？
6. 是否需要独立于 Graph 的故障告警通道（Teams / Action Group）？
7. CI/CD 安全基线（扫描工具、签名、审批流）采用公司哪套标准（F-05）？

---

## 附录 A：API 端点清单与保护措施

| 方法 | 路径 | 认证 | 同源 JSON | ETag | 说明 |
| --- | --- | --- | --- | --- | --- |
| GET | `/health/live`、`/health/ready` | 否 | — | — | 不返回敏感信息 |
| GET | `/api/v1/session` | 是 | — | — | 当前主体 |
| GET | `/api/v1/tenants[/:id]`、`/:id/subscriptions`、`/:id/usage`、`/:id/alerts` | 是 | — | — | 只读 |
| POST | `/api/v1/tenants` | 是 | 否（body schema 间接） | — | 预登记 |
| PATCH | `/api/v1/tenants/:id` | 是 | 是 | 是 | 名称 / 阈值 |
| DELETE | `/api/v1/tenants/:id` | 是 | 是 | 是 | 仅待授权登记 |
| POST | `/api/v1/tenants/:id/enable` | 是 | 否（body schema 间接） | body 内 | 启用 |
| POST | `/api/v1/authorization/sync` | 是 | **否（F-07）** | — | 启动 Job |
| POST | `/api/v1/tenants/:id/offboarding/preview`、`/api/v1/authorization/offboarding/:id/execute` | 是 | 是 | — | 解除委派（仅 Lighthouse 模式注册） |
| POST | `/api/v1/pricing/sync`、`/api/v1/usage/collect` | 是 | 是 | — | 启动固定 Job |
| GET/POST/PATCH | `/api/v1/settings/manual-pricing[...]` | 是 | 是（写） | 是 | 手动价 |
| GET/PATCH | `/api/v1/settings/alerting` | 是 | 是（写） | 是 | 邮件设置 |
| POST | `/api/v1/settings/alerting/test` | 是 | 是 | — | 测试邮件 |
| GET/POST | `/api/v1/operations/outbox[/:id[/resolve]]` | 是 | 是（写） | 是 | Outbox 核对 |
| GET | `/api/v1/dashboard`、`/api/v1/pricing/*`、`/api/v1/usage/status`、`/api/v1/operations/mail` | 是 | — | — | 只读 |

## 附录 B：评审覆盖范围与局限

- **已覆盖**：Web 服务端源码、CSP 委托实现、解除管理实现、Bicep 模板、PowerShell 授权脚本、Dockerfile、
  配置校验、Git 历史中的明文密钥模式搜索、项目设计文档。
- **未覆盖**：线上 Easy Auth / Enterprise Application 分配实际状态、线上 RBAC 与 Lighthouse 委派实际状态、
  Key Vault / Storage 诊断日志、依赖漏洞（未运行 `pnpm audit` / 镜像扫描）、前端 XSS 动态测试、渗透测试、
  CSP 委托用户在各客户中的实际角色。
- 建议安全团队在非生产环境基于第 7 章“验证”条目进行复测，并对线上环境执行配置核查。
