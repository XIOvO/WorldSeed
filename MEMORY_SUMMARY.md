# 跨日记忆总结模型

本地运行 `node src/summary-demo.ts` 可以观察同桌和旁听者如何记录关于借伞的对话。演示使用两套固定的模拟响应，无需密钥。它验证装配、发言归属和存储，不测量模型理解能力。

## 选择模型

新世界优先使用[通用模型入口](MODEL_ACCESS.md)，通过 `access.summary("dialogue", grant)` 或 `access.summary("events", grant)` 装配。同一新存档支持关闭后更换模型。下文的直接绑定方式供既有组合继续使用，其配置仍参与存档指纹。

角色回复、跨日总结和 CIF 认知复查各自使用独立的生成器。创建世界时选定总结模型，可以用同一供应商的另一款模型，也可以传入独立的 Pi Provider 和密钥。两种用法均沿用项目已有的模型接口。

```ts
import { withSummaryModel, type SummaryModel } from "./src/adapters/summary-model.ts";

// 由受信应用提供 summaryProvider、summaryKey、summaryModelId 和外发授权策略。
const summary: SummaryModel = {
  binding: { provider: summaryProvider, mode: "remote", apiKey: summaryKey },
  model: summaryModelId,
  maxTokens: 2048,
  timeoutMs: 30000,
  retry: false,
  allow: (actorId, day, prompt) => mayExportDailyEvidence(actorId, day, prompt),
};
const profile = withSummaryModel(baseWorld, summary);
```

- 已有跨日记忆的世界使用 `withSummaryModel`。它按现有存储版本替换唯一的总结生成器，保持其余插件及相对顺序不变。应用层若有依赖具体模块名称的组合，应最后再替换。
- 新建世界也可以直接把 `summaryGenerator(summary, "dialogue")` 作为 V2 生成器，或者把 `summaryGenerator(summary, "events")` 作为 V3 生成器。直接绑定示例见 [summary-model.test.ts](tests/summary-model.test.ts)。
- 远程模式需要独立的显式密钥和同步授权函数。授权函数会看到即将发送的正文，包含当前角色、逻辑日、该角色可用的认知片段和证据。切勿记录正文或密钥。即使针对同一人物，不同供应商的外发授权也应单独判断。拒绝或抛错时该批保持待处理。
- 模型的 ID、供应商 ID、模式、超时和输出上限参与装配指纹。更换配置先用独立存档验证。当前不支持运行中切换或将旧档直接换绑到新配置。密钥不进入指纹。总结费用由目标模型供应商计费，Jev 预算不涵盖它。
- 默认每批最多等待 30 秒，输出预算 2048 Token，可配置上限 4096。重试默认关闭，启用时需要世界已提供 model-retry。每次尝试前检查授权，返回后再检查一次。请求已发出后撤销无法收回数据。没有隐式的其他供应商回退。

## 往事归属

L0 保留当日可感知的发言和行动。L1 与日记在讲述当日生成，往事发生时间只作为讲述内容出现。当前对话不会创建过去的世界事件或替玩家同意某项设定。角色回复的提示词也要求尊重未确认的行为、动机和承诺。

总结模型区分陈述、回忆、感受、推测、补充、分歧、否认和非发言事件。每项同时生成可检索的正文与一句日记摘要，提供重要性、情绪、线索及当批证据引用。程序据引用还原原始证据 ID，在两种文本中标出发言者或听到谁说话。分歧需引用至少两条输入，已识别的发言不能标为当日非发言事件。程序不把模型写出的内容升级为共同事实。

V2 逐句处理。V3 拆分 talk.spoke 的玩家与角色发言，也识别 talk.actor-spoke，提交时仍关联原事件。其他事件按现有可见投影提交给模型，尚未为所有自定义事件和手机消息解析具体发言者。摘要语义与证据选择仍需真实模型验证。

每个角色独立按输入预算分批。某批返回无效引用、结构错误或超长结果时，该角色当天不提交半份记录，原证据和待处理日期保留，可用原有维护流程重试。已经完成的角色读档后不会重复总结。没有新建前史记忆库，也没有额外的 Jev 审核请求。

验证用例见 [summary-model.test.ts](tests/summary-model.test.ts)。
