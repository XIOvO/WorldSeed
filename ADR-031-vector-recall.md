# ADR-031 可选的 SQLite 向量索引与混合召回

2026-12-13 · R4 · implemented。验收进度见 [开发计划](DEVELOPMENT_PLAN.md)。依赖 [ADR-004](ADR-004-memory-retrieval.md) 和 [ADR-030](ADR-030-embedding-provider.md)。

## 范围与所有权

L1 日记仍由记忆模块管理。可信应用在专用的 `*.vectors.sqlite` 文件中保存派生数据，不打开世界数据库。索引文件不得与存档共用路径。空库初始化时写入独立 application_id 和版本标记。其他格式的非空数据库会被拒绝。插件只能通过传入的索引接口读写派生数据。关闭会话时由 Cordis 取消准备工作并释放连接。

服务只处理已提交、当前角色获权、早于当前逻辑日且允许编码的 L1 条目。查询文字和记忆条目分别检查外发许可。只有策略返回布尔值 true 才能进入编码器，远程调用会把获准的原文发给指定服务商。禁止编码不影响原有本地词法检索。待整理 Evidence、日记概览、未提交对白、CIF 和其他世界事实不进入条目索引。日期解析与原上下文来源共用同一函数。

## 如何启用

在受信任的装配代码里，为新组合启用 Pi 上下文和异步召回，原有世界默认维持原行为。示例中的 provider、凭据、存档标识和允许名单均由调用方提供。

```ts
import { piDecision } from "./src/plugins/decision-pi/index.ts";
import { openAIEmbeddings } from "./src/plugins/embedding-openai/index.ts";
import { continuousCommissionMemoryCampus } from "./src/worlds/commission-campus.ts";
import { withVectorRecall } from "./src/adapters/vector-world.ts";
import { openPlayerWorld } from "./src/adapters/player-world.ts";
import { VECTOR_RECALL_V1, type VectorRecallV1 } from "./src/sdk/services/vector-recall.ts";

const decision = {
  module: piDecision(piBinding, true, false, true),
  config: piConfig,
};
const base = continuousCommissionMemoryCampus(decision, interpreter, memoryProviders);
const profile = withVectorRecall(base, {
  embedding: openAIEmbeddings(trustedEmbeddingBinding),
  file: dedicatedIndexPath,
  saveId, branchId,
  minCosine: 0.45,
  timeoutMs: 5000,
  allow: (actor, item) => canSendForEmbedding(actor, item),
});
const game = await openPlayerWorld(profile, newSavePath);
try {
  const vector = game.host.service<VectorRecallV1>(VECTOR_RECALL_V1)!;
  await vector.refresh(actorId); // 可选。只补齐该角色变动或缺失的已获权条目
  // 也可省略预热。角色决策在组装提示词前自动按需准备候选。
} finally { await game.close(); }
```

`withVectorRecall` 支持原有日记 v2 和事件日记 v3。新组合单独装配编码器与向量候选源，保留词法来源、原有激活公式、证据通道与上下文预算。需要同一组合重开，不能直接将含新插件的组合指向原来的存档。saveId 和 branchId 是**调用方负责提供的稳定标识**。同一分支重开沿用，另存、回滚后分叉或导入不同世界时分配新标识。本轮未增加全局存档管理器，不能自动辨认分支。密钥、路径与分支号不会写入角色提示词。

## 索引及恢复

- 分区键对存档、分支、角色、服务商、模型、部署版本、维度和预处理版本取 SHA-256。条目键为记忆 ID 的哈希。内容摘要包括日期、正文和证据 ID。端点背后的模型变动需要更新部署版本。
- 索引保存日期、哈希、归一化的 Float32 小端向量和校验值。不会保存原文或查询向量。向量仍可能泄漏语义，应按存档的私密级别保护。校验值用于检测损坏，不提供对恶意篡改的认证。
- 按授权快照补齐缺项、变更和损坏记录。日期限定只清理当天。完整 refresh 还清除当前分区中已撤销或删除的条目。传 true 强制重编码。无变化时不重复编码条目。新模型、其他存档与分支的缓存分别保留。
- 调用编码器按批次执行。所有结果校验通过后，才用一次短事务提交增删。事务期间没有等待网络。提交前重新检查快照、取消信号和分区代次。并发冲突将放弃本次结果。索引不可用或超时时，本次查询只走原有词法；主动 refresh 会报告失败。显式取消或关闭会话时不再发起模型决策。
- 损坏的单条向量会按需重算。若整个文件不可读，关闭所有相关会话后，保留原文件并换一个新的空索引路径。使用相同的服务和授权快照重建。无需修改世界数据库。

## 检索与验证

查询采用精确余弦扫描。先按阈值过滤，再以相似度和 ID 确定性排序。最多 40 条向量候选参与原有的按 ID 取最高相关度合并。仅当前同步 ContextBuilder 调用可以看到这批候选。返回前按当前获权文档再次核对 ID、日期、原文和证据。既有激活、去重与提示词预算仍可淘汰候选。

在 Windows 本地运行 `npm.cmd run check`、`node --test tests/architecture.test.ts tests/embedding.test.ts tests/recall.test.ts tests/vector-*.test.ts` 和 `npm.cmd test`。测试使用真实临时 SQLite、模拟向量、模拟 HTTP 和 Pi faux 的实际请求。测试文件见 [索引](tests/vector-index.test.ts) 与 [召回](tests/vector-recall.test.ts)。

0.45 是本机离线实验的示例阈值，产品未冻结。当前在主线程读取分区、计算相似度和检查快照，长档开销需另测。没有常驻后台任务、跨模型分数校准、跨会话自动分配分支号、远程服务实测、JEV、USearch 或图检索。新插件尚未默认启用。
