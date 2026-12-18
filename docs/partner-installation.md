---
title: 合作伙伴安装与移交指南
description: 在合作伙伴独立 Azure 与邮件环境安装用量费用告警平台
---

**双租户总代、不使用客户 Lighthouse：请只按下面的「方案 A」操作。** 第 1–11 节是
默认 Lighthouse 模式的原安装流程。两种模式不要对同一套已有客户数据混用。

本文命令不会自行执行。Azure 部署、客户授权和邮箱授权必须由对应管理员审批。
请在含有 `package.json` 的项目根目录操作；Bash 和 PowerShell 示例分开执行。

## 方案 A：总代 A 管客户，订阅 B 托管平台

仅适用于 Azure 公有云。使用本地修改后的项目构建，不能使用上游旧镜像。
客户不部署 Lighthouse，B 已经委派给 A 的 Lighthouse Contributor 可以保留，但本流程不依赖它。

| 顺序 | 登录身份 | 执行位置与产物 |
| --- | --- | --- |
| A1 | A@A.com 或 A 的 Partner Center / Entra 管理员 | 检查总代 API 资格；建多租户采集应用，记录 A 的 Tenant ID、采集 Client ID |
| A2 | B@B.com 或 B 的订阅管理员 | 在 B 创建资源、专用 Key Vault、托管身份、角色分配和资源锁 |
| A3 | B@B.com | 构建镜像，部署 Web、Jobs，得到 FQDN；此时不要写入 CSP 凭据 |
| A4 | A 注册，B 配置，A 测试 | A 的单租户网页登录应用，B 的 Container Apps Easy Auth |
| A5 | B 登录 Az PowerShell，A 在浏览器完成 MFA | 仅在受信机器上初始化或更新 Key Vault 中的应用委托 |
| A6 | A，必要时客户管理员 | 同步所有客户，检查缺少 GDAP、应用同意及 Azure 访问的客户；按客户补齐 |
| A7 | A 的已分配运维用户 | 同步价格，选择客户、设置阈值、人工启用，核对完整小时用量 |

**信任边界**：委托是 App + User，不是给 B 的托管身份加上 A 的角色。程序对客户只做 GET，
但 `user_impersonation` 的实际权限由授权用户决定，可能远大于只读。B 能修改 Job、镜像、
Collector 身份或 Key Vault 授权的人员必须受信。限制这些权限并审计。不要把个人密码、
应用机密、授权码、刷新令牌放进仓库、参数文件、命令行、日志、聊天或工单。不要开调试/转录。
以下步骤不会自动向客户申请权限，也不会替客户同意。

### A1 · A 账号：准备总代委托应用

1. 在 Partner Center → 设置 → 帐户设置 → 应用管理，核对**生产** CSP 账号是
   Indirect Provider 或 Direct-bill，已开通 API 访问。使用该目录允许调用 Partner Center 的专用 Web 应用；
   未开通时由有权限的管理员开通。不要混用集成沙盒、个人账号或其他业务的应用密钥。
2. 在租户 **A** 的 Entra → 应用注册核对/创建采集应用 `TokenUsageAlert-CSP-Collector`。
   支持“任何组织目录中的帐户”（多租户）；身份验证 → 添加平台 → **Web**，
   添加 `http://localhost:8400` 用于 PartnerCenter PowerShell 本机交互授权。
   不启用隐式流。登录时在同一台有浏览器的机器运行脚本，允许本机回调；若模块选用其他端口，
   按实际 localhost 回调核对注册。此应用不是 Web 后台登录应用。
3. 在 API 权限中选择**委托权限**，由有权限的 A 管理员审核并同意下列权限。
   登录授权需要 `offline_access`；不要改用 Application 权限或将应用加入 AdminAgents 来替代用户。

   | API | 委托权限 | 用途 |
   | --- | --- | --- |
   | Microsoft Partner Center（部分目录显示 SampleBECApp） | `user_impersonation` | A 中 `GET /v1/customers`，自动翻页 |
   | Microsoft Graph | `DelegatedAdminRelationship.Read.All` | A 中读取有效 GDAP 关系；不需要客户 Graph 目录读取权限 |
   | Azure Service Management / Azure Resource Manager | `user_impersonation` | 在每个客户租户中以用户身份读取订阅、资源和 Monitor |

4. 在证书和密码中新建有到期日的客户端密码，保管**值**，记下客户端 ID 和过期时间。
   确认委托用户 A 可用 MFA 登录 Partner Center、读取客户列表和 GDAP 关系，并在客户对应的
   GDAP/Azure 管理安全组中。AOBO、订阅 RBAC、应用同意和 GDAP 关系是不同检查项。
   A 账号不能完成某项管理动作时，请相应管理员执行；不要用 B 为 A 的目录授权。

### A2 · B 账号：部署基础设施

Windows PowerShell **7**、Azure CLI（含 Bicep 和 containerapp 扩展），在项目根目录使用同一个终端。
此处假设全新资源组、public 模式，邮件关闭。若之前部署过，先在 B 的资源组 → 部署中查看
失败操作及已创建资源，保持原 RG、前缀、网络模式和身份。**不要在已有运行实例重跑初始化**；
原有 Storage 的完整生命周期策略按第 6.3 节读取保留，不能用空数组覆盖。已有 Lighthouse
客户数据的实例请另建隔离环境，不支持直接切换或混合。

```powershell
$ErrorActionPreference = 'Stop'
$A = '<租户 A GUID>'
$B = '<租户 B GUID>'
$Sub = '<B 的订阅 GUID>'
$CollectorApp = '<A 的多租户采集应用 Client ID>'
$RG = 'aoai-partner-rg'
$Location = 'swedencentral'
$Deployment = 'aoai-partner-platform'
$Params = 'infra\bicep\partner.parameters.local.json'
$Template = 'infra\bicep\main.bicep'
function Run-AzCli {
    az @args
    if ($LASTEXITCODE -ne 0) { throw 'Azure CLI 执行失败，停止并检查上一条错误。' }
}
Run-AzCli login --tenant $B --output none
Run-AzCli account set --subscription $Sub
$ctx = Run-AzCli account show -o json | ConvertFrom-Json
if ($ctx.tenantId -ne $B -or $ctx.id -ne $Sub) { throw 'B 上下文不匹配' }
$ctx.user.name # 确认是 B@B.com
Run-AzCli extension add --name containerapp --upgrade
Run-AzCli bicep version
foreach ($rp in 'Microsoft.App','Microsoft.Storage','Microsoft.ContainerRegistry','Microsoft.ManagedIdentity',
    'Microsoft.Network','Microsoft.OperationalInsights','Microsoft.Insights','Microsoft.KeyVault') {
    Run-AzCli provider register --namespace $rp --subscription $Sub --wait
}
Run-AzCli group create --subscription $Sub -n $RG -l $Location -o none
if (!(Test-Path $Params)) { Copy-Item 'infra\bicep\partner-public.parameters.example.json' $Params }
```

在 B 的 IAM → 查看我的访问权限，确认能注册提供程序、建资源组，且在目标范围具有 Owner 或等效的
资源写入、`Microsoft.Authorization/roleAssignments/write` 和 `Microsoft.Authorization/locks/write`。
只有 Contributor 不够。Owner 不等于 Key Vault 数据面角色。

编辑 `$Params` 中的 `parameters`，**新增** `"cspEnabled": { "value": true },`。
按第 3.1 节填实际 `location`、前缀、发件邮箱及允许域、标签，不要保留示例地址。
全新安装 `deployWebApp=false`、`containerImage=""`、`existingStorageLifecycleRules=[]`、
`mailAuthorizationReady=false`。邮件不影响采集。不要填写采集机密。

```powershell
if ((Get-Content $Params -Raw | ConvertFrom-Json).parameters.cspEnabled.value -ne $true) { throw '尚未启用 CSP' }
$DeployArgs = @('--subscription',$Sub,'-g',$RG,'-n',$Deployment,'--template-file',$Template,'--parameters',"@$Params")
Run-AzCli deployment group what-if @DeployArgs
# 检查无意外删除、无客户资源、专用 Key Vault 只给 Collector 读取权限。审批后单独执行：
Run-AzCli deployment group create @DeployArgs -o none
function Get-Outputs {
    Run-AzCli deployment group show --subscription $Sub -g $RG -n $Deployment --query properties.outputs -o json | ConvertFrom-Json
}
$out = Get-Outputs
$Vault = $out.cspVaultName.value
$Acr = $out.registryName.value
if (!$Vault -or !$Acr) { throw '缺少 CSP Vault 或 ACR 输出，检查参数和模板版本。' }
```

专用保管库采用 Entra RBAC 和清除保护，使用公有云 HTTPS 终结点；不要混放其他秘密。
若 B 策略禁止公有端点，需先打通 Job 和授权工作站到保管库的私网/DNS，再继续。
原模板的解除身份和资源锁仍保留，但 CSP 不使用其授权，不部署任何客户 Lighthouse 模板。

### A3 · B 账号：构建并部署本地修改版

```powershell
$tag = 'csp-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
$repoTag = "tokenusagealert-web:$tag"
Run-AzCli acr build --subscription $Sub -r $Acr -t $repoTag -f 'apps\web\Dockerfile' .
$digest = Run-AzCli acr repository show -n $Acr --image $repoTag --query digest -o tsv
if ($digest -notmatch '^sha256:[0-9a-f]{64}$') { throw '无有效镜像摘要' }
$registry = Run-AzCli acr show -n $Acr --query loginServer -o tsv
$image = "$registry/tokenusagealert-web@$digest"
$image
```

在本地参数文件把 `containerImage.value` 改成刚输出的完整镜像地址，`deployWebApp.value` 改为
`true`，继续保留 `cspEnabled=true`。首次连续两阶段之间若有人修改 Storage 策略，先合并最新策略。

```powershell
$settings = (Get-Content $Params -Raw | ConvertFrom-Json).parameters
if (!$settings.cspEnabled.value -or !$settings.deployWebApp.value -or $settings.containerImage.value -ne $image) {
    throw '第二阶段参数未保存或镜像不一致'
}
Run-AzCli deployment group what-if @DeployArgs
# 确认后执行
Run-AzCli deployment group create @DeployArgs -o none
$out = Get-Outputs
$Web = $out.containerAppName.value
$Url = 'https://' + $out.containerAppFqdn.value
"$Url/.auth/login/aad/callback"
```

ACR 构建和读取 digest 需对应权限，ABAC 模式需另查仓库读权限。当前尚未配置 `csp-sam`，
此时定时任务可能报 Key Vault 404，属尚未初始化，不要临时改成其他身份。立即配置登录保护。

### A4 · A 创建登录应用，B 配置 Web，A 验证

1. **A** 在 A 的 Entra 新建第二个应用 `TokenUsageAlert-Web`，仅本目录（单租户），
   Web 重定向 URI 使用 A3 最后输出的地址。新建专用密码；企业应用 → 属性 → 需要分配用户 = 是；
   用户和组 → 仅分配获准查看所有客户的运维人员。此应用不需要 Partner Center、Graph GDAP 或 ARM 权限。
2. **B** 保持 Azure CLI 指向 B，下面 `-TenantId` 是登录颁发者 **A**，不是部署租户 B。

```powershell
$WebAppId = '<A 的单租户 Web Client ID，不是 CollectorApp>'
$webSecret = Read-Host '输入 Web 应用密码值' -AsSecureString
try {
    .\infra\bicep\scripts\configure-entra-auth.ps1 -ResourceGroup $RG -ContainerAppName $Web `
        -TenantId $A -ClientId $WebAppId -ClientSecret $webSecret
} finally { $webSecret.Dispose() }
curl.exe -s -o NUL -w "%{http_code}" "$Url/api/v1/tenants"
```

3. 匿名必须 401 或登录跳转，若返回 200 立即停止。用无痕窗口验证 A 已分配用户可登录、
   未分配用户被拒并能正常退出。验证后才能写入 CSP 凭据。B 有 Azure 权限不代表可以登录后台。

### A5 · 先 B 后 A：安全写入委托

仅在受信的本机 PowerShell 7 会话操作。B 管理员在专用保管库 → 访问控制 (IAM) 给写入人 B
临时授予 `Key Vault Secrets Officer`，并确保可读保管库资源；等待生效。Collector 的
`Key Vault Secrets User` 已由模板创建。不要给 Web、邮件或价格身份授权。

```powershell
Install-Module PartnerCenter,Az.Accounts,Az.KeyVault -Scope CurrentUser -Repository PSGallery
.\infra\bicep\scripts\configure-csp-delegation.ps1 `
    -PartnerTenantId $A -ApplicationId $CollectorApp -HostTenantId $B `
    -SubscriptionId $Sub -ResourceGroup $RG -VaultName $Vault
```

按提示依次：① Az PowerShell 选 **B**（与 `az login` 分离）；② 输入 **A 的采集应用密码值**，
不是用户密码或 Web 密码；③ 浏览器选 **A** 的授权运维用户完成 MFA。脚本使用
`New-PartnerAccessToken -UseAuthorizationCode`，将委托写为单个 `csp-sam` 版本，不打印令牌。
成功后撤回 B 临时写入角色，关闭授权会话。若模块加载冲突，使用干净的 `pwsh -NoProfile`
重新定义 A2 变量及 `$Vault`，不要手工复制令牌。

**续期**：Job 每次启动读取最新版本，只读不回写。脚本设定 60 天有效期，建议第 45 天或
应用密码到期前（取更早者）重复 A5，确认新版本同步成功。MFA、条件访问、撤销同意或用户变更
可能要求更早交互授权。禁止通过关闭 MFA 绕过。紧急停用应先停止调度/手动触发，禁用保管库
凭据版本、撤销 Entra 授权及用户会话，检查在途执行和未过期令牌，保留审计。

### A6 · A 账号：自动发现、检查异常、逐客户同意

1. 登录 `$Url` → 租户与授权 → **同步 CSP 客户**。等待完成后刷新。页面默认列“待核查”，
   切换“显示全部客户”，可按名称或 Tenant ID 搜索。清单仅覆盖当前委托用户在 Partner Center
   可见的客户；先与同一用户的客户列表核对。A、B 自身不作为客户采集。
2. 按下表处理，修复后重新同步。**没有客户 Lighthouse 步骤**。本系统不自动授予任何权限。

| 检查结果 | 谁来处理 |
| --- | --- |
| 无有效 GDAP | A 在 Partner Center → 客户 → 管理关系核对有效期、安全组；需要时按流程由客户批准。此时不请求客户 ARM，AOBO 标为未检查 |
| GDAP 未知、整次失败 | A 检查 Graph 委托同意、用户角色及 API 状态，不能据此判定没有 GDAP |
| 委托认证失败，如 AADSTS65001 | A 检查该客户是否明确同意采集应用的 ARM 委托权限；必要时按下面流程补充。MFA/条件访问错误先核对登录日志 |
| ARM 拒绝或无可见订阅 | A 在该客户上下文核对安全组成员、AOBO/订阅 IAM、订阅是否存在。客户可撤销 RBAC；403、空列表都不是“确定没有 AOBO”的证据 |
| 无可用订阅 | A 检查订阅状态，非 Enabled 不采集 |
| 可读 | 至少一个 Enabled 订阅可见。核对订阅 ID；不能证明全部订阅可见、具体授权来源或每个资源都可读 |
| 检查失败 | 检查限流、分页、网络与授权同步 Job 日志；失败不作为客户撤销证明 |

3. **应用同意是逐客户的，不是每次同步都需要操作。** 仅在已获客户授权且缺少同意时，
   由客户管理员审核同意 ARM 委托，或由 A 已获授权的代理管理员代办。
   Partner Center 自动化同意 API 要求操作者属于 AdminAgents，并在目标客户 GDAP 安全组中
   拥有 Application Administrator 或 Cloud Application Administrator。仅 Azure Owner 不足。
   有权限且经审批的 A 管理员可在独立 PowerShell 会话对**一个**客户执行：

```powershell
Import-Module PartnerCenter
Connect-PartnerCenter -Tenant '<A 的 Tenant ID>' # 选择经授权的 A 管理员并完成 MFA
$grant = New-Object Microsoft.Store.PartnerCenter.Models.ApplicationConsents.ApplicationGrant
$grant.EnterpriseApplicationId = '797f4846-ba00-4fd7-ba43-dac1f8f63013' # Azure Service Management
$grant.Scope = 'user_impersonation'
New-PartnerCustomerApplicationConsent -CustomerId '<目标客户 Tenant ID>' `
    -ApplicationId '<A 的采集应用 Client ID>' -DisplayName 'TokenUsageAlert-CSP-Collector' `
    -ApplicationGrants @($grant)
Disconnect-PartnerCenter
```

若已有其他授权先核对现有 grants，不要覆盖；如身份不具备代办权、API 不允许或客户政策禁止，
停止并请客户管理员处理。不要给客户申请总代 Graph/Partner Center 权限。应用同意本身不会创建 AOBO。

### A7 · A 验收，B 运维

1. **A** 在设置同步价格，确认已产生价格快照。选一个已有真实用量的客户，核对订阅范围，
   在租户详情设置名称和 USD/小时阈值，点击启用。其他新发现客户保持未启用。**启用以租户为单位**，
   后续新发现的可见 Enabled 订阅也会进入此客户的范围。
2. **A** 在费用概览点击“采集上一完整小时”，对照客户 Azure Monitor 中相同部署和时间窗的
   Token 指标，核对覆盖率、失败项及价格。费用是估算，不是 Partner Center 结算账单。
3. **B** 在 Container Apps Jobs → 执行历史核对 `-auth-sync`（每小时 :10）和 `-usage`
   （:15）。也可用 A3 终端执行 `Run-AzCli containerapp job execution list -g $RG -n $out.authorizationSyncJobName.value -o table`。
   同步失败、尚在运行或超过 2 小时，采集不会使用旧授权兜底；若同步超过 5 分钟，等完成后在整点前手动重试。
   单个客户失权会保留原配置和历史，但该轮不会读取该客户；恢复后原已启用客户会继续采集。
   未授权、缺数据或 202 均不等于 0 消耗或采集成功。邮件先保持关闭。
4. 更新时 B 使用新镜像 digest，保留 `cspEnabled=true`、实际生命周期规则及身份，按第 9 节
   复核登录保护。不要把旧 Lighthouse 镜像部署到已写入 `csp-gdap` 记录的实例。

依据：[Partner Center API 资格](https://learn.microsoft.com/partner-center/developer/set-up-api-access-in-partner-center) ·
[Secure Application Model](https://learn.microsoft.com/partner-center/developer/enable-secure-app-model) ·
[GDAP 逐客户应用同意](https://learn.microsoft.com/partner-center/developer/gdap-and-secure-application-model) ·
[Graph GDAP 清单](https://learn.microsoft.com/graph/api/tenantrelationship-list-delegatedadminrelationships) ·
[AOBO 与 Azure RBAC](https://learn.microsoft.com/partner-center/customers/azure-plan-manage)。

---

以下第 1–11 节为**默认 Lighthouse 模式**，不使用方案 A 时按此安装。

## 1. 部署方案与改动评估

当前测试实例已经使用 **Container Apps Consumption workload profile**，并非 Dedicated。
原方案额外配置了 VNet、Blob Private Endpoint 和 Private DNS。

新增简化方案不需要改采集、计价、Blob JSON、GUI 或告警业务逻辑。主要改动是 Bicep
网络条件和合作伙伴邮箱参数，属于小范围基础设施适配。

| 项目 | 简化方案：`storageAccessMode=public` | 原方案：`storageAccessMode=private` |
| --- | --- | --- |
| 推荐用途 | 合作伙伴首个独立实例，政策允许公网数据端点 | 有私网/网络隔离要求 |
| Container Apps | Consumption，Azure 默认网络 | Consumption，客户 VNet 集成 |
| Blob 网络 | 公网 HTTPS 端点，允许网络连接 | 公网关闭，Private Endpoint + Private DNS |
| Blob 数据授权 | 托管身份 + container-scope RBAC | 相同 |
| 匿名访问 / 存储密钥 | **均关闭** | **均关闭** |
| Web 登录 | 单租户 Entra Easy Auth、运维用户分配 | 相同 |
| 持久化 | Blob JSON；无需数据库、AKS 或持久磁盘 | 相同 |

**公网端点不等于公开数据。**所有 Blob container 仍为 `publicAccess=None`；没有数据角色
的用户不能读写。Storage `allowBlobPublicAccess=false`、`allowSharedKeyAccess=false`，
不使用存储密钥、connection string 或 SAS。公网方案减少网络组件，但不能代替私网的网络隔离。

模板默认仍是 `private`，因此旧实例不会因默认值而开放公网。简化方案必须显式选择，
使用新资源组/新前缀安装。**不要在已有实例上直接切换该参数**：Container Apps 网络类型
不能原地更换，且同名 Storage 的网络策略可能被修改。迁移旧实例需要单独方案。

### 成本边界

- Consumption 是按使用计费，不是免费；Web 当前最少 1、最多 3 个副本，保留常驻副本。
- 四类 Job 按计划启动；Storage ZRS、版本/软删除、ACR Basic、日志等另有费用。
- public 方案不创建本项目的 VNet/Private Endpoint/Private DNS，不部署 Dedicated profile。
- 平台显示的模型费用是 USD 零售价估算，不是平台基础设施费用，也不是客户实际账单。
- 本次模板已编译并做配置契约检查；新合作伙伴环境仍需执行自己的 what-if、部署和验收。

## 2. 安装前准备

### 2.1 管理员与权限

| 工作 | 需要的身份/权限 |
| --- | --- |
| 创建平台资源和 RBAC | 合作伙伴订阅 Owner，或 Contributor 加足够的角色分配权限 |
| 注册 Web 登录应用、分配用户/组 | 合作伙伴 Entra 应用管理员及相应企业应用管理权限 |
| 配置单邮箱发信 | 合作伙伴 Exchange 管理员及相应 Organization Management 权限 |
| 委派客户订阅 | **客户**订阅 Owner 或等效 Lighthouse 部署/授权权限 |

Azure 订阅 Owner 不自动等于 Entra 或 Exchange 管理员。Web 用户、客户读取身份、邮箱
身份是不同的授权边界。不要使用原实例的 tenant ID、client ID、identity object ID 或邮箱。

准备以下信息：

- 合作伙伴 Entra tenant ID 和平台 Azure subscription ID；
- 新资源组名称、区域、3–18 字符的小写资源前缀；
- 一个属于该合作伙伴 Microsoft 365 组织的 Exchange Online 发件邮箱；
- 运维收件人及允许收件域；
- 允许登录后台的运维用户/组；
- public/private 方案选择，以及 Azure Policy 是否允许所选网络配置。

一个实例支持多个客户租户，每个租户支持多个**明确委派的订阅**。第一版运维用户共享
全部租户清单，没有按运维用户隔离客户或客户自助门户。

### 2.2 工具

- Azure CLI，包含 `containerapp` 扩展和可用的 Bicep CLI；
- Bash（Linux、macOS 或 Windows WSL）用于部署示例；
- PowerShell 7 和 `ExchangeOnlineManagement` 用于登录/邮箱脚本；
- 源代码交付包或已获准访问的 Git 仓库。

检查/准备工具：

```bash
az version
az extension add --name containerapp --upgrade
az bicep version
```

生产镜像可由 `az acr build` 远程构建，安装机不必运行 Docker、Node.js 或 pnpm。
本地开发/测试才需要 Node.js 24、pnpm 12.6。

### 2.3 登录并确认作用域

以下值全部替换为本合作伙伴的信息；变量只在当前终端有效。

```bash
set -euo pipefail
PARTNER_TENANT_ID="替换为合作伙伴租户GUID"
SUB="替换为合作伙伴平台订阅GUID"
RG="aoai-partner-rg"
LOCATION="swedencentral"
DEPLOYMENT="aoai-partner-platform"
PARAMS="infra/bicep/partner.parameters.local.json"

az login --tenant "$PARTNER_TENANT_ID"
az account set --subscription "$SUB"
az account show --query '{tenantId:tenantId,subscriptionId:id,name:name}' -o json
```

确认输出与预期完全一致。示例 `swedencentral` 与 Storage ZRS 配置兼容；更换区域前确认
Container Apps、Jobs、ACR、Log Analytics 和 ZRS 可用性及订阅配额。

管理员可检查/注册需要的 resource providers：

```bash
for PROVIDER in Microsoft.App Microsoft.Storage Microsoft.ContainerRegistry \
  Microsoft.ManagedIdentity Microsoft.Network Microsoft.OperationalInsights Microsoft.Insights
do
  az provider register --subscription "$SUB" --namespace "$PROVIDER" --wait
done
```

## 3. 参数与两阶段部署

### 3.1 复制并填写参数

```bash
cp infra/bicep/partner-public.parameters.example.json "$PARAMS"
```

编辑复制的 JSON，而不是修改公共示例：

| 参数 | 应填写的值 |
| --- | --- |
| `location` | 与安装区域一致 |
| `namePrefix` | 新实例前缀，例如 `aoai-partner`；不要复用原测试前缀 |
| `storageAccessMode` | `public`；需要原配置时改为 `private` |
| `mailSenderMailbox` | 自己的实际邮箱，例如 `aoai-alerts@your-company.com` |
| `mailAllowedRecipientDomains` | 自己的允许域数组，例如 `["your-company.com"]` |
| `mailAuthorizationReady` | 安装初期必须为 `false` |
| `deployWebApp` / `containerImage` | 第一阶段 `false` / 空字符串 |
| `existingStorageLifecycleRules` | **全新 Storage** 为 `[]`；已有账号必须先读出现有完整规则 |
| `tags` | 自己的环境、负责人等信息 |

`partner.example` 不是可发送邮件的真实组织地址，必须替换。邮箱域参数同时传给 Web、
Collector 和 Mail Dispatcher，不能只改 GUI 或其中一个 Job。
`usageShardCount=1`、并发 8/8/32 可用于初始安装；规模增大前再做真实容量评估。

私网参数另有 [prod.bicepparam.example](../infra/bicep/prod.bicepparam.example)作为参考。
本文两种模式均使用相同的 JSON 参数文件和部署命令，只有网络参数不同。

### 3.2 第一阶段：建立身份、Storage、ACR 和环境

此流程只适用于**新实例**。如果资源组/账号已经属于一个运行实例，停止并先看第 9 节。

```bash
az group create --subscription "$SUB" --name "$RG" --location "$LOCATION"

az deployment group what-if --subscription "$SUB" --resource-group "$RG" \
  --name "$DEPLOYMENT" --template-file infra/bicep/main.bicep \
  --parameters "@$PARAMS" deployWebApp=false

# 审核 what-if 后，才执行：
az deployment group create --subscription "$SUB" --resource-group "$RG" \
  --name "$DEPLOYMENT" --template-file infra/bicep/main.bicep \
  --parameters "@$PARAMS" deployWebApp=false
```

what-if 审核点：

- public 模式没有本项目 VNet、Private Endpoint 或 Private DNS；
- Storage 公网配置与选择一致，但匿名访问和 Shared Key 始终关闭；
- ACR admin user 关闭；五个分离的托管身份和 container-scope RBAC；
- 不创建客户模型资源，也不把 Contributor/Owner 给客户读取身份；
- 第一阶段没有 Web 或四类执行 Job，未开启邮件。

读取部署输出：

```bash
az deployment group show --subscription "$SUB" --resource-group "$RG" \
  --name "$DEPLOYMENT" --query properties.outputs -o json

ACR=$(az deployment group show --subscription "$SUB" -g "$RG" -n "$DEPLOYMENT" \
  --query properties.outputs.registryName.value -o tsv)
STORAGE=$(az deployment group show --subscription "$SUB" -g "$RG" -n "$DEPLOYMENT" \
  --query properties.outputs.storageAccountName.value -o tsv)
```

保存非敏感输出供后续使用。Collector/offboarding 的 **principal/object ID** 是客户委派
使用的身份；client ID 用于程序选择托管身份。不要混用，也不要把 Web 登录 App ID 当成 Collector。

### 3.3 构建本合作伙伴的镜像

```bash
TAG="partner-install-$(date -u +%Y%m%d-%H%M%S)"
az acr build --subscription "$SUB" --registry "$ACR" \
  --image "tokenusagealert-web:$TAG" --file apps/web/Dockerfile .

DIGEST=$(az acr repository show --subscription "$SUB" --name "$ACR" \
  --image "tokenusagealert-web:$TAG" --query digest -o tsv)
LOGIN_SERVER=$(az acr show --subscription "$SUB" --name "$ACR" \
  --query loginServer -o tsv)
IMAGE="$LOGIN_SERVER/tokenusagealert-web@$DIGEST"
printf '%s\n' "$IMAGE"
```

只有构建成功且 digest 为实际 `sha256:...` 时继续。部署使用不可变 digest，不用 `latest`，
也不引用原合作伙伴 ACR。镜像内包含 Web 及四类 Job，不需要分别打包。

### 3.4 第二阶段：启用 Web 与 Jobs

```bash
az deployment group what-if --subscription "$SUB" -g "$RG" -n "$DEPLOYMENT" \
  --template-file infra/bicep/main.bicep \
  --parameters "@$PARAMS" deployWebApp=true containerImage="$IMAGE"

# 审核后：
az deployment group create --subscription "$SUB" -g "$RG" -n "$DEPLOYMENT" \
  --template-file infra/bicep/main.bicep \
  --parameters "@$PARAMS" deployWebApp=true containerImage="$IMAGE"

WEB=$(az deployment group show --subscription "$SUB" -g "$RG" -n "$DEPLOYMENT" \
  --query properties.outputs.containerAppName.value -o tsv)
FQDN=$(az deployment group show --subscription "$SUB" -g "$RG" -n "$DEPLOYMENT" \
  --query properties.outputs.containerAppFqdn.value -o tsv)
PUBLIC_URL="https://$FQDN"
printf '%s\n' "$PUBLIC_URL"
```

将 `deployWebApp=true` 和该 `containerImage` 保存回本地参数文件，避免下次操作误用 bootstrap
参数。此时**还不能接入客户或把后台交给用户**：立即完成下一节登录保护，并确认拒绝匿名访问。
邮件保护仍为 false。

## 4. 配置后台 Entra 登录

### 4.1 注册应用

在合作伙伴 Entra 管理中心：

1. **应用注册 → 新注册**，选择本组织目录用户（单租户）。
2. 添加 **Web** 重定向 URI：`https://<实际FQDN>/.auth/login/aad/callback`。
3. 保存 application/client ID、tenant ID。
4. 创建 client secret，安全保管其**值**及到期时间，不是 secret ID。
5. 在对应**企业应用**开启“需要分配用户”，分配获准运维用户/组。

按组分配可能需要 Entra 许可；首次可使用明确的个人用户分配。不要把客户用户分配为
后台用户来替代 Lighthouse 授权。

### 4.2 使用已有脚本

在 PowerShell 7 终端重新确认 Azure CLI 上下文；不要假设另一个 Bash/Cloud Shell 的登录
和变量在这里存在。用本合作伙伴值替换下方占位符：

```powershell
az login --tenant "<合作伙伴tenant-ID>"
az account set --subscription "<平台subscription-ID>"

$secret = Read-Host "输入 Web 登录应用的 client secret 值" -AsSecureString
./infra/bicep/scripts/configure-entra-auth.ps1 `
  -ResourceGroup "aoai-partner-rg" `
  -ContainerAppName "aoai-partner-web" `
  -TenantId "<合作伙伴tenant-ID>" `
  -ClientId "<Web应用client-ID>" `
  -ClientSecret $secret
$secret = $null
```

脚本接收已有 app/secret，不创建 Entra app、用户分配或 Key Vault。CLI 失败会报错，
不能把“脚本已运行”当作登录已受保护。不要开 debug 日志、保存 secret 到 Git/参数文件/
聊天，或把含 secret 的命令输出交付给客户。

### 4.3 验证登录保护

- 未登录浏览器访问网站应进入 Entra 登录或被拒绝；
- 已分配运维用户可登录；未分配用户不能访问；
- 无凭据请求 `/api/v1/tenants` 必须为 401 或登录跳转，不能返回客户 JSON；
- `/.auth/logout` 可退出；使用无痕窗口验证匿名和未获准用户。

在 Bash 中可检查匿名 API：

```bash
curl --silent --show-error --output /dev/null --write-out 'HTTP %{http_code}\n' \
  "$PUBLIC_URL/api/v1/tenants"
```

**如果返回 200，停止接入，先修复 Easy Auth。**外部 health URL 也可能被 Easy Auth 拦截；
检查健康状态应看 Container Apps revision/probes，不要因此关闭认证。

## 5. 生成客户 Lighthouse 接入材料

每个客户订阅各部署一次。Collector 只读资源/Monitor；独立 offboarding 身份仅获
`Managed Services Registration assignment Delete Role`，不会删除客户模型或业务资源。

从本合作伙伴部署输出取值：

| 输出 | 用途 |
| --- | --- |
| `collectorIdentityPrincipalId` | 客户 Reader 委派的 object ID |
| `offboardingIdentityPrincipalId` | 客户解除管理委派的 object ID |
| 合作伙伴 Entra tenant ID | `managedByTenantId` |

参数模板 [subscription.parameters.json](../infra/lighthouse/subscription.parameters.json)故意保留
占位符，不包含原实例身份。填入三个实际值后保存为
`infra/lighthouse/subscription.parameters.local.json`，不要分发未填写的模板。

把以下两个文件交给客户：

1. [subscription.json](../infra/lighthouse/subscription.json)：订阅级 ARM 模板；
2. 填写后的本合作伙伴参数文件。

客户通过 **Azure Lighthouse → 服务提供商 → 服务提供商套餐 → 通过模板添加**
上传模板和参数，在选定客户订阅审阅并创建。完整步骤见
[Lighthouse 接入说明](../infra/lighthouse/README.md)。

客户也可在自己的 Azure CLI 上下文中部署：

```bash
az login --tenant "<客户tenant-ID>"
az deployment sub what-if --subscription "<客户subscription-ID>" \
  --location swedencentral --name aoai-cost-lighthouse \
  --template-file infra/lighthouse/subscription.bicep \
  --parameters managedByTenantId="<合作伙伴tenant-ID>" \
    collectorPrincipalId="<Collector object-ID>" \
    offboardingPrincipalId="<Offboarding object-ID>"
```

客户批准后将 `what-if` 换为 `create`。多个订阅逐个重复；不要在合作伙伴订阅部署一次后
以为取得客户全租户权限。已有客户更新委派时保留原 offer/Collector/definition，不创建重叠套餐。

**稳定性要求：**客户委派引用身份 object ID。删除再创建同名托管身份会得到不同 ID，需要
客户重新授权；资源组/身份不可随意重建。模板保护 offboarding 身份；Collector 的删除保护
需要管理员另行落实，并记录恢复与重新授权方案。

## 6. 授权邮件与启用通知

平台采集与邮箱授权互不依赖；未授权邮件时仍可查看费用。这里只适用同一合作伙伴
Microsoft 365 组织的 Exchange Online 邮箱，不使用个人 SMTP/邮箱密码。

### 6.1 Exchange 组织前提

在 PowerShell 7 管理员终端：

```powershell
Install-Module ExchangeOnlineManagement -Scope CurrentUser -Repository PSGallery
Import-Module ExchangeOnlineManagement
Connect-ExchangeOnline -UserPrincipalName "<本组织Exchange管理员邮箱>" -ShowBanner:$false
Get-OrganizationConfig | Format-List IsDehydrated
Disconnect-ExchangeOnline -Confirm:$false
```

如果 `IsDehydrated=True` 或创建 scope 时要求组织自定义，先取得组织管理员批准，再执行
`Enable-OrganizationCustomization`；这是组织级变更，不是普通网页设置。

### 6.2 单邮箱 App RBAC

使用部署输出中的 `mailIdentityClientId` 和 `mailIdentityPrincipalId`：

```powershell
./infra/bicep/scripts/configure-mailbox-rbac.ps1 `
  -ApplicationId "<mailIdentityClientId>" `
  -ServicePrincipalObjectId "<mailIdentityPrincipalId>" `
  -SenderMailbox "aoai-alerts@your-company.com" `
  -AdminUser "<本组织Exchange管理员邮箱>" `
  -ScopeName "aoai-partner-sender"
```

脚本只配置 `Application Mail.Send`，并确认 scope 只含指定发件邮箱。成功必须看到
`ScopedMailSend: true`；否则保持真实发信关闭，排查授权/传播延迟。

**不要添加全组织 Graph `Mail.Send` 或 `Mail.Read` 代替单邮箱授权。**
App RBAC 限制发件邮箱，不限制收件人；应用的允许域校验不是 Exchange transport rule。
生产推广前另行审核专用邮箱和收件限制，不自动给已有个人业务邮箱套全局规则。

### 6.3 开启部署保护开关

把本地参数文件 `mailAuthorizationReady` 改为 true。重部署前读取当前完整生命周期规则：

```bash
RULES=$(az storage account management-policy show --subscription "$SUB" -g "$RG" \
  --account-name "$STORAGE" --query policy.rules -o json)

az deployment group what-if --subscription "$SUB" -g "$RG" -n "$DEPLOYMENT" \
  --template-file infra/bicep/main.bicep \
  --parameters "@$PARAMS" existingStorageLifecycleRules="$RULES"

# 审核后使用相同参数：
az deployment group create --subscription "$SUB" -g "$RG" -n "$DEPLOYMENT" \
  --template-file infra/bicep/main.bicep \
  --parameters "@$PARAMS" existingStorageLifecycleRules="$RULES"
```

此时参数文件应已经保存真实 image、`deployWebApp=true`、正确邮箱/域和固定网络模式。
读取现有规则失败必须停止，不能用 `[]` 猜测继续，也不能重置旧已授权实例的邮件开关。
重部署后重新确认 Easy Auth 和用户分配仍有效。

### 6.4 网页测试后才启用自动通知

1. 在**设置 → 告警与邮件**核对发件邮箱，填本组织实际运维收件人并保存，先不启用通知。
2. 显式发送一封授权测试邮件，刷新状态，核对收件箱/垃圾邮件或 Exchange 跟踪。
3. `Graph 已接受`只表示请求被接受，不表示最终送达。确认真实收件后先保持自动通知关闭，
   完成第 7 节价格/授权/采集初始化，再启用自动告警，避免初始缺数据产生噪声通知。
4. 费用首次超限和持续超限每 6 小时提醒；标题/正文包含 USD 估算金额。
   **费用恢复只记录，不发送恢复邮件**；数据质量异常/恢复通知保持不变。

更换发件邮箱会关闭自动通知，新邮箱需要重新授权及测试。不要复制原实例的
`configuration/alerting.json` 或邮箱授权验证记录。

## 7. 初始化与无付费用量验收

### 7.1 首次同步

- 在**设置**手动启动一次价格同步，等运行状态成功且出现有效快照；不必等到午夜。
- 在**租户与授权**同步 Lighthouse，核对客户、订阅和授权状态。
- 预登记可选，发现不自动启用。设置租户名称及 USD/小时阈值，显式启用。
- 在**费用概览**启动“采集上一完整小时”，完成后刷新，进入租户详情核对覆盖率和来源。

手动启动固定 Job 也可以使用 Azure CLI，Job 名称以部署输出为准：

```bash
PRICING_JOB=$(az deployment group show --subscription "$SUB" -g "$RG" -n "$DEPLOYMENT" \
  --query properties.outputs.pricingJobName.value -o tsv)
az containerapp job start --subscription "$SUB" -g "$RG" --name "$PRICING_JOB"
az containerapp job execution list --subscription "$SUB" -g "$RG" --name "$PRICING_JOB" -o table
```

启动返回成功/HTTP 202 不等于采集或同步成功，必须核对运行摘要及持久化结果。

### 7.2 验收清单

- [ ] 最新 Web revision Healthy，有明确的 100% 流量目标；匿名/未分配用户不能读业务 API。
- [ ] 五类托管身份、container-scope 数据角色和 ACR pull 正确；Collector 客户侧仍为 Reader。
- [ ] 网络模式与安装选择一致；Blob 匿名、Shared Key 和 ACR admin user 仍关闭。
- [ ] 价格快照成功保存；失败不会用空文件覆盖旧价。
- [ ] 每个客户的目标订阅独立委派，未委派订阅不会混入，客户之间不串数据。
- [ ] 启用后小时记录可读回；来源为 Models - Usage `InputTokens/OutputTokens`。
- [ ] 无用量和采集失败分开；partial 是小计，无可信金额显示“—”，不补零。
- [ ] 真实邮件授权/收件验收通过后才启用；恢复邮件不投递，超限邮件包含估算金额。
- [ ] 保存参数、image digest、身份 object ID、授权管理员、secret 到期及撤销/恢复方法。

**安装验收不需要主动调用模型。**没有用量也可验证授权、采集和存储；价格匹配/超限
实量测试须另行批准模型、次数和预算，不能从原演示配置自动生成付费 prompts。

## 8. 运行节奏与业务限制

| 功能 | 当前行为 |
| --- | --- |
| 授权同步 | UTC `10 * * * *` |
| 用量采集 | UTC `15 * * * *`，精确读取上一完整小时 PT1H |
| 资源发现 | 每订阅缓存 2 小时；不默认回补历史 |
| 价格同步 | UTC `0 16 * * *`，即北京时间每日 00:00 |
| 邮件投递 | UTC `*/2 * * * *`，处理持久化 Outbox |
| 展示时区 / 币种 | 固定北京时间 / USD，不提供任意时区或币种设置 |
| 费用历史 / 价格备份 | 查询 240 小时 / 逻辑 90 天；物理生命周期、版本/软删除另计 |

官方价格仍仅 Azure OpenAI；其他 Foundry 模型可采集 token，缺价可后续录入手动文本
token 备用规则。官方价格优先，手动价不覆盖适用官方价。未知计费条件显示区间；
下限超过阈值才超限，上限也已知且不超限才内部恢复。新小时为暂定，不自动 final。
图片数、秒数、容量小时等缺少计量时不从 token 总数猜完整实际费用。

更多规则和保留边界见 [技术设计](technical-design.md)。

### 缓存与 priority 的指标限制（2026-11-06 源码更新）

- OpenAI priority 不是独立 token 指标，而是 `ServiceTierResponse`；新采集器用
  `ProcessedPromptTokens/GeneratedTokens` 的响应档位分组补充 Models，逐部署核对同小时
  输入/输出总量后才计价。不按请求档位猜价，不重复计数。
- OpenAI 缓存命中率是 Percent/Average，并非精确 cached token 数。2026-11-11 的 version 4
  源码按用户选择，用输入 × 比例推算缓存读取并按各实际档位缓存单价计费；各档位采用
  同一部署比例是估算假设。比例不可用时不推断零缓存，保留普通输入估算。
  GPT 写入没有适用的精确 Monitor counter；未知写入仅替换非缓存输入费用构造上限，
  不再将完整写入价格叠加一遍。精确读写仍需响应级 `cached_tokens/cache_write_tokens`。
- Anthropic 的 `cacheReadInputTokens/ephemeral5mInputTokens/ephemeral1hInputTokens`
  只保存适用 provider 的独立数量。没有验证相应单价/TTL 费用前仍为部分估算，不新增官方价格。
- 补充能力由运行时 metricDefinitions 确认。标准 Lighthouse Reader 包含所需的管理面读取；
  403 不能通过扩大角色或添加存储密钥来绕过。
- 新小时明细有可选 `billingTelemetry`，version 4 还包含 `cacheReadEstimate` 和缓存读取
  价格引用。**先部署兼容 Web/API reader，再升级 Usage
  Collector**；旧版严格 schema reader 不能保证读取新字段。既有历史不自动改写。
  当前 `ms-ext` 实例已于 2026-11-06 按 reader-first 顺序上线至 revision `0000021`，
  并通过实际 Collector 的指标定义/空用量验证；没有制造付费流量。合作伙伴自己的环境
  仍须按第 9 节单独审批升级，不能从原实例上线推断其他环境已经发布。

官方依据与完整状态说明见
[缓存/档位指标设计](technical-design.md#351-官网核实的缓存priority-指标与当前边界2026-11-06)。

## 9. 升级、回滚与移交边界

### 升级

1. 保存当前 image digest、网络模式、分片/并发、邮箱保护状态和身份输出。
2. 从 Storage 读出完整 `policy.rules`，不能只传本应用规则或旧的空示例。
3. 构建新 digest，更新自己的参数文件；保持网络、身份、邮箱、已有规则和分片设置。
4. what-if 审阅后部署。核对新 revision Healthy/流量、Jobs 和登录保护。
5. 兼容滚动发布时先更新 Mail 再更新 Usage/Web；通过后定向停用旧的零流量 Web revision。
6. 需要回滚时使用兼容旧 reader 的已记录 digest；不回滚客户授权、邮箱证明或历史金额。

主模板一次更新所有组件；特别的分阶段更新可用 Azure CLI 仅改现有容器 image，但须对
每个 Job 和 Web 验证原环境参数/身份/cron 未变。不要通过重新创建资源组实现普通升级。
分片变更涉及 topology/排空旧执行，不能把 `usageShardCount` 当作随意热改参数。

### 移交包

保留正式 `apps/`、`packages/`、`tests/`、`infra/`、`docs/` 和根依赖/构建配置。
原型已移除，不是正式运行依赖。`node_modules`、`dist`、本地 Azurite、测试结果、日志和
本地参数/secret 不应交付；不要把原平台 Blob 数据或 Exchange 模块缓存复制给合作伙伴。

在 Linux/WSL 的仓库根目录可打包源码（即使当前修改尚未提交）：

```bash
tar -cf ../tokenusagealert-partner.tar \
  --exclude=node_modules --exclude=dist --exclude=coverage \
  --exclude=playwright-report --exclude=test-results --exclude='*.tsbuildinfo' \
  --exclude='.env' --exclude='.env.*' --exclude='*.log' \
  --exclude='*.parameters.local.json' --exclude='*.local.bicepparam' \
  README.md .gitignore .dockerignore package.json pnpm-lock.yaml pnpm-workspace.yaml \
  tsconfig.base.json playwright.config.ts apps packages tests infra docs
tar -rf ../tokenusagealert-partner.tar .env.example
gzip ../tokenusagealert-partner.tar
```

检查包内不含 credentials、实际本地参数或客户数据后，通过双方批准的渠道交付。
不使用未经检查的 `git archive HEAD`：尚未跟踪/提交的正式代码会被漏掉。

新安装不继承原测试 tenant、收件人、阈值、手动价、费用历史或 Outbox。如需数据迁移，
先批准数据范围和访问权限，再单独设计；本指南没有自动数据迁移步骤。
已有测试实例的验收记录见 [RPI 历史记录](rpi-implementation-plan.md)，不是可照抄的安装参数。

## 10. 快速排障

| 现象 | 检查与处理 |
| --- | --- |
| 部署被 Policy/配额拒绝 | 核对区域、providers、角色和 public/private 选择；不要偷偷放开安全限制 |
| 镜像拉取失败 | ACR host/digest、MI `AcrPull`、传播延迟；不要启用 ACR admin 密码 |
| Blob 403 | MI client ID、container 数据角色、传播；人类 Owner 不自动有 Blob 数据角色，勿开 Shared Key |
| Blob 超时/DNS 错误 | public 检查 PNA/firewall；private 检查 VNet、PE/DNS；不要混用两个 profile |
| 一直等客户授权 | 客户订阅范围、合作伙伴 tenant ID、Collector **object ID**、同步及传播延迟 |
| 邮件仅预览/被阻止 | 邮箱组织、Mail identity、App RBAC、部署保护开关及允许收件域 |
| Retail Prices HTTP 429 | 价格源限流；有限重试后保留旧价，避免反复点击手动同步 |
| 有 token 没金额 | 看小时价格/覆盖问题；缺价不等于没采到用量，不复制其他型号价格猜测 |
| Mail unknown | 先核对 Exchange 消息跟踪，再人工关闭或确认重复风险后重投 |

## 11. 官方依据

- [Container Apps workload profiles](https://learn.microsoft.com/azure/container-apps/workload-profiles-overview)
- [Container Apps 网络与不可原地切换的网络类型](https://learn.microsoft.com/azure/container-apps/networking)
- [禁止 Blob 匿名访问](https://learn.microsoft.com/azure/storage/blobs/anonymous-read-access-prevent)
- [阻止 Shared Key 授权](https://learn.microsoft.com/azure/storage/common/shared-key-authorization-prevent)
- [Container Apps Entra 登录](https://learn.microsoft.com/azure/container-apps/authentication-entra)
- [Lighthouse 客户接入](https://learn.microsoft.com/azure/lighthouse/how-to/onboard-customer)
- [Exchange Application RBAC](https://learn.microsoft.com/exchange/permissions-exo/application-rbac)
