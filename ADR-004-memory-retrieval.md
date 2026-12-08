# ADR-004：可替换记忆候选检索与激活

状态：Accepted / 2026-12-06 / R3.4.3 基础机制。

## 选择

复用 ADR-003 的 L1 和 Evidence owner、ContextSourceV1、Cordis 和 Pi 既有决策接线；不新增依赖、模型调用、索引持久库或世界状态。首版用纯 TypeScript Unicode 词项和中文二元字组、逆文档频率加权覆盖率与明确线索匹配；这是轻量 lexical baseline，不声称是向量语义检索或经过科学验证的心理模型。

- `world.memory-pending.v1` 为日级 memory owner 的 opt-in 只读扩展；仅返回该角色尚未整理的已获权 Evidence。日期游标已追上当前逻辑日才标记为今天；存在旧日 backlog 时标为 null，精确日期过滤不错误归属。旧 v2 profile 不变。
- `world.memory-candidate.<name>.v1` 消费已限定 actor/date/kind 的只读文档集合与请求，返回 ID+0..1 relevance；无提交、数据库或全局历史权限。当前 lexical provider；多个来源按 ID 合并最大 relevance，拒绝非法/非获权 ID，原始内容由协调器重读结果映射，不信任 provider 返回正文。未来向量/图谱可通过不同命名 provider 接入；现接口同步，远程 Neo4j/embedding 需要异步准备或预先构建只读索引的另行契约，不在同步 ContextSource 内阻塞网络。
- `world.memory-retrieval.v1` 统一候选与激活。默认独立 L1 条目；明确指定日期及 overview 才检索日记；当日或未整理 Evidence 使用独立近期 lane。日记不与同日独立条目重复召回。仅明确单一日期进行过滤；ContextSource 支持数字逻辑日、今天/昨天/前天及简单概览词，不是通用日期理解。未来日期不召回。
- 初版激活 = 0.70 relevance + 0.15 importance + 0.10 recency + 0.05 cue，recency = 1/(1+日龄/7)，未知日龄不加分。相关性至少 0.12 才进入普通激活；明确场景 cue 可提供低相关度。近期 lane 默认 2 条，明确标记非语义命中；总上限 6 条/12000 个序列化文档字符（profile 可调），同日同种类同正文去重，不删除不同日期经历或共享来源但语义不同的条目。按分数及确定 ID 排序；不更新重要性、记忆强度或 CIF。
- `world.context-source.recall.v1` 只输出当前角色的动态可选片段，保留记忆种类、日期、原 ID、正文与证据来源，标明主观回忆/感知到的话语不代表事实；最终预算仍由现有 ContextBuilder 控制。运行 profile `recall-campus` 与旧组合分开，使用既有日级应用适配器；未启用 context 的决策 provider 不自动消费回忆。

## 已知边界

检索基于当前已补投的 Evidence；一回合中的新行为仍由现有 Observation 负责，未补投的私有事实不会猜测。旧日失败而无法确定日期的 Evidence 仅可无日期过滤检索。每次读取扫描角色文档，尚无大规模索引性能验收；当前字符预算非精确 token。关键词可能遗漏同义转述、隐含承诺或跨经历联系，真实远端角色行为改善未证明。当前权重/门槛为工程初值，可由后续评测调整，不是人格常数。无后台 worker、遗忘、强化、L2/L3、向量或图数据库。

## 验收

本地 `npm.cmd test` 57/57，无失败/跳过。包含实际 Pi faux 决策请求收到 L1 与当天 Evidence、日期概览/细粒度、角色隔离、旧记忆激活、近期 lane、预算和去重、未知 ID 拒绝、provider 冷替换及省略、真实 SQLite 重开、backlog 不虚构日期、只读前后历史一致。原 architecture lock 不变。
