# 插件规范 v0.1

状态：已冻结第一轮接口；未来能力仅为候选，不属于现行 API。

## 声明与装配

现有类型位于 `src/sdk/index.ts`。每个独立模块拥有 `id`、`version`、`inject`（必需服务名）、`provides`（提供的服务名）和 `apply(ctx, config)`。配置为 JSON，由世界 profile 提供；插件负责运行期验证其配置。profile 包含 `id` 与有序 `plugins[{module,config}]`。Host 预检重复 ID/服务、缺少依赖；Cordis 执行真实 `inject` 和 setup；声明服务未实际提供则拒绝。不要自建插件 loader、生命周期或依赖解析器。当前仅支持可信进程内定义；公共包发现、签名、安装和版本范围尚未实现。

## 独立性契约

- 插件可独立修改内部实现及发布版本，只要稳定服务/命令/事件/数据契约不变，其消费者无需修改。服务名使用 major（例如 `world.location.v1`）。包版本和服务契约版本独立；不兼容版本必须新建接口 major 或适配器，禁止多个消费者被迫同步改源码。
- 其它插件只能 import SDK 服务类型，不 import 实现。声明依赖是显式且唯一的；可选功能省略，不把不存在的功能伪装成功。跨插件读取必须通过授权的只读投影，不共享对象引用，不直接读取别人的数据库。
- `DomainRegistry.register` 只允许启动阶段注册唯一 namespace；所有 command/reducer 的类型必须为该 namespace。候选只能由 Kernel 校验、排序及提交；插件不可制造事实 event ID、revision、receipt 或直接写 DB。`read()` 取得独立快照；状态 schema/迁移 owner 由后续 ADR 冻结。
- 资源与订阅使用 `ctx.effect`，Cordis 负责释放，失败回滚；冷装配后更换 provider 必须关闭会话。首版不承诺同实例任意卸载或迁移。发布兼容包并不等于现有存档可直接使用新版；目前精确组合 pin 不符即拒绝。

时钟、开局、Story / Flag、GM 队列和角色上下文的既有服务形状由 [SDK 契约回归](tests/sdk-contracts.test.ts) 独立记录。类型检查验证现有消费者和提供者仍可互用，运行时检查固定的服务、命令和事件名，并实测同 major 的冷装配替换。新增可选字段可沿用现有 major。已有调用方式若需变更，提供新 major 或兼容适配器，并保留旧基线。行为语义仍由各领域的运行回归验证。

## 现有接口

| 服务 | 提供/消费 | 形状 |
| --- | --- | --- |
| `worldSeed.domains.v1` | Kernel→领域插件 | `register(definition)` → `{read,dispose}` |
| `worldSeed.prepared.v1` | Kernel→可选领域插件 | `register(type, handler)` → dispose；只注册已有域的独立结算命令 |
| `world.location.v1` | navigation→dialogue / CLI | `current()`、`view()` |
| `world.dialogue.v1` | dialogue→CLI | `available()`、`history()` |
| `world.agent.v1` | Agent provider→对白兼容适配器 | 有限观察 → 异步纯发言候选 |
| `world.decision.v1` | 通用决策 provider→协调器 | 单角色观察、可用能力描述 → capability ID 与字符串参数 |
| `world.scene-observation.v1` | 场景观察 owner→协调器 | `observe(actor,text)`：自身角色档案与可见场景历史 |
| `world.turn.v1` | 协调器→可信应用适配器 | 能力列表、观察、决策；不持有提交句柄 |
| `world.capability.<name>.v1` | 功能 owner→协调器 | 声明 ID、描述、字段限制、可用条件及内部 prepared 命令；具体服务名由 profile 明确注入 |
| `world.context-source.<name>.v1` | 内容 owner→上下文构建器 | `read(query)` 返回有 ID、revision、audience、stability、priority、required、text 的片段 |
| `world.context.v1` | 构建器→启用上下文的决策 provider | `build(observation,actions)` 返回公共前缀、稳定前缀、完整 prompt、可选省略数量 |
| `world.evidence-projector.<name>.v1` | 事实类型适配器→证据 owner | `project(event)` 纯同步生成获权证据候选；显式事件类型绑定 |
| `world.evidence.v1` | 证据 owner→可信应用/未来 Memory | `cursor()`、`supports(type)`、`read(actorId)`；不向模型/UI 暴露 |
| `world.model-retry.v1` | 轻量重试插件→模型调用者（可选） | `run(attempt, signal)` 仅重试明确允许的 `ModelError`，配置次数和基础等待 |
| `world.memory.v1` | L1 owner→可信应用/未来检索 | `actors/cursor/plan/read`；按角色返回有界获权窗口或已经保存的情节，不给模型/UI 写权限 |
| `world.memory-generator.v1` | 可替换生成 provider→可信应用 | `generate(brief,signal)`；单角色证据与认知片段→remember/skip 候选，不拥有数据库/提交句柄 |
| `world.day-clock.v1` | clock→应用/记忆 owner | `day()` 读取已提交逻辑日；显式 `clock.next-day` |
| `world.memory.v2` | 日级 L1 owner→可信应用/未来检索 | `actors/nextDay/plan/read`；闭合日获权证据、细粒度条目与日记 |
| `world.memory-generator.v2` | 可替换日级生成 provider→可信应用 | `fits/generate`；返回条目数组及由条目聚合的日记候选 |
| `world.memory-pending.v1` | 日级 memory 的 opt-in 只读 port | actor 尚未整理的获权 Evidence；日期不确定为 null |
| `world.memory-candidate.<name>.v1` | 可替换候选 provider | `rank(query,documents,limit)`→仅 ID/相关度；同步、受限 corpus |
| `world.memory-retrieval.v1` | 检索、激活及预算协调 | `recall(query)`→授权记忆/评分/原因；只读 |
| `world.context-source.recall.v1` | 角色动态回忆片段 | 通过既有 ContextSource 进入决策 |
| `world.cognition-check.v1` | cognition v2 owner→可信应用 | `brief/preview/read/nextDay/actors` 只读，prepared-only 提交 |
| `world.cognition-review.v1` | 可替换评价/修订 provider | `assess(brief)` → 影响候选；`revise(eligible,brief)` → 最小修订或 abstain |
| `world.cognition-check.v2` | cognition v3 owner→可信应用 | 兼具 L2 与受限身份目标、独立门槛 preview |
| `world.cognition-review.v2` | 可替换日级评价和人格提案 | L2 + identity impacts，同一日评估；达门槛才提案 |
| `world.identity-audit.v1` | 独立连续性审核 provider | 审核具体目标、原版本和精确候选文本的四项布尔判断 |
| `world.cognition-math.v1` | 无状态计算 provider | `weight/saturated/net`，纯数值，不写认知 |
| `world.cognition-check.v3` | cognition v4 owner | 独立门槛、最多1–3条联合候选 preview |
| `world.cognition-review.v3` | 可替换评价和联合提案 provider | 日级评估、L2 修订及联合 Identity 提案 |
| `world.identity-audit.v2` | 独立联合审核 provider | 绑定全部非空 ID/版本/文本，整体四项判定 |
| `world.cognition-retrieval.v1` | 可替换只读认知排序 provider | `rank(query,documents,limit)` → scoped ID/score；不拥有认知状态 |
| `world.clock.v1` | 连续时钟 owner | `view()` → 权威逻辑秒、日期、时刻、活动边界；兼容原 day-clock v1 |
| `world.speech-duration.v1` | 可替换对白计时策略 | `seconds(utterances)` → 整数秒，只读估算 |
| `world.typed-decision.v1` | 可替换只读语义判断 provider | `evaluate({state,questions},signal?)` → Choice/Boolean/Score、模型与用量；领域决定是否采用 |
| `world.player-action-interpreter.v1` | 玩家语义解释插件 | `interpret(text,publicContext,signal?)` → 对白/行动候选/澄清/不可用，无提交权 |
| `world.travel.v1` | 定时 navigation→可信适配器 / dialogue | `route/visible/duration`：已经提交的待完成路线、可见人物、有向路线时长，只读 |
| `world.dialogue-transcript.v1` | Dialogue Agent V3→可信适配器 | `utterances/invitations`：完整实际发言与非对白邀请的独立投影，只读 |
| `world.evidence.v2` | 通用 L0 owner→可信消费者 | `cursor/supports/read(actorId)`，原始提交事件和通用元数据，按源序号唯一归档 |
| `world.evidence-metadata.<name>.v1` | 领域元数据转换器→L0 | `project(event)` 提供地点、参与者、获权角色，不修改原始 payload |
| `world.event-time.v1` | 时钟相关只读服务→可信补投 | 回放已提交时钟推进，投影逻辑时间戳 |
| `world.memory.v3` / `world.memory-generator.v3` | L1 owner / 生成 provider | 通用客观事件日级 brief；条目、日记和来源引用规则不变 |
| `world.memory-pending.v2` | L1 owner→检索 | 未整理的真实获权事件 |
| `world.cognition-check.v4` / `world.cognition-review.v4` / `world.identity-audit.v3` | CIF v6 / 独立模型 provider | 通用事件参与 L2/L3 评价，原数学与联合审核规则保持 |
| `world.evidence-quotes.v1` | 领域发言只读投影→CIF | 仅从已注册真实发言提取玩家逐字引文，行动无引文 |
| `world.activity-clock.v1` | Clock v4→可信时序适配器 / 领域 | 逻辑时间及通用活动期限、显式完成服务绑定 |
| `world.activity-completion.<domain>.v1` | 领域→可信时序适配器 | `namespace/finish(activity)` 提议本 owner 的同步完成命令 |
| `world.travel-activity.v1` | Navigation v3→可信移动适配器 | `start(id,destination)` 提供路程时长及完成服务绑定 |

[ADR-017](ADR-017-generic-activity-clock.md)：`activityClockWorld` 新组合，数字时长与最低不可截断时间提交，prepared-only `clock.settle-duration`，通用完成服务原子接线。旧版本保留；不引入多个活动或第二时钟。

[ADR-016](ADR-016-generic-event-consumers.md)：`eventConsumerWorld` 新组合贯通通用 L0/L1/检索/L2/L3，不依赖旧 `world.evidence.v1`。保留原版本和所有认知检定、人格连续性门。

[ADR-015](ADR-015-generic-event-evidence.md)：同一 evidence owner 冷升级；旧 EvidenceV1 通过独立 `evidence-legacy-view` 可选只读兼容投影，不新增状态 owner。通用记录与旧记忆/CIF 消费边界见 ADR；本轮[架构审计](R4_ARCHITECTURE_AUDIT.md)。

B3 补充：[ADR-014](ADR-014-group-timed-dialogue.md)，`groupSettledWorld` 新组合、独立 `evidence-actor-speech` projector、actor-scoped transcript context。原 `talk.spoke` 及 EvidenceV1 语义不变；非对白邀请动作的通用 L0 契约尚未接入。

R4.1.2-B3：[ADR-013](ADR-013-timed-player-actions.md)，新 profile 的 `createTimedActionSession` 将确认、NPC 独立同行回应、对白、时钟和导航结算接入原 group；拒绝不移动，允许旅途对白和继续移动。旧 profile 及 `talk.spoke` 语义保持。多 NPC 批量回应及非对白邀请留待补充门。

R4.1.2-B2：[ADR-012](ADR-012-player-action.md)；可信应用 `createPlayerActionSession` 绑定会话、revision、60秒期限和一次性确认，确认仍仅交付候选，B3 负责真实结算。

R4.1.2-B1：[ADR-011](ADR-011-typed-decision.md)，独立 Jev HTTP adapter 与测试 mock；原 Agent/CIF 不调用。真实网络及行动解释/确认未接线。

R4.1.1：[ADR-009](ADR-009-world-clock.md)，独立新 profile；显式计时与活动边界，旧 day-clock 不变，尚未自动关联移动/对白事实。

ADR-010：可信 Host 提供 `AtomicGroupPort`（`src/sdk/services/atomic-group.ts`），用于组合既有同步及 prepared 命令；不是注入给插件的服务。插件继续由现有 namespace/命令注册声明结算能力，不需要额外注册器或修改 manifest。结算计划明确选择参与 owner，每 owner 仅一 command，多个 owner 在同一 SQLite 事务有序执行，错误全部回滚。业务协调尚待接线。

R3.6.1：[ADR-008](ADR-008-cognition-retrieval.md)，v5 opt-in 有界认知投影，保留全部必需 Identity，最多32条可选 L2；原 context source 和 check 接口不变。

R3.5.2 补充见 [ADR-007](ADR-007-joint-identity-check.md)，v4 独立组合，原 v3 单条契约保留。

R3.5.2 详见 [ADR-006](ADR-006-identity-check.md)，v3 opt-in、单一 owner；v1/v2 不受影响。

R3.5.1 详见 [ADR-005](ADR-005-cognition-check.md)，同一 cognition owner 的独立 v2 profile；未开放 Identity 修订。

R3.4.3 详见 [ADR-004](ADR-004-memory-retrieval.md)，首版 lexical，不包含向量或 Neo4j；旧组合不受影响。

日级 v2 详见 [ADR-003](ADR-003-daily-memory.md)。可信应用从提交日边界映射证据范围，补投完整后逐日规划；不使用地点/数量触发。旧 v1 保留独立组合和存档，不能混用同一档。

L1 按角色独立 cursor、同地点证据及有界窗口规划；程序触发后模型一次作出是否记忆及内容判断，`memory.consolidate` 仅 prepared 提交，owner 重读自己的 cursor 和获权证据验证精确窗口、引用及引文；成功记忆或 skip 原子推进，失败保留未处理证据。通过现有 `ContextSourceV1` 读取当前认知，非历史内心快照；摘要/情绪为主观重构，不能承诺自然语言语义完全由程序证明。`memory.consolidated` 是私有内部记录，不能给 UI 返回 raw log。当前未提供角色决策记忆检索或自动 scene worker，首次接入检索属下一轮。

`ModelError` 仅公开 code、retryable、可取得的 HTTP status 和允许列表 providerCode；不转发 SDK 原始正文、提示词或凭据。空回与 JSON 解析/外形失败可在明确启用时有限重试；截断、含义不明 429、付费/认证/参数、安全拦截、领域拒绝或取消不盲目重试。Pi 默认为无自动重试，`piDecision(binding, useContext, true)` 显式注入该服务，单次总 deadline 覆盖全部重试和等待，底层 maxRetries=0。其它未来调用者须提供自己的 deadline 与可取消的 attempt，业务校验仍由自身 owner 承担。

证据由应用从权威提交 log 取出明确支持的事件，按序交给 `evidence.deliver` prepared-only 命令，模型不得输入候选或受众；证据 owner 与 cursor 同事务更新。`evidence.delivered` 是内部派生事件而非另一个客观事实；播放器不得直接读取全量历史。ADR-002 只验证受信应用的来源约束与对白授权，不是恶意插件沙箱或通用证据授权系统。新 projector 通过 profile 装配，不改原事实 owner 或 Kernel；新类型有自己的可见性语义，未支持类型不作推断。详见 [ADR-002](ADR-002-evidence-replay.md)。

上下文来源在 profile 中绑定服务名和 public/actor scope；public query 不包含角色或玩家输入，actor query 只含当前角色、地点、在场 ID 与玩家输入。构建器拒绝 scope 不符，过滤其它 actor，读取失败返回通用错误。公共、角色稳定与动态分别设独立字符预算；必需内容溢出即拒绝，动态尾部的当前观察/行动不可删；任选片段按优先级选入，输出按稳定性、来源名、ID 确定排序。JSON 行编码避免片段通过文本插入结构字段。内容更新必须由 owner 输出最新 revision/text；不会为缓存保留旧状态。现有可信插件边界适用，不证明来源本身没有错误地标注私有内容。新增来源只改 profile 依赖配置，不新增全局 registry；旧 Provider 不需读取此服务。

新能力使用现有 Cordis 服务与 ADR-001 围栏，不复制插件容器。Provider 只看到描述白名单，不见内部命令、票据、角色以外私有档案。领域 owner 必须独立校验参数、actor 与状态，不能依赖模型遵守描述。可信应用适配器以请求 ID+顺序槽位作为单次行动 ID，绑定完整名单与输入；已提交行动优先返回原收据。多角色回合是多个独立事务，允许部分成功，按相同请求 ID/名单恢复；不承诺整组原子性。当前观察只覆盖同场、历史 audience 内的对白；不是通用跨领域事件或 CIF 证据系统。

CLI 只作当前公开投影；完整玩家/角色可见性边界需要在引入 CIF 前冻结。未来 SDK 添加服务应在 `src/sdk/services` 新文件，不修改已有契约；若确实需要 Kernel 通用机制，先证明已有接口无法表达，不得为特定领域补分支。

## 每个插件的验收

| Gate | 必须有的证据 |
| --- | --- |
| 独立依赖 | 自动边界检查；只依赖 SDK、Cordis、自己的代码及经明确审查的依赖 |
| 独立替换 | 同一消费者、同一 Kernel 源码，通过至少两种 provider 运行实际行为 |
| 独立升级 | 兼容服务 major 不变，只调整 provider 版本/配置；其它源码及版本不变 |
| 省略与缺依赖 | 移除可选插件后其余行为正常；必需依赖缺失/错 major 启动前拒绝 |
| 失败 | setup/事务失败不留下无主服务、事件、状态或收据；重试幂等 |
| 持久性 | 有状态插件实际数据库关闭重开；不兼容组合保留原档 |

测试通过不是签发完整插件生态；运行独立包、安装与安全隔离需各自证据。
