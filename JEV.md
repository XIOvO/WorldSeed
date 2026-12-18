# Jev 1.16 公共判断服务

使用 Node.js 24 和 PowerShell，在 WorldSeed 仓库根目录执行命令。所有演示默认离线，不读取已有游戏存档。显式加上 `-Live` 才会向 TypeSafe 发送固定的原创测试内容。密钥仅通过环境变量或隐藏输入提供。

[各模块的判断任务、权限与缓存策略](JEV_TASKS.md)汇总了已接入的能力、后续候选和本地评估结果。

## 一次验证两个模块

```powershell
.\scripts\jev.ps1 -Shared
```

这条命令会启动一次临时校园世界。玩家问“读书会的表单做好了吗？”，玩家输入解释器先判断能否作为原话发言。仅当结果为 `dialogue`，才继续检索同桌记忆、重排并生成模拟回复。终端显示两个任务的请求次数、成功数、Token、耗时及最近错误码，最后打印真正进入角色提示词的记忆。离线响应固定，Token 和费用均为零。

```powershell
.\scripts\jev.ps1 -Shared -Live
```

这一行最多发出两次付费请求。第一次包含固定问句、教室、图书馆出口、同桌、空对话记录和意图问题。第二次只发问句、两条获准的社团记忆以及评分问题。若第一次未确认是对话，程序会停止。两次都使用 `jev-1.16.0`，各限一次、各等最多 5 秒。角色生成、日终整理仍在本地模拟。此入口不支持 `-Suite`、`-Repeat` 或 `-Budget`。

## 装配与职责

一次世界挂载共用一个供应商、一个调度队列和一份用量记录。Cordis 为每种任务注入具名判断服务。业务模块负责选取数据、构造问题和解释答案。公共服务没有读取世界状态、记忆库或提交操作的权限。模型请求保持原有的 `state` 和 `questions` 格式。任务标签、优先级和授权函数留在本地。

| 业务 | 能力名 | 默认优先级 | 总时限 | 失败处理 |
| --- | --- | ---: | ---: | --- |
| 玩家意图 | `world.typed-decision.v1` | 90 | 3 秒 | 解释器报告不可用，歧义交给玩家确认 |
| 记忆重排 | `world.typed-decision.recall.v1` | 80 | 1.5 秒 | 保留本地顺序 |
| 统计 | `world.typed-decision.usage.v1` | — | — | 只读快照，不记录原文 |

```ts
// base 已装配输入解释器、召回来源和选择 "rerank" 的 Pi 决策。
const profile = withJevDecisions(base, { supplier: "typesafe", apiKey }, {
  intent: {
    replace: oldIntentProvider.module,
    allow: allowIntentExport,
  },
  memory: { allow: allowMemoryExport, maxCalls: 24 },
  limits: { maxCalls: 32, budgetNanoUsd: 100_000_000, concurrency: 3 },
});
const host = await boot(profile);
const usage = host.service<DecisionUsageV1>(DECISION_USAGE_V1)!.snapshot();
```

- `intent` 和 `memory` 均须显式启用。若已有意图供应商，须在 `replace` 指定它的模块对象，且此对象只能提供这一项能力。没有原供应商时省略 `replace`。仅启用重排会保留现有解释器。授权函数必须同步、无副作用，收到请求副本或候选信息后明确返回 `true`。
- 可通过 `extraTasks` 增加具名任务。为新消费者声明独立的 `world.typed-decision.<name>.v1` 依赖，并提供任务标签、优先级、时限和授权策略。每个任务可设置 `maxCalls` 与 `budgetNanoUsd`。同一份授权数据的多题由业务模块主动合并，当前接口每次支持 1 至 8 题。不会跨角色合并或共享答案缓存。
- [装配适配器](src/adapters/decision-gateway.ts)提供 `sharedDecisions`，可替换实现 `world.typed-decision.provider.v1` 的供应商。第三方端点须在 `withJevDecisions` 提供独立费率 `tariff`。旧的独立评测单独统计，不计入游戏用量。
- [公共判断插件](src/plugins/decision-gateway/index.ts)依赖受信适配器注入的 [p-queue 10.0.0](https://github.com/sindresorhus/p-queue)（MIT）。不加载额外网关进程。使用现有 Jev HTTP 适配器、固定端点及模型校验。各业务问题的组织可参考 [TypeSafe 并行判断](https://docs.typesafe.ai/patterns/fan-out) 和 [选项适用性检查](https://docs.typesafe.ai/patterns/companion-noul)。

## 运行限制与诊断

1. 默认最大并发 3，最多等待 16 个请求。队列满时拒绝新请求。较高优先级先出队，已经发出的请求不会被抢占。可设置 `requestsPerMinute` 开启滑动窗口限流。总时限包含排队时间。调用者取消、任务过期或卸载会中止等待并向底层传递取消信号。
2. 授权在入队、实际发送、返回时检查。排队期间撤销授权会阻止发送。已经发出的内容无法撤回，回包会被丢弃，已知费用仍结算。角色可见性、信息外发授权和对世界的写入权分别控制。
3. 每次挂载默认共用 32 次和 0.10 美元上限。金额使用整数纳美元，十亿纳美元等于一美元。按[官方普通上下文与费率](https://docs.typesafe.ai/models)每次发送前保守预留 2,752,512 纳美元。收到有效用量后按费率估算。缺失用量、请求失败、已发送后取消或超时会保留未确认的预留。尚未发送的请求不扣次数。余额不足一次完整预留时直接拒绝。重启后重新计数，无法限制其他进程、其他世界或服务商账户总支出。
4. 凭据错误或账户额度耗尽会暂停本次挂载的后续发送，处理后重新挂载。限流和服务不可用默认冷却 5 秒，无自动重试。冷却期间新请求与排队请求均会在发送前检查。统计中的 `lastErrors` 保留各任务最近一次错误码，成功不会清除历史错误。
5. `snapshot()` 提供总数与各任务的提交、发送、成功、失败、超时、取消、拒绝、Token、已估算费用、在途预留、未确认预留和累计耗时。`queueMs` 仅累计已发送请求的等待时间。统计在内存中维护，返回副本，不进入存档。

本地验证使用 `node --test tests/decision-gateway.test.ts tests/memory-rerank.test.ts`。

## 验证角色回复中的记忆重排

```powershell
.\scripts\jev.ps1 -Recall
```

演示在内存中开一个临时校园世界，经过对话、跨日整理、召回、重排，再打印实际送入角色模型的记忆。离线评分固定让“答应做登记表”排到“表单设计比赛取消”前面。两条当天对话保持原位。管理员单独听到的信息不会出现在同桌的提示词里。

要单独验证真实 Jev 评分，可运行以下命令。最多发出一次付费请求，只包含演示问句、两条候选正文、评分问题和模型版本。角色回复与跨日整理仍在本地模拟。脚本沿用下文的隐藏密钥输入方式。

```powershell
.\scripts\jev.ps1 -Recall -Live
```

`ranked` 代表得到有效评分，同分保留原顺序。请根据打印内容判断语义效果。`fallback` 代表原排序继续用于对话，`skipped` 代表无需请求，`limit` 代表调用次数用尽。演示只在成功评分时返回零，不生成独立评测报告，不接受 `-Suite`、`-Repeat` 或 `-Budget`。

## 在项目中启用

[世界装配](src/adapters/rerank-world.ts)提供 `withJevRerank` 和可替换评分器的 `withMemoryRerank`。默认世界不会自动启用。先选择带角色记忆召回的世界，完成其余上下文来源、感知和可选向量装配，最后启用重排。请使用独立存档路径，装配指纹会变化。完整可运行示例见[跨日对话演示](src/jev-recall-demo.ts)。

```ts
// piBinding、piConfig、generator 和导出授权策略由应用传入。
const decision = {
  module: piDecision(piBinding, true, false, false, "rerank"),
  config: piConfig,
};
const base = recallCampus(decision, generator);
const profile = withJevRerank(base, { supplier: "typesafe", apiKey }, {
  allow: allowMemoryExport,
  timeoutMs: 1500,
  maxCalls: 32,
});
```

- `piCharacterDecision` 和 `piJapaneseDecision` 同样支持末尾传入 `"rerank"`。启用向量时保留其原有开关。声明了重排却没有装配所需服务时启动会失败。
- [记忆重排插件](src/plugins/memory-rerank/index.ts)只处理已通过当前角色权限、日期筛选和提示词预算的 L1 记忆。它不扩大召回范围，不写回记忆，不影响玩家行动解释、GM、日记、近期证据或角色档案。
- `allow(actorId, item)` 必须对当前问句和每条候选分别明确返回 `true`。应用可以根据条目 ID、日期、正文和证据来源决定能否外发。只有问句、获准正文及评分问题进入请求。正文中的姓名等内容不会自动脱敏。排队期间撤回授权可以阻止发送。若请求已发出，撤回授权可以阻止采用评分。
- 每次角色决策只为前 2 至 8 条获准记忆发一个批量请求，不足两条跳过。每次挂载默认最多 32 次，重启后重新计数，失败也占次数。此限制不等同于账户金额上限。正式装配默认超时 1500 毫秒，演示放宽到 5 秒。超时、错误响应和超过长度限制均沿用原排序，不重试。主动取消和关闭世界会中止等待。
- 回归命令为 `node --test tests/memory-rerank.test.ts`。以下章节只描述独立评测工具。

## 独立评测

1. 先用离线模式检查环境。无需密钥，整套应为 24 次请求、54 个判断。收到的是本地固定响应，只验证协议与流程。

```powershell
node src/jev-eval.ts
```

2. 在 [TypeSafe 控制台](https://console.typesafe.ai/) 建立官方 API Key，在自己的终端执行下面的命令。没有设置 `TYPESAFE_API_KEY` 时，按隐藏提示粘贴 Key，回车即可。脚本临时给当前进程及 Node 子进程提供密钥，结束后还原原环境变量。已有的变量不会被覆盖。不要将密钥写入命令参数、源码、报告或聊天。

```powershell
.\scripts\jev.ps1 -Live
```

此命令只发送 **1 次**请求，在同一份中日混合输入中验证 Choice、Noul、Score 和 usage。终端显示“接口与响应校验通过”说明接口可用。样例匹配情况单独显示，语义错误不会被当作网络故障。运行成功才建议做下一步。

3. 完整评测可选下面任一行。第一行运行一轮。第二行运行两轮，可看重复一致性。两条都会实际扣费。

```powershell
.\scripts\jev.ps1 -Live -Suite
.\scripts\jev.ps1 -Live -Suite -Repeat 2
```

已配置环境变量时也可直接执行 `node src/jev-eval.ts --live` 或 `node src/jev-eval.ts --live --suite --repeat 2`。未显式传入 `--live` 时 Node 入口不会读取该变量。完整评测允许 1 至 3 轮。

## 费用与中止

- 官方全球端点固定为 `https://api.typesafe.ai/v1/systemone`，版本固定为 `jev-1.16.0`。不自动换模型、重定向、重试或回退到模拟结果。单次超时 15 秒，顺序发送。
- 单次启动预算默认 0.10 美元。可用 `-Budget 0.01` 或 `--budget 0.01` 下调。不同进程及多次运行不会共用预算，账户的其他调用或自动充值不受此限制。
- 2026 年 12 月 18 日核对的定价为每百万输入 0.021 美元。2027 年 1 月 1 日 00:00 UTC 起按 0.042 美元估算，输出免费。收到响应时按本机时钟和服务端返回的 input_tokens 计算，整批只算一次。若临近切换时间、系统时间有误或服务商调价，以控制台账单为准。
- 发送前按未启用长上下文的 65,536 输入 Token 与常规费率保守预留 0.002752512 美元。剩余预算低于此值时会提前停止，即使实际短请求通常小得多。只有校验成功才按已知用量结算。异常或中断立即停止，无法确认的最后一次调用单列预留，不保证远端取消计费。
- 认证失败、余额不足、限流分别重点检查 HTTP 401/403、402、429。网络超时或连接失败先检查本机网络与控制台账单。版本、答案、概率或 usage 不符合预期时保留错误码，避免使用未经验证的响应。

## 如何读报告

报告在 `data/experiments/jev/`，文件名前缀为 `offline-` 或 `live-`。目录已被 Git 忽略。报告包含模型、批次、样本编号、耗时、输入输出统计、估算费用和中止情况。真实运行另存校验后的结构化答案，不保存请求头、密钥、请求正文或原始 HTTP 错误正文。测试集的标准答案只留在本地。

| 任务 | 评测内容 |
| --- | --- |
| recall | 三条候选记忆同批打分，最高分与预期比较，并列最高按未命中处理 |
| past | 识别个人隐私、日常共同事实、需要确认的玩家行为、主观说法，并独立判断是否直接冲突 |
| dialogue | 分别判断两位在场者是否为期待回答的对象 |
| intent | 识别移动、邀请、回忆和其他对话，额外检查是否明确要求直接移动 |

每类 6 例，中文、日文、中日混合各 2 例，语言按场景文本划分。任务说明以中文为主。布尔题按 P(true) ≥ 0.5 计分，仅为评测阈值。整例须全部问题命中，记忆排序只看首位。报告列出分组命中数、端到端 P50 与 P95、后续轮次与首轮判断一致数，以及误判为直接移动、误放行为日常事实、漏判明确冲突的样例。重复轮次不增加独立样本数。模拟无语义分数，中途停止时只统计完成的样例。小样本不作为正式游戏阈值依据。

## 工程边界与依据

复用 [ADR-011](ADR-011-typed-decision.md) 和已有 [HTTP 插件](src/plugins/typed-decision-jev/index.ts)。评测使用独立内存 Host，仅装配决策服务，不能提交行动或修改记忆。离线模式替换 HTTP 传输，仍走同一个请求序列化与响应校验路径。

- [官方 System One 接口](https://docs.typesafe.ai/api/system-one)
- [官方模型与上下文上限](https://docs.typesafe.ai/models)
- [计费与多问题共享状态](https://typesafe.ai/pricing)
- [官方活动与截止时间](https://help.typesafe.ai/articles/5187202169-how-much-does-jev-cost)

本地回归用 `node --test tests/jev-eval.test.ts tests/typed-decision.test.ts`。所有测试使用固定假密钥与注入的本地传输。
