# WorldSeed 生成模型接入

在项目根目录执行 `node src/summary-demo.ts`。演示使用两个本地 Pi 模拟供应商，进行三次角色回复和两次跨日总结，打印任务用量与两位角色的日记。无需密钥。模拟 Token 仅供验证统计逻辑。

## 配置和连接测试

PowerShell 在项目根目录运行以下命令。已有 `data/models.json` 时跳过首行，初始化不会覆盖已有文件。

```powershell
.\scripts\models.ps1 -Init
.\scripts\models.ps1 -List
.\scripts\models.ps1 -Task character
.\scripts\models.ps1 -Task summary
```

`-Init` 把 [models.example.json](models.example.json) 复制到已被 Git 忽略的 `data/models.json`。可用 `-Config` 指向其他配置。没有本地配置时，离线检查可以直接使用示例。默认离线模式用合成的流式响应经过 Pi 解析，耗时和 Token 仅用于检查代码。

1. 将 `providers.main.baseUrl` 换成供应商的 API 根地址，例如 `https://api.example.com/v1`。程序追加 `/chat/completions`。只支持流式 Chat Completions，要求 HTTPS，本机回环地址可用 HTTP。禁止凭证、查询参数及自动重定向。
2. 将 `models.quality.model` 和 `models.compact.model` 换成模型 ID，按供应商实际能力填写 `contextWindow`。Pi 0.84.1 的简单请求预留 4096 Token，配置窗口不超过 4096 会报错。输出上限为 4096。模型支持新字段时可将供应商的 `maxTokensField` 设为 `max_completion_tokens`。不兼容 stream_options 时可设 `streamUsage` 为 false，可能无法获取用量。
3. 在 `tasks` 中为每个任务填入预设名。新增供应商时，在 `providers` 添加一个别名，并将相应模型的 `provider` 指向该别名。用 `-List` 核对配置。
4. 要真实测试时执行下方命令。核对终端显示的目标地址和模型，按提示输入密钥。密钥仅在测试期间传入子进程，不写入配置或日志。一次测试只调用所选模型一次，可能产生费用，输出最多 256 Token。

```powershell
.\scripts\models.ps1 -Task character -Live
```

连接测试发送固定的短提示，检查结果是否为仅含 `id` 和 `ok` 且值正确的 JSON 对象。它不会打开存档、发送角色资料或评估角色扮演质量，也不检测供应商原生 JSON Schema 功能。耗时包含客户端初始化和完整响应时间。模型凭证错误、非 JSON、字段错误和用量缺失会分别报告。

也可用 `node src/model-check.ts --list` 和 `node src/model-check.ts --task summary`。Node 的 `--live` 读取 `WORLDSEED_PROBE_KEY`。不要将密钥写在命令参数或配置中。游戏应用通过 `configuredModels(config, resolveKey, allow)` 加载同一份配置，按供应商别名和地址获取授权密钥，再使用下文任务入口。已有世界不会因修改配置文件自动切换供应商。

## 可选计价

直接在对应模型预设中添加 `pricing` 对象。价格由使用者填写，下面是虚构的人民币示例，单位为每百万 Token。没有缓存优惠时可省略两个缓存价格，它们默认沿用普通输入价。

```json
{
  "currency": "CNY",
  "mode": "tokens",
  "rates": { "input": 1, "output": 4, "cacheRead": 0.1, "cacheWrite": 1.25 },
  "tiers": [
    { "aboveInput": 16000, "rates": { "input": 2, "output": 6, "cacheRead": 0.2, "cacheWrite": 2.5 } }
  ],
  "multiplier": 0.5
}
```

- 普通单价省略 `tiers`。有阶梯时，按普通输入、缓存读取及写入之和选择超过的最高阈值。上例 16000 仍按基础价，16001 起整次请求按第二档计价。只支持整次换档。推理 Token 已包含在输出中。
- `multiplier` 影响整次估算，默认 1。半价填 0.5，渠道加价 20% 填 1.2。折扣到期后需手动更新。
- 按次模式示例为 `{"currency":"USD","mode":"request","amount":0.01}`。每次得到 Pi 响应均计一次，包括无用量和错误响应。重试单独计次，供应商实际扣费规则可能有差异。
- 省略 `pricing` 和旧版 `usdPerMillion` 即仅统计用量。旧版四项美元单价继续有效，两种配置不能同时使用。未定价或 Token 用量缺失不代表免费。

## 应用侧配置

在受信应用中创建一个 `createModelAccess` 实例，传给同一会话的各项任务。供应商由应用构造，API 地址等协议参数跟随对应的 Pi Provider。下面的 `chatProvider`、`writerProvider`、两个密钥和授权策略由应用注入，价格表由使用者按实际合同填写。

```ts
import { createModelAccess } from "./src/adapters/model-access.ts";
import { recallCampus } from "./src/worlds/recall-campus.ts";

const access = createModelAccess({
  providers: {
    main: { provider: chatProvider, mode: "remote", apiKey: chatKey },
    notes: { provider: writerProvider, mode: "remote", apiKey: writerKey },
  },
  models: {
    quality: { provider: "main", model: chatModelId, temperature: 0.7, usdPerMillion: chatRates },
    compact: { provider: "notes", model: writerModelId, temperature: 0.2,
      maxTokens: 2048, timeoutMs: 30000, usdPerMillion: writerRates },
  },
  defaultModel: "quality",
  tasks: { summary: "compact", cognition: "quality", opening: "quality" },
  limits: { concurrency: 2, maxQueued: 8, maxCalls: 200, budgetUsd: 1 },
  allow: request => mayExport(request),
});

const world = recallCampus(access.character(), access.summary("dialogue", mayExportDailyEvidence));
const openingOptions = { decide: access.opening() };
```

`recallCampus` 演示角色和总结的装配。`openingOptions` 单独传给使用自定义玩家档案的 `school.open`。原有开局流程仍会核验选项和原文证据，等待玩家确认。完整离线示例见 [summary-demo.ts](src/summary-demo.ts)，开局和跨档验证见 [model-access.test.ts](tests/model-access.test.ts)。

| 任务键 | 入口 | 接入位置 |
| --- | --- | --- |
| character | `character({variant: "standard"})` | 使用现有上下文构建器。可选 state 或 japanese，按世界需要启用 vector、rerank 和 retry |
| summary | `summary("dialogue", grant)` 或 `summary("events", grant)` | 跨日 V2 对话或 V3 事件，沿用[往事归属规则](MEMORY_SUMMARY.md) |
| cognition | `cognition(1)` 至 `cognition(4)` | 匹配世界已有的认知复查版本，包括相应版本的人格修改提案 |
| identity | `identity(1)` 至 `identity(3)` | 独立人格审核，依次为单项、联合、事件版 |
| initialization | `initialization()` | 首次激活角色 |
| opening | `opening()` | GM 开局建议回调 |
| passage | `passage()` | 通过已有通行审核接口判断进入地点的可行性 |

按需装配，缺少任务映射时只会使用显式设置的 defaultModel。模型不可用、路由错误或缺少必要依赖会报错。未做跨供应商自动回退。Jev 与向量服务继续独立运行。日常 GM 调度、字幕、知识加工尚未统一接入。

## 隔离和统计

- 远程模式需要显式密钥及同步授权函数。授权参数包含任务、模型、供应商别名及 ID、模式、可用的角色编号、系统提示和正文。只有明确返回 true 才允许。排队前、实际发送前和返回后复查。总结额外需要按角色和逻辑日授权。授权应为可重复执行的纯判断，避免记录正文。撤销授权无法收回已经发送的请求。
- 每个实例共享请求队列，默认并发 3、最多等待 16 条。等待时间计入超时。默认不重试，支持重试的入口需显式启用并挂载原有 model-retry 服务。重试单独计次。未指定 maxCalls 或 budgetUsd 时没有对应限制。
- `access.usage()` 给出总调用、各任务与模型用量、队列及预算。对角色回复、总结、初始化、认知和人格审核可用 `access.actorUsage(actorId)` 查看该角色的分项。统计按实际尝试发送计数，包括生成后未通过业务校验的请求。统计不保存正文和密钥，应用应限制角色用量的可见性。
- 两种货币各自累计，不自动折算。pricedUsd 与 pricedCny 只计入已知费用。按任务查看 estimatedUsd、estimatedCny 和 missingUsage。
- 启用预算时所有模型都需定价，并为用到的每种货币设置 limits.budgetUsd 或 limits.budgetCny。按次预留单次费用。按量取可达阶梯中最保守的预留额，考虑完整窗口、最高输入单价和最大输出，长上下文模型可能超出小额预算。若缺少按量结算所需数据，保留预留额 uncertainUsd 或 uncertainCny。预算仅约束当前实例，重建后清零。实际扣费以供应商账单为准。

## 在同一存档更换模型

首次用新入口创建存档后，关闭世界，修改供应商、模型或生成参数，重建实例并按相同世界和任务重新装配，打开原存档。不会重新生成历史记忆。模型能力变化仍可能影响后续输出和输入容量。

新入口固定保存任务键、配置版本和插件身份。行为变体、重试依赖、接口版本或世界结构变化仍受原有存档校验约束。此前直接绑定 Pi 或使用 `withSummaryModel` 建立的存档沿用原配置，本轮没有迁移旧档或支持运行中热切换。
