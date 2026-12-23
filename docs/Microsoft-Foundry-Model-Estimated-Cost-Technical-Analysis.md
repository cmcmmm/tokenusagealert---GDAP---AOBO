# Microsoft Foundry Model Estimated Cost (Preview) 技术原理与应用分析

> Microsoft Foundry 模型费用预估指标技术研究及 CSP 多租户 TokenUsageAlert 系统架构优化建议

---

## 文档信息

| 属性 | 内容 |
|---|---|
| 文档名称 | Microsoft Foundry Model Estimated Cost 技术原理与应用分析 |
| 文档版本 | v1.0 |
| 编制日期 | 2026-12-23 |
| 文档类型 | 技术研究 / 架构设计 / 应用优化 |
| 适用平台 | Microsoft Azure / Microsoft Foundry / Azure OpenAI |
| 适用对象 | CSP 合作伙伴、Azure 架构师、FinOps、开发及运维人员 |
| 关联项目 | TokenUsageAlert — GDAP / AOBO |
| 指标状态 | Public Preview（预览） |
| 文档语言 | 简体中文 |

---

## 目录

1. [执行摘要](#1-执行摘要)
2. [指标定义](#2-指标定义)
3. [底层工作原理](#3-底层工作原理)
4. [费用计算公式](#4-费用计算公式)
5. [Prompt Cache 缓存计价机制](#5-prompt-cache-缓存计价机制)
6. [价格来源与 CSP 采购价格](#6-价格来源与-csp-采购价格)
7. [Deployment Type 与计费模式](#7-deployment-type-与计费模式)
8. [模型覆盖范围](#8-模型覆盖范围)
9. [数据延迟与指标时效性](#9-数据延迟与指标时效性)
10. [Azure Monitor 指标采集](#10-azure-monitor-指标采集)
11. [数据准确性与已知限制](#11-数据准确性与已知限制)
12. [对 TokenUsageAlert 项目的影响](#12-对-tokenusagealert-项目的影响)
13. [双引擎费用计算架构](#13-双引擎费用计算架构)
14. [多租户费用汇总设计](#14-多租户费用汇总设计)
15. [分钟级异常消费告警设计](#15-分钟级异常消费告警设计)
16. [费用数据验证与对账](#16-费用数据验证与对账)
17. [生产环境实施建议](#17-生产环境实施建议)
18. [最终技术结论](#18-最终技术结论)
19. [参考资料](#19-参考资料)

---

# 1. 执行摘要

## 1.1 研究背景

随着 Microsoft Foundry 和 Azure OpenAI 在企业及 CSP 客户中的使用量不断增加，AI 模型产生的 Token 消耗和推理费用逐渐成为云成本管理的重要组成部分。

传统的 Azure AI 费用监控系统通常需要自行完成以下工作：

- 获取客户 Azure Subscription。
- 发现 Azure OpenAI 和 Microsoft Foundry 资源。
- 获取模型部署信息。
- 获取 Input Tokens 和 Output Tokens。
- 获取缓存 Token 使用情况。
- 获取 Azure 官方公开零售价格。
- 匹配模型版本与部署规格。
- 自行计算模型推理费用。
- 根据费用阈值发送告警。

这种设计存在一定的开发和维护成本，尤其是在模型频繁更新、价格调整、缓存计价复杂以及第三方模型不断增加的情况下。

Microsoft Foundry 提供的 `FoundryModelEstimatedCost` 指标，为这一问题提供了新的解决方向。

## 1.2 核心结论

**Foundry Model Estimated Cost (Preview) 是 Microsoft Foundry 在 Azure Monitor 中提供的模型推理费用预估指标。**

根据现有公开计费规则和独立实际测试结果，其工作逻辑可以概括为：

> Microsoft Foundry 根据模型推理产生的实际计量用量，结合适用模型、部署类型、输入 Token、输出 Token、缓存 Token 和适用价格，在服务端完成费用估算，并通过 Azure Monitor 平台指标输出结果。

该指标的主要价值包括：

- 减少自行维护模型价格目录的工作量。
- 减少复杂的 Token 费用计算逻辑。
- 提高部分缓存计费场景下的估算准确性。
- 支持分钟级消费监控。
- 适用于 CSP 多租户异常消费告警。
- 为第三方模型费用监控提供新的技术路径。

但该指标仍处于 Preview 阶段，不能直接视为最终账单，也不能保证覆盖所有模型和计费模式。

## 1.3 研究证据说明

本文将技术结论划分为以下四种类型：

| 标识 | 含义 |
|---|---|
| 官方规则 | Microsoft Learn 官方文档明确说明的计费机制 |
| 独立实测 | 第三方公开测试报告中观察到的结果 |
| 架构推断 | 根据公开信息和指标行为推断的内部逻辑 |
| 设计建议 | 针对 TokenUsageAlert 系统提出的架构优化方案 |

Microsoft 未完整公开该指标内部计价引擎的实现源码、价格目录来源和所有模型的计算规则。

因此，本文不将外部测试结果或架构推断视为微软官方的服务承诺。

---

# 2. 指标定义

## 2.1 基本信息

| 属性 | 内容 |
|---|---|
| 指标显示名称 | Foundry Model Estimated Cost (Preview) |
| REST Metric Name | `FoundryModelEstimatedCost` |
| 服务平台 | Microsoft Foundry |
| 监控平台 | Azure Monitor Metrics |
| 资源提供程序 | Microsoft.CognitiveServices |
| 资源类型 | Microsoft.CognitiveServices/accounts |
| 已有实测资源类型 | AIServices、OpenAI |
| 费用口径 | 模型推理费用估算 |
| 币种口径 | 公开实测符合 USD 零售价口径 |
| 推荐聚合方式 | Total / Sum |
| 最小时间粒度 | 实测支持 PT1M |
| 指标状态 | Preview |
| 是否最终账单 | 否 |

具体维度、单位、聚合方式和可用时间粒度，应以目标 Azure 资源实际返回的 Metric Definitions 为准。

## 2.2 指标的业务定位

该指标主要适用于：

- 模型推理费用监控。
- AI 成本趋势分析。
- 模型部署费用比较。
- 异常消费检测。
- 客户费用阈值告警。
- CSP 多租户费用汇总。
- AI FinOps 成本治理。

不建议直接用于：

- 客户最终财务结算。
- CSP 采购成本核算。
- 企业协议折扣核算。
- Azure Credit 抵扣核算。
- 税费计算。
- 完整 Azure 订阅账单统计。

---

# 3. 底层工作原理

## 3.1 整体数据处理架构

以下架构为基于公开计费机制和独立实际测试结果推断的逻辑模型，并非微软公开确认的内部系统架构。

```mermaid
flowchart TD
    A[客户业务应用] --> B[Microsoft Foundry Endpoint]
    B --> C[Model Inference Engine]
    C --> D[模型推理计量数据]

    D --> E[Input Tokens]
    D --> F[Output Tokens]
    D --> G[Cached Tokens]

    E --> H[识别模型计价条件]
    F --> H
    G --> H

    H --> I[Model Name]
    H --> J[Model Version]
    H --> K[Deployment SKU]
    H --> L[适用计量类型]

    I --> M[匹配模型计价规则]
    J --> M
    K --> M
    L --> M

    M --> N[费用估算引擎]
    N --> O[Estimated Cost]
    O --> P[Azure Monitor Metrics]
    P --> Q[FoundryModelEstimatedCost]
```

## 3.2 推测的数据处理步骤

### 第一步：接收模型推理请求

客户应用通过 Microsoft Foundry Endpoint 调用模型。

调用过程中产生：

- 输入 Token。
- 输出 Token。
- 缓存输入 Token。
- 模型类型信息。
- 部署规格信息。
- 其他适用的计量信息。

### 第二步：获取模型推理计量数据

Microsoft Foundry 作为模型服务提供方，能够在推理过程中获得比外部监控系统更细粒度的原始用量信息。

这些计量信息可能用于费用估算和平台遥测。

### 第三步：匹配适用计价规则

根据模型和部署方式确定对应的计价条件。

可能涉及：

- 模型名称。
- 模型版本。
- Deployment SKU。
- 部署区域。
- 服务等级。
- Token 类型。
- 缓存状态。
- 模态。
- 适用计费单位。

具体内部匹配字段尚未完全公开。

### 第四步：计算 Estimated Cost

根据实际用量及适用价格计算预估费用。

### 第五步：生成 Azure Monitor 指标

估算费用通过 Azure Monitor Metrics 对外提供，并可以按时间窗口进行查询和聚合。

## 3.3 与 Azure Cost Management 的逻辑区别

```mermaid
flowchart TD
    A[模型推理请求] --> B[模型用量计量]

    B --> C[近实时费用估算]
    B --> D[Azure 计费处理]

    C --> E[FoundryModelEstimatedCost]
    D --> F[Azure Cost Management]

    E --> G[分钟级费用监控]
    E --> H[异常消费预警]

    F --> I[实际费用核对]
    F --> J[财务分析与账单核算]
```

该图表示两种数据产品的业务逻辑区别，不代表微软内部计费管道一定采用完全独立的物理实现。

---

# 4. 费用计算公式

## 4.1 普通常规文本模型

对于常规按照 Token 收费的文本模型，可以采用以下简化计算模型。

$$
EstimatedCost = C_{input}+C_{cached}+C_{output}
$$

展开后：

$$
EstimatedCost =
\frac{(T_{input}-T_{cached})P_{input}}{1000000}
+
\frac{T_{cached}P_{cached}}{1000000}
+
\frac{T_{output}P_{output}}{1000000}
$$

## 4.2 参数说明

| 参数 | 含义 |
|---|---|
| `T_input` | 总输入 Token，包含缓存命中的输入 |
| `T_cached` | 缓存命中的输入 Token |
| `T_output` | 输出 Token |
| `P_input` | 普通输入每百万 Token 单价 |
| `P_cached` | 缓存输入每百万 Token 单价 |
| `P_output` | 输出每百万 Token 单价 |

上述公式适用于普通文本模型的典型 Token 计价场景。

对于包含缓存写入、长上下文分层价格、多模态输入或其他复杂计费规则的模型，需要增加对应的计量项。

## 4.3 通用费用计算模型

对于更复杂的模型，可以使用以下通用计量公式：

$$
EstimatedCost = \sum_{i=1}^{n}\frac{Usage_i \times Price_i}{Unit_i}
$$

其中：

- `Usage_i`：第 i 个计量项的实际使用量。
- `Price_i`：第 i 个计量项的适用单价。
- `Unit_i`：第 i 个计量项的价格单位。
- `n`：适用的计量项数量。

可能涉及的计量项包括：

- 普通输入 Token。
- 缓存读取 Token。
- 缓存写入 Token。
- 输出 Token。
- 音频输入 Token。
- 音频输出 Token。
- 图像输入 Token。
- 图像输出 Token。
- 图片数量。
- 视频生成时长。
- 其他模型专用计量单位。

此处为通用计费模型，并不表示 FoundryModelEstimatedCost 已支持上述全部计量项。

## 4.4 费用计算示例

假设某个模型采用以下价格。

> 以下价格仅用于数学演示，不代表任何模型当前实际售价。

| Token 类型 | 每百万 Token 价格 |
|---|---:|
| Input Tokens | \$2.00 |
| Cached Input Tokens | \$0.50 |
| Output Tokens | \$8.00 |

客户在某一个小时内产生了以下使用量：

| 指标 | 数量 |
|---|---:|
| Input Tokens | 100,000,000 |
| Cached Input Tokens | 80,000,000 |
| Non-Cached Input Tokens | 20,000,000 |
| Output Tokens | 5,000,000 |
| 缓存命中率 | 80% |

### 方案 A：不考虑缓存

```text
Input Cost
= 100 × \$2
= \$200

Output Cost
= 5 × \$8
= \$40

Total Cost
= \$240
```

### 方案 B：考虑缓存

```text
Non-Cached Input Cost
= 20 × \$2
= \$40

Cached Input Cost
= 80 × \$0.50
= \$40

Output Cost
= 5 × \$8
= \$40

Total Estimated Cost
= \$120
```

### 结果对比

| 计算方式 | 估算费用 |
|---|---:|
| 不考虑缓存 | \$240 |
| 考虑缓存 | \$120 |
| 费用差异 | \$120 |
| 传统算法高估比例 | 100% |

如果监控系统未考虑缓存价格，就可能严重高估客户的实际推理费用。

---

# 5. Prompt Cache 缓存计价机制

## 5.1 Prompt Cache 的影响

传统 Azure Monitor 费用计算方式通常会使用以下指标：

```text
ProcessedPromptTokens
GeneratedTokens
TokenTransaction
```

之后由自建应用匹配模型价格并计算费用。

但模型返回的输入 Token 中，可能包含已经命中缓存的 Token。

例如：

```json
{
  "usage": {
    "prompt_tokens": 100000,
    "completion_tokens": 2000,
    "total_tokens": 102000,
    "prompt_tokens_details": {
      "cached_tokens": 80000
    }
  }
}
```

这里：

```text
总输入 Token     = 100,000
缓存输入 Token   = 80,000
普通输入 Token   = 20,000
输出 Token       = 2,000
```

如果直接使用：

```text
100,000 × Input Price
```

则可能高估真实零售价口径的费用。

## 5.2 微软原生指标的优势

Microsoft Foundry 作为推理服务提供方，有条件获得更细粒度的原始 Token 计量信息。

相比较仅使用聚合指标进行估算的第三方监控系统，原生费用估算指标可能具备以下优势：

- 更准确地区分普通输入和缓存输入。
- 更准确地应用模型缓存折扣。
- 降低聚合缓存命中率推算带来的误差。
- 减少外部价格规则维护。
- 更及时地反映部分计价规则的变化。

## 5.3 独立实际测试结果

一份于 2026-11-23 整理的公开测试报告，在以下 Azure 区域进行了实际验证：

- East US 2
- Sweden Central
- Southeast Asia
- South India

覆盖：

- Microsoft Foundry AIServices 资源。
- 独立 Azure OpenAI 资源。

其中 GPT-4.1-mini 的一个测试场景显示：

| 测试项目 | 实测结果 |
|---|---:|
| Prompt Cache 命中比例 | 55.1% |
| 忽略缓存的自建费用计算 | 高估68.73% |
| FoundryModelEstimatedCost | 与考虑缓存后的公开零售价计算吻合 |

参考资料：[R4]、[R5]。

> 以上属于独立实际测试结果，不代表微软承诺所有模型、区域或部署方式均达到相同精度。

---

# 6. 价格来源与 CSP 采购价格

## 6.1 公开零售价口径

目前公开的独立测试结果表明，FoundryModelEstimatedCost 的计算结果符合 Azure Retail Price，即公开零售价格口径。

但尚无充分公开证据证明其内部一定直接调用：

```text
Azure Retail Prices API
```

微软可能使用内部维护的模型价格目录。

因此必须区分以下两个概念：

```text
采用公开零售价口径
```

与：

```text
直接调用 Azure Retail Prices API
```

两者并不等价。

## 6.2 不应假设包含的价格因素

不应默认 FoundryModelEstimatedCost 包含以下费用调整：

- CSP 实际采购折扣。
- Partner Center 最终结算价格。
- Enterprise Agreement 协议折扣。
- Microsoft Customer Agreement 合同优惠。
- Azure Credit。
- 客户合同特殊售价。
- 合作伙伴返利。
- 税费。
- 汇率调整。
- 其他商务优惠。

## 6.3 CSP 费用口径示例

假设：

| 费用类型 | 金额 |
|---|---:|
| Azure 官方公开零售费用 | \$10,000 |
| 假设 CSP 采购折扣 | 10% |
| 假设 CSP 实际采购成本 | \$9,000 |
| 假设客户合同销售金额 | \$9,500 |

那么对应费用指标可能表现为：

```text
FoundryModelEstimatedCost ≈ \$10,000
```

而不是：

```text
Partner 实际采购成本 = \$9,000
```

也不是：

```text
客户合同销售金额 = \$9,500
```

以上折扣仅用于演示不同费用口径。

## 6.4 业务使用建议

| 业务场景 | 推荐费用来源 |
|---|---|
| 分钟级异常消费告警 | FoundryModelEstimatedCost |
| Token 成本分析 | 原生指标 + Token 明细 |
| 客户公开零售价趋势 | FoundryModelEstimatedCost |
| CSP 采购成本 | CSP Billing 数据 |
| 客户合同结算 | 合同价格引擎 + 实际计费数据 |
| 财务对账 | Cost Management / 最终账单 |

---

# 7. Deployment Type 与计费模式

## 7.1 部署类型的价格差异

不同 Deployment Type 可能对应不同的计费规格。

例如：

```text
Standard
GlobalStandard
DataZoneStandard
GlobalBatch
DataZoneBatch
ProvisionedManaged
```

因此不能仅根据模型名称确定唯一价格。

更合理的价格匹配逻辑如下：

```mermaid
flowchart TD
    A[模型名称] --> F[计价条件匹配]
    B[模型版本] --> F
    C[部署类型] --> F
    D[部署区域] --> F
    E[计量类型] --> F
    F --> G[适用价格]
    G --> H[Estimated Cost]
```

公开测试在特定模型和部署场景中验证了 DataZone 相对于 Global 部署约 1.10 倍的价格关系。

此倍率仅适用于对应测试样本，不能推广至所有模型。

## 7.2 不同计费模式的覆盖情况

| 计费模式 | 当前判断 |
|---|---|
| Global Standard | 已有实测支持 |
| Data Zone Standard | 已有实测支持 |
| Standard Regional | 建议逐模型验证 |
| Cached Input | 已有实测支持 |
| Reasoning Token | 部分模型已有实测支持 |
| Batch | 需要单独验证 |
| Priority | 需要单独验证 |
| Flex | 需要单独验证 |
| PTU | 不应默认包含容量费用 |
| Fine-tuning Training | 不应默认包含 |
| Fine-tuning Hosting | 不应默认包含 |
| Embedding | 已有测试发现覆盖问题 |
| Image Generation | 已有测试发现覆盖问题 |
| Audio | 需要单独验证 |
| Video Generation | 需要单独验证 |

## 7.3 PTU 计费特殊性

Provisioned Throughput Unit（PTU）与普通按 Token 计费的部署不同。

其费用主要与以下因素有关：

- 预配容量。
- 运行时间。
- 适用的预留或合同价格。

简化计费公式为：

$$
PTUCost = PTUQuantity \times HourlyPrice \times Duration
$$

即使客户没有产生 Token 请求，也可能持续产生容量费用。

因此不能仅依赖 Token 费用指标进行 PTU 成本监控。

应针对 PTU 单独设计容量费用采集和计价模块。

---

# 8. 模型覆盖范围

## 8.1 已有公开实测的模型

公开测试资料中包含以下模型的部分测试场景：

| 模型 | 测试情况 |
|---|---|
| GPT-4.1 | 已有实测 |
| GPT-4.1-mini | 已有实测 |
| GPT-5.4 | 已有实测 |
| GPT-5.4-mini | 已有实测 |
| Kimi-K2.6 | 已有实测 |

测试结果表明，部分第三方模型也能够生成 Estimated Cost 指标。

## 8.2 需要进一步验证的模型

以下模型系列不能仅凭指标名称就认定已经全面支持：

- Claude
- DeepSeek
- Grok
- Llama
- Mistral
- Cohere
- 其他 Marketplace 模型

需要根据以下条件逐一验证：

- 模型名称。
- 模型版本。
- 部署区域。
- Deployment SKU。
- 模型提供商。
- 推理接口。
- 输入输出模态。
- 实际计量方式。

## 8.3 第三方模型费用归属

微软官方计费文档指出，合作伙伴和社区模型的账单费用归属可能与微软直接销售的模型有所不同。

部分模型费用可能出现在资源组范围，而不是 Foundry 资源本身。

因此，在进行实际账单核对时，应避免仅查询单个 Foundry Resource 的费用。

建议同时核验：

```text
Subscription
    └── Resource Group
          ├── Foundry Resource
          ├── Marketplace Charges
          └── Other Related Services
```

参考资料：[R1]、[R2]。

---

# 9. 数据延迟与指标时效性

## 9.1 分钟级指标

公开独立测试表明，FoundryModelEstimatedCost 支持分钟级时间粒度，并且部分测试观察到了低于两分钟的数据延迟。

该结果不代表微软提供两分钟以内的数据到达 SLA。

实际延迟可能受到以下因素影响：

- Azure 区域。
- 模型服务。
- 数据摄取状态。
- 指标聚合窗口。
- 服务负载。
- Preview 功能变化。

## 9.2 不同费用来源对比

| 对比项 | Foundry Estimated Cost | Foundry 项目成本页面 | Azure Cost Management |
|---|---|---|---|
| 数据来源 | 模型费用估算指标 | 项目成本数据 | Azure 计费数据 |
| 时间粒度 | 可达到分钟级 | 成本分析粒度 | 账单分析粒度 |
| 数据延迟 | 实测分钟级 | 标准部署约8～24小时 | 取决于计费数据摄取 |
| 异常消费预警 | 适合 | 一般 | 不适合分钟级预警 |
| 财务对账 | 不适合 | 辅助分析 | 适合 |
| 最终发票 | 否 | 否 | 需结合最终计费记录 |

## 9.3 时间窗口示例

```text
10:00 - 10:01    客户产生模型推理消费

10:01 - 10:03    平台指标可能陆续到达

10:05            监控系统采集最近完整时间窗口

10:06            计算消费速率及费用阈值

10:07            根据告警规则发送通知
```

上述时间仅为系统设计示例，不构成服务时效承诺。

## 9.4 时间窗口处理建议

建议监控系统：

1. 统一使用 UTC 存储原始时间。
2. 根据客户配置转换展示时区。
3. 优先查询已结束的完整时间窗口。
4. 设置适当的指标延迟缓冲时间。
5. 定期重新读取最近时间窗口。
6. 对迟到数据进行幂等回补。
7. 避免重复累计相同窗口的费用。

---

# 10. Azure Monitor 指标采集

## 10.1 Azure Portal 查看方法

进入目标 Microsoft Foundry 或 Azure OpenAI 资源。

```text
Azure Portal
    └── Microsoft Foundry Resource
          └── Monitoring
                └── Metrics
                      └── Foundry Model Estimated Cost (Preview)
```

建议配置：

| 配置项 | 建议值 |
|---|---|
| Metric | Foundry Model Estimated Cost (Preview) |
| REST Metric Name | FoundryModelEstimatedCost |
| Aggregation | Sum / Total |
| Time Granularity | 1 minute / 5 minutes |
| Time Range | Last 24 hours |
| Split by | 按资源实际支持的维度拆分 |

## 10.2 为什么使用 Sum 而不是 Average

费用属于累积型消费数据。

例如：

| 时间 | Estimated Cost |
|---|---:|
| 10:00 | \$10 |
| 10:01 | \$15 |
| 10:02 | \$20 |
| 10:03 | \$25 |
| 10:04 | \$30 |

正确的消费总额：

```text
Sum = 10 + 15 + 20 + 25 + 30
    = \$100
```

平均值为：

```text
Average = \$20
```

因此，计算某个时间窗口内的估算总消费时，应使用该指标支持的 Total / Sum 聚合方式。

## 10.3 使用 Azure CLI 查询指标定义

前提条件：

- 已安装 Azure CLI。
- 已完成 Azure 身份认证。
- 当前运行身份具有目标资源的指标读取权限。
- 已获得合法授权的目标资源 Resource ID。

配置资源 ID：

```bash
RESOURCE_ID="/subscriptions/<subscription-id>/resourceGroups/<resource-group>/providers/Microsoft.CognitiveServices/accounts/<account-name>"
```

查询指标定义：

```bash
az monitor metrics list-definitions \
  --resource "$RESOURCE_ID" \
  --query "[?name.value=='FoundryModelEstimatedCost']" \
  --output json
```

重点检查：

- 指标是否存在。
- 指标名称。
- 指标单位。
- 支持的维度。
- 支持的聚合方式。
- 支持的时间粒度。
- 指标可用性。

## 10.4 查询分钟级费用

```bash
az monitor metrics list \
  --resource "$RESOURCE_ID" \
  --metric "FoundryModelEstimatedCost" \
  --interval PT1M \
  --aggregation Total \
  --output json
```

## 10.5 查询5分钟费用

```bash
az monitor metrics list \
  --resource "$RESOURCE_ID" \
  --metric "FoundryModelEstimatedCost" \
  --interval PT5M \
  --aggregation Total \
  --output json
```

## 10.6 查询小时级费用

```bash
az monitor metrics list \
  --resource "$RESOURCE_ID" \
  --metric "FoundryModelEstimatedCost" \
  --interval PT1H \
  --aggregation Total \
  --output json
```

## 10.7 返回数据示例

以下仅为示意结构，并非实际客户数据。

```json
{
  "name": {
    "value": "FoundryModelEstimatedCost"
  },
  "timeseries": [
    {
      "data": [
        {
          "timeStamp": "2026-12-23T10:00:00Z",
          "total": 12.385
        },
        {
          "timeStamp": "2026-12-23T10:01:00Z",
          "total": 15.263
        }
      ]
    }
  ]
}
```

对应费用：

```text
12.385 + 15.263 = \$27.648
```

## 10.8 时间粒度说明

| ISO 8601 时间格式 | 含义 |
|---|---|
| PT1M | 1分钟 |
| PT5M | 5分钟 |
| PT15M | 15分钟 |
| PT30M | 30分钟 |
| PT1H | 1小时 |
| PT6H | 6小时 |
| PT12H | 12小时 |
| P1D | 1天 |

以上为时间格式说明，实际可用粒度应以目标资源的指标定义为准。

## 10.9 指标维度处理建议

应用程序不应在未完成验证前，将所有维度名称硬编码为固定值。

建议：

1. 获取 Metric Definitions。
2. 读取资源支持的维度列表。
3. 判断是否支持模型部署维度。
4. 判断是否支持项目维度。
5. 按实际支持的维度构建查询。
6. 对指标定义进行缓存。
7. 定期重新检查指标定义变化。

---

# 11. 数据准确性与已知限制

## 11.1 Preview 功能限制

FoundryModelEstimatedCost 仍属于预览指标。

应用开发时应考虑：

- 指标定义可能变化。
- 支持的模型范围可能变化。
- 支持的维度可能变化。
- 数据延迟可能波动。
- 不同区域的功能可用性可能不同。
- 部分模型可能尚未完整支持。

不能将 Preview 指标作为唯一不可替代的财务数据来源。

## 11.2 部分模型存在零费用情况

已有独立测试发现，部分 Embedding 或图像模型可能存在以下情况：

```text
Token Usage > 0
Estimated Cost = 0
```

此时不能直接判断客户没有产生费用。

可能原因包括：

- 模型尚未被指标覆盖。
- 当前计量类型尚未支持。
- 指标数据尚未到达。
- 模型采用其他计价机制。
- 数据采集异常。

## 11.3 数据完整性判断

建议采用以下业务判断逻辑：

| Token 数据 | Estimated Cost | 建议判断 |
|---|---|---|
| 0 | 0 | 确认采集完整后可判定无消费 |
| 100万 | \$5 | 正常 |
| 100万 | 0 | 需要核验计价覆盖 |
| 100万 | Null | 费用指标缺失 |
| Null | Null | 采集状态未知 |
| 查询失败 | 查询失败 | 系统或权限异常 |
| 100万 | \$5000 | 需要核实异常消费或计价口径 |

核心原则：

> 没有费用数据，不等于没有产生费用。

## 11.4 原生 Metrics API 与 Diagnostic Settings

第三方实际测试报告指出，在其特定测试环境中，通过 Diagnostic Settings 导出至 AzureMetrics 表的费用指标记录存在明显缺失。

直接查询原生 Metrics API 获得的数据更加完整。

此现象不一定存在于所有 Azure 环境中。

对于费用风控系统，建议：

| 数据来源 | 建议用途 |
|---|---|
| Azure Monitor Metrics API | 主要费用采集来源 |
| Azure Monitor Dashboard | 运维可视化 |
| Log Analytics | 辅助分析、日志关联 |
| Diagnostic Settings | 经完整性验证后使用 |
| Cost Management | 实际费用核对 |

## 11.5 多维度重复汇总风险

如果同时查询资源总费用和 Deployment 明细费用，需要避免重复累计。

例如：

```text
Resource Total               = \$100

Deployment A                 = \$40
Deployment B                 = \$60
```

正确计算：

```text
Resource Total = \$100
```

错误计算：

```text
Resource Total + A + B
= \$100 + \$40 + \$60
= \$200
```

应明确每一个汇总层级的数据来源和聚合规则。

---

# 12. 对 TokenUsageAlert 项目的影响

## 12.1 原有技术架构

公开参考项目采用自行获取 Token 用量并匹配模型价格的方式进行费用估算。

```mermaid
flowchart TD
    A[客户 Azure Subscription] --> B[发现 AI 资源]
    B --> C[发现模型 Deployment]
    C --> D[获取模型及版本]
    D --> E[获取 Token 使用量]

    F[Azure Retail Prices API] --> G[获取模型价格]
    G --> H[价格映射引擎]

    E --> I[缓存及 Token 分类]
    H --> J[自行计算费用]
    I --> J

    J --> K[客户费用汇总]
    K --> L[阈值判断]
    L --> M[邮件告警]
```

原有方案需要长期维护：

- 模型名称映射。
- 模型版本映射。
- Retail Price 数据。
- Deployment SKU 价格。
- 缓存价格规则。
- 第三方模型价格。
- 新增模型计费逻辑。

## 12.2 引入原生费用指标后的架构

```mermaid
flowchart TD
    A[客户 Azure Subscription] --> B[发现 AI 资源]
    B --> C[Azure Monitor Metrics API]
    C --> D[FoundryModelEstimatedCost]
    D --> E[费用完整性检查]
    E --> F[客户费用汇总]
    F --> G[阈值判断]
    G --> H[邮件告警]
```

## 12.3 技术方案对比

| 功能 | 原有自行计算方案 | FoundryModelEstimatedCost |
|---|---|---|
| 获取 Input Token | 必须 | 费用计算不一定需要 |
| 获取 Output Token | 必须 | 费用计算不一定需要 |
| 获取 Cached Token | 自行处理 | 部分模型已验证自动考虑 |
| 获取模型零售价 | 必须 | 由平台进行估算 |
| 维护价格映射 | 必须 | 大幅减少 |
| 模型版本适配 | 自行维护 | 取决于微软覆盖 |
| Deployment SKU 适配 | 自行维护 | 部分已验证支持 |
| 第三方模型适配 | 较复杂 | 部分已经支持 |
| 费用计算复杂度 | 高 | 低 |
| 自主可解释性 | 高 | 相对较低 |
| 长期维护成本 | 较高 | 较低 |
| 未支持模型处理 | 可自行扩展 | 需要备用机制 |
| 精确财务结算 | 不适合 | 不适合 |

## 12.4 是否可以删除原有价格引擎

暂时不建议删除。

原因包括：

1. 原生费用指标仍然处于 Preview。
2. 不同模型的覆盖情况存在差异。
3. 部分非文本模型可能无法正确返回费用。
4. 需要独立的费用验证机制。
5. 需要为未来指标变化保留备用路径。
6. CSP 客户的实际结算价格仍需要额外处理。

建议将原有价格引擎从主要计算引擎调整为：

```text
Fallback Pricing Engine
```

即备用费用计算引擎。

---

# 13. 双引擎费用计算架构

## 13.1 推荐设计

采用以下两个费用引擎：

- Primary Engine：Microsoft Foundry 原生费用指标。
- Secondary Engine：Token Usage + Retail Price 自行计算。

## 13.2 总体架构

```mermaid
flowchart TD
    A[CSP Partner] --> B[已授权的跨租户访问]
    B --> C[Customer Subscription]
    C --> D[Microsoft Foundry]

    D --> E[主费用采集引擎]
    D --> F[备用费用计算引擎]

    E --> G[FoundryModelEstimatedCost]

    F --> H[Input Tokens]
    F --> I[Output Tokens]
    F --> J[Cached Tokens]

    K[Retail Prices] --> L[备用价格计算]
    H --> L
    I --> L
    J --> L

    G --> M[数据完整性检查]
    L --> M

    M --> N[费用差异分析]
    N --> O[费用来源选择]
    O --> P[客户 Tenant 汇总]
    P --> Q[告警引擎]

    Q --> R[邮件通知]
    Q --> S[Web Dashboard]
    Q --> T[其他通知渠道]
```

## 13.3 费用来源选择原则

建议以单个模型 Deployment 和时间窗口作为费用来源选择的基本单位。

```text
IF 原生费用指标存在
   AND 当前模型已确认支持
   AND 数据完整
THEN
   使用 FoundryModelEstimatedCost

ELSE IF Token 数据完整
   AND 模型适用价格已知
THEN
   使用 Token 自行计算费用

ELSE
   标记为费用未知
   触发数据完整性告警
```

## 13.4 费用来源决策流程

```mermaid
flowchart TD
    A[开始处理 Deployment] --> B{原生费用指标可用?}

    B -- 是 --> C{模型覆盖已验证?}
    B -- 否 --> F{Token 数据完整?}

    C -- 是 --> D{原生数据完整?}
    C -- 否 --> F

    D -- 是 --> E[使用原生 Estimated Cost]
    D -- 否 --> F

    F -- 是 --> G{适用价格已知?}
    F -- 否 --> J[费用未知]

    G -- 是 --> H[使用 Token 自行计算]
    G -- 否 --> J

    E --> I[保存选定费用]
    H --> I

    J --> K[数据完整性告警]
    K --> L[标记为 Partial 或 Unknown]

    I --> M[完成]
    L --> M
```

## 13.5 推荐费用来源枚举

| Cost Source | 说明 |
|---|---|
| `FOUNDRY_ESTIMATED` | 微软原生费用指标 |
| `TOKEN_CALCULATED` | Token 自行计算费用 |
| `MANUAL_PRICING` | 手动配置价格 |
| `BILLING_ACTUAL` | 已摄取的实际计费数据 |
| `UNKNOWN` | 暂时无法计算费用 |

## 13.6 推荐费用状态枚举

| Cost Status | 说明 |
|---|---|
| `COMPLETE` | 数据完整 |
| `PROVISIONAL` | 初步估算，等待回补 |
| `PARTIAL` | 部分数据缺失 |
| `MISSING` | 费用指标缺失 |
| `UNSUPPORTED` | 模型暂未支持 |
| `UNAUTHORIZED` | 授权异常 |
| `UNKNOWN` | 未知状态 |
| `FAILED` | 采集任务失败 |

## 13.7 推荐数据结构

以下为建议的数据模型，不是现有目标仓库已经确认的数据结构。

```json
{
  "schemaVersion": "2.0",
  "tenantId": "example-tenant-id",
  "subscriptionId": "example-subscription-id",
  "resourceGroup": "rg-ai-production",
  "resourceName": "foundry-production",
  "deploymentName": "gpt-production",
  "modelName": "gpt-4.1",
  "modelVersion": "example-version",
  "deploymentSku": "GlobalStandard",
  "windowStart": "2026-12-23T10:00:00Z",
  "windowEnd": "2026-12-23T10:05:00Z",
  "currency": "USD",
  "usage": {
    "inputTokens": 10000000,
    "cachedInputTokens": 5000000,
    "outputTokens": 1500000
  },
  "cost": {
    "nativeEstimatedCost": 125.35,
    "calculatedCost": 128.50,
    "selectedCost": 125.35,
    "actualBilledCost": null,
    "costSource": "FOUNDRY_ESTIMATED"
  },
  "quality": {
    "status": "COMPLETE",
    "dataComplete": true,
    "pricingVerified": true,
    "coverageVerified": true,
    "lastCollectedAt": "2026-12-23T10:08:00Z"
  }
}
```

## 13.8 防止重复计费

双引擎架构中，两个引擎产生的费用只能选择一个作为最终汇总值。

例如：

```text
Native Estimated Cost  = \$125.35

Calculated Cost        = \$128.50
```

正确结果：

```text
Selected Cost          = \$125.35
```

错误结果：

```text
Selected Cost          = \$253.85
```

推荐使用以下字段组合作为数据唯一键：

```text
Tenant ID
+
Subscription ID
+
Resource ID
+
Deployment ID
+
Time Window
+
计量范围
```

对于同一唯一键的数据回补，应更新已有记录，而不是重复插入累计。

---

# 14. 多租户费用汇总设计

## 14.1 多租户资源层级

```mermaid
flowchart TD
    A[CSP Partner] --> B[Customer Tenant A]
    A --> C[Customer Tenant B]

    B --> D[Subscription A1]
    B --> E[Subscription A2]

    C --> F[Subscription B1]

    D --> G[Foundry Resource A]
    D --> H[OpenAI Resource A]

    E --> I[Foundry Resource B]

    F --> J[Foundry Resource C]

    G --> K[Deployment 01]
    G --> L[Deployment 02]

    H --> M[Deployment 03]
    I --> N[Deployment 04]
    J --> O[Deployment 05]
```

## 14.2 单个资源费用

$$
ResourceCost = \sum_{d=1}^{n} DeploymentCost_d
$$

## 14.3 单个订阅费用

$$
SubscriptionCost = \sum_{r=1}^{n} ResourceCost_r
$$

## 14.4 单个客户租户费用

$$
TenantCost = \sum_{s=1}^{n} SubscriptionCost_s
$$

## 14.5 合作伙伴总费用

$$
PartnerCost = \sum_{t=1}^{n} TenantCost_t
$$

上述公式仅适用于互不重叠且完成去重的数据集合。

## 14.6 汇总示例

| Tenant | Subscription | Resource | Deployment | 费用 |
|---|---|---|---|---:|
| Customer A | Sub-01 | Foundry-01 | Deployment-01 | \$100 |
| Customer A | Sub-01 | Foundry-01 | Deployment-02 | \$200 |
| Customer A | Sub-02 | Foundry-02 | Deployment-03 | \$300 |
| Customer B | Sub-03 | Foundry-03 | Deployment-04 | \$500 |
| Customer B | Sub-03 | Foundry-03 | Deployment-05 | \$800 |

汇总结果：

```text
Customer A Total = \$600
Customer B Total = \$1,300

Partner Total    = \$1,900
```

## 14.7 部分费用缺失处理

假设 Customer A 存在三个 Deployment：

| Deployment | 费用 | 状态 |
|---|---:|---|
| Deployment-01 | \$100 | COMPLETE |
| Deployment-02 | \$200 | COMPLETE |
| Deployment-03 | Unknown | MISSING |

系统应显示：

```text
已知估算费用：\$300
数据状态：PARTIAL
缺失 Deployment：1
```

不应该显示：

```text
客户总费用：\$300
状态：正常
```

## 14.8 GDAP / AOBO 授权注意事项

在 CSP 多租户场景中，需要区分以下三个概念：

- GDAP：客户目录及相关工作负载的精细化委派管理。
- AOBO：代表客户执行管理操作的合作伙伴管理机制。
- Azure RBAC：Azure 资源层面的访问权限控制。

拥有 GDAP 管理关系，并不自动意味着后台应用获得读取所有客户 Azure Monitor Metrics 的权限。

生产环境应保证：

- 客户已明确授权。
- 应用身份具备目标资源所需的读取权限。
- 使用最小权限原则。
- 不依赖不必要的 Owner 权限。
- 授权撤销后停止访问。
- 记录授权状态和访问审计信息。

---

# 15. 分钟级异常消费告警设计

## 15.1 原有小时级告警机制

```text
每小时采集
    +
等待指标到达
    +
Token 自行计算费用
    +
费用阈值判断
    +
发送告警
```

这种方案适合常规费用统计，但对突发的大额消费可能反应不够及时。

## 15.2 推荐5分钟费用监控机制

```mermaid
flowchart TD
    A[每5分钟触发任务] --> B[读取最近完整时间窗口]
    B --> C[查询 FoundryModelEstimatedCost]
    C --> D[检查数据完整性]
    D --> E[必要时执行备用费用计算]
    E --> F[汇总客户费用]
    F --> G[计算当前消费速率]
    G --> H{是否超过告警阈值?}

    H -- 否 --> I[记录正常状态]
    H -- 是 --> J[生成告警事件]

    J --> K[判断是否重复告警]
    K --> L[发送邮件或其他通知]
```

## 15.3 推荐多级告警阈值

以下阈值仅为设计示例，应按客户业务规模配置。

| 告警级别 | 时间窗口 | 费用阈值 | 用途 |
|---|---|---:|---|
| P0 紧急 | 5分钟 | \$500 | 突发巨额消费 |
| P1 严重 | 15分钟 | \$1,000 | 持续异常消费 |
| P2 高危 | 1小时 | \$2,000 | 小时消费超限 |
| P3 警告 | 24小时 | \$10,000 | 日消费超限 |
| P4 预算 | 当月累计 | \$100,000 | 月度预算控制 |

## 15.4 消费速率预测

假设客户最近5分钟产生了：

```text
Estimated Cost = \$300
```

则当前消费速率对应的小时费用为：

$$
ProjectedHourlyCost = WindowCost \times \frac{60}{WindowMinutes}
$$

代入：

$$
300 \times \frac{60}{5} = 3600
$$

结果：

```text
预计小时消费：\$3,600
```

即使当前实际费用尚未达到小时告警阈值，也可以通过消费速率预测提前发出告警。

注意：

> 消费速率预测是风险外推结果，不是已经产生的实际费用。

## 15.5 环比异常检测

可以比较当前5分钟窗口与历史正常水平。

$$
GrowthRatio = \frac{CurrentWindowCost}{BaselineWindowCost}
$$

例如：

```text
过去正常5分钟平均费用：\$20
当前5分钟费用：\$300
```

则：

```text
增长倍率 = 300 / 20 = 15倍
```

可以根据以下条件生成异常告警：

```text
当前费用超过最低告警金额
AND
当前消费速率超过历史基线指定倍数
```

应对历史基线为零、历史样本不足和数据缺失的情况进行单独处理。

## 15.6 推荐告警规则

| 告警规则 | 说明 |
|---|---|
| Fixed Threshold | 固定费用阈值 |
| Rate Threshold | 消费速率阈值 |
| Growth Ratio | 消费增长倍率 |
| Daily Budget | 每日预算 |
| Monthly Budget | 每月预算 |
| Missing Metrics | 费用指标缺失 |
| Pricing Mismatch | 费用差异异常 |
| Authorization Failure | 客户授权异常 |
| Collector Failure | 后台采集任务失败 |
| Notification Failure | 告警投递失败 |

## 15.7 告警邮件示例

```text
Subject:
[CRITICAL] Microsoft Foundry Abnormal Cost Alert

Customer: Customer A
Subscription: Production Subscription
Resource: foundry-production
Deployment: gpt-production

Time Window: 10:00 - 10:05 UTC

Estimated Cost: \$300.00
Configured Threshold: \$200.00
Exceeded By: \$100.00

Projected Hourly Cost: \$3,600.00

Cost Source: FOUNDRY_ESTIMATED
Data Status: COMPLETE

Please review the customer's AI consumption.
```

## 15.8 告警去重与持续提醒

建议告警引擎支持以下机制：

- 首次超限立即发送。
- 持续超限按冷却周期提醒。
- 告警等级升级时立即发送。
- 费用恢复后更新状态。
- 根据配置发送恢复通知。
- 同一告警事件幂等创建。
- 邮件投递失败重试。
- 记录所有告警处理历史。

---

# 16. 费用数据验证与对账

## 16.1 双引擎费用差异计算

原生 Estimated Cost 与备用计算费用之间，可以计算相对差异：

$$
Variance =
\frac{|NativeCost-CalculatedCost|}{NativeCost}
\times 100\%
$$

其中 NativeCost 必须大于零。

当 NativeCost 为零时，应使用绝对差异及指标完整性判断，不能直接进行除法计算。

例如：

```text
Native Estimated Cost = \$125.35
Calculated Cost       = \$128.50
```

计算：

```text
Absolute Difference = \$3.15

Variance ≈ 2.51%
```

## 16.2 建议费用差异等级

以下仅为初始验证阈值示例。

| 差异范围 | 建议状态 |
|---|---|
| 0% - 1% | 正常 |
| >1% - 5% | 可接受，持续观察 |
| >5% - 10% | 需要检查 |
| >10% - 20% | 明显差异 |
| >20% | 严重差异，触发核验 |

这些阈值不是 Microsoft 官方标准，应根据模型、计价类型和实际业务情况进行调整。

## 16.3 费用差异可能原因

- Cached Token 计算差异。
- 模型版本不匹配。
- Deployment SKU 映射错误。
- 模型价格发生调整。
- 不同地区价格差异。
- Batch 或 Priority 服务计价。
- 音频或图像计量。
- 长上下文分层价格。
- 第三方模型价格。
- 指标延迟。
- 时间窗口未对齐。
- 汇率或合同折扣。
- 重复聚合。
- 部分计量数据缺失。

## 16.4 三层费用对账体系

```mermaid
flowchart LR
    A[Foundry Estimated Cost] --> D[费用核验]
    B[Token Calculated Cost] --> D
    C[Azure Billing Actual Cost] --> D

    D --> E[口径标准化]
    E --> F[差异分析]
    F --> G[异常记录]
    F --> H[费用报告]
```

对账时必须确保：

1. 相同的订阅范围。
2. 相同的资源范围。
3. 相同的统计时间窗口。
4. 相同的时区。
5. 相同的币种。
6. 相同的模型计量范围。
7. 明确是否包含合同折扣。
8. 明确是否包含其他 Azure 服务费用。

---

# 17. 生产环境实施建议

## 17.1 第一阶段：指标可用性验证

目标：确认目标客户环境是否支持该指标。

建议验证：

- AIServices 资源。
- 独立 OpenAI 资源。
- 不同 Azure 区域。
- 不同模型。
- 不同模型版本。
- 不同 Deployment SKU。
- 不同客户订阅。

验证记录建议包含：

| 字段 | 说明 |
|---|---|
| Resource Kind | 资源类型 |
| Region | 部署区域 |
| Model | 模型名称 |
| Version | 模型版本 |
| SKU | 部署规格 |
| Metric Supported | 是否提供指标 |
| Cost Returned | 是否返回费用 |
| Cache Verified | 是否验证缓存折扣 |
| Accuracy | 实测差异 |
| Last Verified | 最后验证日期 |

## 17.2 第二阶段：双引擎并行运行

建议在初期保留现有 Token 费用引擎，将新指标作为并行数据来源。

```text
Existing Token Cost Engine
           +
Foundry Estimated Cost
           ↓
    Parallel Comparison
           ↓
    Accuracy Validation
```

主要目标：

- 验证不同模型的费用准确性。
- 识别未支持的模型。
- 确认指标延迟。
- 验证多租户费用汇总。
- 分析缓存计价差异。
- 验证跨租户访问权限。

建议至少覆盖一个有代表性的完整业务周期。

## 17.3 第三阶段：切换主费用来源

对于已经完成验证的模型：

```text
Primary Cost Source
= FOUNDRY_ESTIMATED
```

对于未覆盖或尚未验证的模型：

```text
Primary Cost Source
= TOKEN_CALCULATED
```

对于两种费用来源均不可用的模型：

```text
Cost Status
= UNKNOWN
```

## 17.4 第四阶段：分钟级费用告警

将原有单一小时级监控逐步扩展为多时间窗口监控。

| 任务 | 建议周期 |
|---|---|
| 客户授权状态检查 | 每小时 |
| Azure AI 资源发现 | 每30～120分钟 |
| 原生费用指标采集 | 每5分钟 |
| Token 使用量采集 | 每5～15分钟 |
| 费用差异核验 | 每小时 |
| 价格目录同步 | 每天 |
| 日消费汇总 | 每天 |
| 实际账单对账 | 每天或按账单到达情况 |
| 模型覆盖情况验证 | 周期性及新模型接入时 |

具体任务频率应结合 Azure API 限流、资源数量和运行成本进行调整。

## 17.5 第五阶段：生产运行保障

建议增加：

- API 请求限流。
- 指数退避重试。
- 幂等写入。
- 数据回补。
- 客户授权状态监控。
- 指标覆盖率监控。
- 异常费用差异监控。
- 采集任务健康检查。
- 告警邮件投递监控。
- 独立系统故障通知渠道。
- 审计日志。
- 敏感配置保护。

## 17.6 推荐实施优先级

| 优先级 | 功能 | 业务价值 |
|---|---|---|
| P0 | 原生费用指标采集 | 降低自行计价复杂度 |
| P0 | 指标完整性检查 | 防止费用漏报 |
| P0 | 备用费用引擎 | 防止模型覆盖不足 |
| P0 | 5分钟费用告警 | 提高异常消费发现速度 |
| P0 | 授权失效告警 | 防止跨租户监控中断 |
| P0 | 数据去重 | 防止重复累计费用 |
| P1 | 费用差异分析 | 验证估算准确性 |
| P1 | 模型覆盖清单 | 管理模型支持范围 |
| P1 | 消费速率预测 | 提前发现风险 |
| P1 | 实际账单核对 | 建立财务可信度 |
| P2 | 多币种 | 支持国际客户 |
| P2 | 多合同价格体系 | 支持 CSP 商务结算 |
| P2 | 长期趋势预测 | 支持 FinOps 分析 |

---

# 18. 最终技术结论

## 18.1 核心问题汇总

| 问题 | 技术结论 |
|---|---|
| 是否为微软原生 Azure Monitor 指标？ | 是 |
| 是否直接代表 Azure 最终账单？ | 否 |
| 是否根据模型推理用量估算费用？ | 符合公开实测结果 |
| 是否考虑 Input / Output Token 不同价格？ | 已有实测支持 |
| 是否考虑 Cached Input 折扣？ | 已有实测支持 |
| 是否考虑不同部署规格价格？ | 部分规格已有实测支持 |
| 是否符合公开零售价口径？ | 公开实测结果符合 |
| 是否直接调用 Retail Prices API？ | 没有公开证据确认 |
| 是否包含 CSP 采购折扣？ | 不应假设包含 |
| 是否支持分钟级监控？ | 已有实测支持 |
| 是否覆盖所有 Foundry 模型？ | 不能保证 |
| 是否能够替代原有价格计算引擎？ | 可以替代相当一部分功能 |
| 是否适合 CSP 异常费用预警？ | 适合，建议保留兜底机制 |
| 是否适合客户最终结算？ | 不适合 |
| 是否建议删除原有 Token 价格引擎？ | 暂时不建议 |

## 18.2 推荐的三层费用管理体系

针对 TokenUsageAlert — GDAP / AOBO 项目，推荐采用三层费用架构。

```mermaid
flowchart TD
    A[Microsoft Foundry 模型推理] --> B[第一层：原生费用指标]
    A --> C[第二层：独立 Token 费用引擎]
    A --> D[第三层：实际计费数据]

    B --> E[FoundryModelEstimatedCost]
    C --> F[Token Usage + Retail Price]
    D --> G[Azure Cost Management / CSP Billing]

    E --> H[分钟级消费预警]
    F --> I[费用校验及缺失模型补偿]
    G --> J[实际费用核对及财务结算]

    H --> K[统一 AI FinOps 平台]
    I --> K
    J --> K
```

### 第一层：原生 Estimated Cost

```text
FoundryModelEstimatedCost
```

主要用途：

- 分钟级费用监控。
- 异常消费预警。
- 客户消费趋势。
- 消费速率分析。

### 第二层：Token + Retail Price

```text
Token Usage + Retail Pricing Engine
```

主要用途：

- 原生费用指标独立校验。
- 未支持模型费用估算。
- 模型价格分析。
- 费用差异解释。
- 原生指标故障时的备用计算。

### 第三层：实际计费数据

```text
Azure Cost Management / CSP Billing
```

主要用途：

- 实际费用核对。
- 合同折扣处理。
- CSP 成本核算。
- 客户财务结算。
- 月度账单分析。

## 18.3 最终建议

Foundry Model Estimated Cost (Preview) 的出现，使 CSP 合作伙伴能够大幅简化 Azure AI 模型费用监控系统的部分设计。

其最大价值不是替代所有 Azure 计费功能，而是将大量原本需要外部系统自行维护和计算的模型费用估算工作，转移到 Microsoft Foundry 平台内部。

对于 TokenUsageAlert 系统，建议采用以下策略：

> 以 FoundryModelEstimatedCost 作为已验证模型的主要费用监控数据来源，以原有 Token 价格计算引擎作为备用及校验机制，以 Azure Cost Management 和 CSP Billing 作为实际费用核对依据。

这样能够同时兼顾：

- 监控实时性。
- 费用估算准确性。
- 模型覆盖范围。
- 系统可靠性。
- 架构可维护性。
- CSP 业务风控能力。
- 财务数据可信度。

最重要的设计原则是：

**监控费用、估算费用和结算费用必须分别管理，不应混为同一种费用口径。**

---

# 19. 参考资料

## 19.1 Microsoft 官方技术文档

### [R1] Billing concepts for Microsoft Foundry

Microsoft Foundry 官方计费概念，包括 Token 计价、模型部署计价及其他费用类型。

https://learn.microsoft.com/en-us/azure/foundry/concepts/billing-concepts

### [R2] Estimate costs for Microsoft Foundry

Microsoft Foundry 费用估算、价格计算及实际计费核对方法。

https://learn.microsoft.com/en-us/azure/foundry/how-to/estimate-costs

中文版：

https://learn.microsoft.com/zh-cn/azure/foundry/how-to/estimate-costs

### [R3] Cost and FinOps in Microsoft Foundry

Microsoft Foundry 成本管理与 FinOps 概述。

https://learn.microsoft.com/en-us/azure/foundry/concepts/manage-costs

## 19.2 独立技术测试及研究资料

### [R4] Azure Monitor FoundryModelEstimatedCost (Preview) 架构、实测精度与合作伙伴决策指南

包含：

- 多 Azure 区域实际测试。
- Prompt Cache 计价验证。
- DataZone SKU 价格验证。
- 模型费用估算精度。
- 第三方模型费用测试。
- Diagnostic Settings 导出问题。

https://github.com/turbo998/Azure-Foundry-Quick-Start/blob/main/foundry-model-estimated-cost-guide.md

### [R5] Foundry Model Estimated Cost — FinOps Guide

交互式技术研究及费用误差分析。

中文版：

https://turbo998.github.io/workshops/foundry-estimated-cost/

英文版：

https://turbo998.github.io/workshops/foundry-estimated-cost/index.en.html

## 19.3 TokenUsageAlert 参考项目

### [R6] Token Usage Monitoring and Alerting

公开参考项目：

https://github.com/haoxin/tokenusagealert

技术设计文档：

https://github.com/haoxin/tokenusagealert/blob/main/docs/technical-design.md

### [R7] TokenUsageAlert — GDAP / AOBO

本次研究关联的目标项目：

https://github.com/cmcmmm/tokenusagealert---GDAP---AOBO

说明：编制本文时未能直接读取该目标仓库的完整源码，因此本文针对 GDAP / AOBO 版本的内容属于架构优化建议，不代表已确认的现有代码实现。

## 19.4 Microsoft CSP 授权体系参考资料

### [R8] Granular Delegated Admin Privileges Introduction

https://learn.microsoft.com/en-us/partner-center/customers/gdap-introduction

### [R9] Manage subscriptions and resources under the Azure plan

https://learn.microsoft.com/en-us/partner-center/customers/azure-plan-manage

### [R10] Azure Lighthouse and the Cloud Solution Provider Program

https://learn.microsoft.com/en-us/azure/lighthouse/concepts/cloud-solution-provider

---

# 附录 A：技术术语表

| 缩写 | 英文全称 | 中文含义 |
|---|---|---|
| CSP | Cloud Solution Provider | 云解决方案提供商 |
| GDAP | Granular Delegated Admin Privileges | 精细化委派管理员权限 |
| AOBO | Administer On Behalf Of | 代表客户执行管理 |
| RBAC | Role-Based Access Control | 基于角色的访问控制 |
| PTU | Provisioned Throughput Unit | 预配吞吐量单位 |
| SKU | Stock Keeping Unit | 产品或服务规格 |
| API | Application Programming Interface | 应用程序编程接口 |
| FinOps | Financial Operations | 云财务运营管理 |
| PAYG | Pay As You Go | 按量付费 |
| EA | Enterprise Agreement | 企业协议 |
| MCA | Microsoft Customer Agreement | 微软客户协议 |
| SLA | Service Level Agreement | 服务等级协议 |
| ARM | Azure Resource Manager | Azure 资源管理器 |
| UTC | Coordinated Universal Time | 协调世界时 |

---

# 附录 B：生产上线检查清单

## 指标验证

- [ ] 确认目标资源存在 FoundryModelEstimatedCost。
- [ ] 确认指标实际返回单位。
- [ ] 确认支持 Total 聚合。
- [ ] 确认分钟级时间粒度。
- [ ] 确认模型部署维度。
- [ ] 验证普通输入 Token 价格。
- [ ] 验证输出 Token 价格。
- [ ] 验证 Cached Input 折扣。
- [ ] 验证不同 Deployment SKU。
- [ ] 验证第三方模型覆盖。
- [ ] 验证 Embedding 模型。
- [ ] 验证图像模型。
- [ ] 验证 PTU 费用处理方式。

## 数据可靠性

- [ ] 区分零费用与缺失费用。
- [ ] 支持数据延迟回补。
- [ ] 支持重复采集幂等更新。
- [ ] 防止资源和部署费用重复汇总。
- [ ] 支持费用来源标记。
- [ ] 支持数据完整性状态。
- [ ] 支持备用价格计算引擎。
- [ ] 支持费用差异分析。
- [ ] 支持实际账单核验。

## 安全与授权

- [ ] 确认客户授权有效。
- [ ] 确认 Azure RBAC 权限满足读取需求。
- [ ] 确认后台运行身份。
- [ ] 遵循最小权限原则。
- [ ] 支持授权撤销检测。
- [ ] 支持授权异常告警。
- [ ] 保护敏感配置。
- [ ] 记录必要的访问审计日志。

## 告警系统

- [ ] 支持5分钟费用阈值。
- [ ] 支持15分钟费用阈值。
- [ ] 支持小时费用阈值。
- [ ] 支持每日预算。
- [ ] 支持每月预算。
- [ ] 支持消费速率预测。
- [ ] 支持重复告警抑制。
- [ ] 支持持续超限提醒。
- [ ] 支持邮件失败重试。
- [ ] 支持独立系统故障通知。
- [ ] 支持告警历史查询。

---

# 附录 C：文档版本记录

| 版本 | 日期 | 修改内容 |
|---|---|---|
| v1.0 | 2026-12-23 | 初始版本，完成指标原理、计价机制、双引擎架构及生产实施建议 |

---

**文档结束**

> 本文为技术研究和架构设计建议，不属于 Microsoft 官方产品规格、计费承诺或服务等级协议。所有 Preview 功能的生产部署，应以目标环境实际验证结果及微软最新官方文档为准。
