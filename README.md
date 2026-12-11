# World Seed

独立的通用 AI 游戏框架。目标是让功能插件独立开发、独立发布和替换；原创、型月及春物均为世界配置或插件，不属于核心。旧工程保留，不在这里迁移旧存档。

工程权威：[架构](ARCHITECTURE.md) · [插件规范](PLUGIN_SPEC.md) · [核心契约](CORE_CONTRACT.md) · [唯一开发台账](DEVELOPMENT_PLAN.md) · [AI 工程约束](AGENTS.md)。核心/已有契约由 `architecture-lock.json` 自动锁定，普通插件开发不得修改。

## Architecture and first slice

- **Cordis 4.0.1**：直接提供服务注入、插件生命周期及 effect 清理（参考 DeepSeek Harness 的 profile/bundle 思路，不复制其 agent 应用或另造容器）。
- **Kernel**：仅负责带 namespace 的命令、事件、状态、SQLite 原子提交与幂等收据，不知道游戏领域。
- **SDK**：稳定的插件注册与版本化服务契约。插件只能提交自己 namespace 的候选事件；其它插件通过声明服务交互。
- **World profile**：可信插件定义和配置决定世界内容与组合，不依赖具体 IP。新世界不修改 kernel。

第一轮目标：两个原创微型世界；移动与规则对话插件；可保存、重开、独立替换同契约实现；命令行文本可玩。暂不声称独立第三方包安装、在线热换、真实 AI、CIF 或图形前端已实现。

## Usage

Node.js 24；第一次安装用 `npm.cmd ci`。启动用 `npm.cmd start`（校园）或 `npm.cmd start -- village`（村镇），自动化用 `npm.cmd test`（含架构、类型和实际行为检查）。

校园试玩：`talk 同桌 你好` → `move 图书馆` → `talk 管理员 你好` → `quit`。下次启动保留位置和对话历史（`look` 查看当前地点及在场角色，`history` 查看历史）。

## Progress

1. [x] 最小核心 + 两个独立规则插件（首轮薄切片，非完整游戏）。
2. [ ] Agent Provider / CIF 与记忆：优先复用 Pi 和已有 CIF，先验证版本化输入与玩家可见投影。
3. [ ] 世界时间、Flag、日程、自主活动与消息，按玩法需求逐个接入。
4. [ ] 图形表现适配、完整原创世界游玩验收。

2026-12-05 首轮证据：Node 24.15、TypeScript 7.0.2、Cordis 4.0.1；`npm.cmd test` 类型检查和5项自动化全部通过（双世界真实 SQLite 重开、独立地点 provider 替换且对话不改、可选插件遗漏、跨 owner/失败事务回滚、Cordis 失败清理与架构依赖边界）。命令行校园执行两次对话和移动，退出重开恢复图书馆及两条历史。无 HTTP、无远程模型、无旧工程存档操作。本机安装使用既有同版本依赖文件，离线缓存缺包；锁文件来自原已安装依赖的最小依赖闭包，尚未在新机器验证 npm ci 获取。真正独立发行包、兼容升级迁移、长期记忆及模型行为留待后续验证。

2026-12-05 R1：正式架构/插件/核心契约与开发计划冻结；锁定现有5个核心/装配/SDK 文件、自动依赖检查扩展至 Host，兼容 provider 版本升级和错 major 拒绝测试通过。`npm.cmd test` 7/7，无跳过；生产源码不变。下一任务及状态只见 DEVELOPMENT_PLAN.md。

2026-12-06 R2 局部原型：独立 `world.agent.v1`、Rule provider、有限观察与发言候选已通过10/10测试；不改变默认对话或存档。Pi SDK 的 faux 仅在已有安装中验证，未引入新项目。[ADR-001](ADR-001-async-candidate-fence.md) 通用异步提交围栏获批准并实现，完整本地门14/14通过；实际获权观察与角色对话接线仍待完成。

2026-12-06 R2 多角色薄切片：`npm.cmd start -- agent-campus` 选择独立新存档，`group 大家好` 可触发同场角色顺序应答，`talk 同桌 你好` 单独应答。Rule 无需 API；新通用决策接口按能力描述选择动作，旧 Provider 走发言适配。19/19 测试通过；仍无 Pi、CIF、动态发言策略。原校园、村镇和核心架构锁不变。

2026-12-06 R2 Pi：新增独立 `decision-pi`，固定 `@earendil-works/pi-ai` 0.84.1，实际 Pi faux 经 `world.decision.v1` 跑通多角色行动与已有结算机制。25/25 通过；无真实 API 或密钥，默认 CLI 仍为 Rule。新机器独立 `npm ci` 受离线缓存缺包阻塞，发布/安装门待补证。

2026-12-06 R3.1：新增 `world.context.v1` 与公开世界规则 source，支持多个独立片段来源、授权范围、确定性前缀及字符预算。`piDecision(binding, true)` 显式选择上下文版（profile 须装配 builder 和所需来源）；默认 `piDecision(binding)` 和 Rule 不变。实际 Pi faux 多角色捕获请求与完整门 30/30 通过；尚无真实 CIF、模型 KV 命中/精确 token 计量或远端 API。

2026-12-06 R3.2：完成 [CIF v0.2 审查与适配计划](CIF_ADAPTATION_PLAN.md)。上游为设计规范，旧工程可复用的是语义及经核对的小型算法，不搬运其 Runtime/SQLite/剧情/Job。当前仅冻结现有 ContextSource 作为替代认知模型最小读取边界；R3.3 才实现私有持久档案。

2026-12-06 R3.3：新增 `character-cif`（私有 cognition 域）与 `cifCampus(decision)` 原创 profile，人工基线随 SQLite 保存，角色只通过 `world.context-source.cognition.v1` 获得自己的稳定/长期文本片段。实际 Pi faux 两角色请求、存档重开以及替代人格/省略通过，完整门 34/34。未实现自动初始化、记忆、动态认知更新或 GM；原 CLI/profile 不变。

2026-12-06 R3.4.1：新增 evidence owner、对白 projector 与可信补投适配器，独立 `evidenceCampus(decision)` profile 通过 `openEvidenceWorld`/`runEvidenceTurn` 自动在打开和回合后批量补投；其它调用者可显式 `catchUpEvidence`。真实 SQLite 断开重开、受众隔离、失败重试与替换通过，完整门 38/38。参见 [ADR-002](ADR-002-evidence-replay.md)；尚未生成 L1 记忆或 RAG，原 CLI 不变。

2026-12-06 R3.4.2 前置：新增安全 `ModelError` 与可选 `model-retry`，`piDecision(binding, useContext, true)` 显式启用，profile 需装配 `{module:modelRetry,config:{maxRetries:1,baseDelayMs:1000}}`；原默认不增加重试。Pi faux 验证 43/43；未接真实 API，未建调度器或日志数据库。

2026-12-06 R3.4.2 日级修订：`dailyMemoryCampus(decision,generator)` + `piDailyMemoryGenerator` + `openDailyMemoryWorld` / `runDailyMemoryTurn` / `endMemoryDay` 可显式结算逻辑日，生成独立条目及日记，旧窗口 profile 不变。见 [ADR-003](ADR-003-daily-memory.md)。52/52 本地门通过；不声称完整历法或真实模型质量已验。

2026-12-06 R3.4.3：`recallCampus(decision,generator)` 复用上述适配器；启用上下文的 Pi 决策读取动态角色回忆。基础 lexical、激活、未整理 Evidence、独立条目/日期概览、预算和隔离已验。[ADR-004](ADR-004-memory-retrieval.md)，57/57；无向量或远端图谱。下一步 R3.4.4。

2026-12-06 R3.5.1：暂缓 R3.4.4 遗忘。使用 `evolvingCampus(decision,generator,reviewer)`、`piCognitionReviewer` 和 `openCognitionWorld/runCognitionTurn/endCognitionDay` 连接 L2 非线性认知更新；同 owner v2 可替换、原 profile 不变。见 [ADR-005](ADR-005-cognition-check.md)，65/65 本地通过；独立夹具三条亲近路径与真实 Pi faux 下游决策，非真实模型恋爱质量测量。L3 不写。

2026-12-06 R3.5.2：`identityCampus(decision,generator,reviewer,auditor)` + `piIdentityReviewer` / `piIdentityAuditor` 复用原日级适配器，v3 额外接入受限人格修订。[ADR-006](ADR-006-identity-check.md)，72/72，本地多组/多日/锚点/审核/恢复与实际 Pi faux 接线已验，真实模型长期连续性仍需 R3.6。

R3.5.2 补充：`batchIdentityCampus(decision,generator,reviewer,auditor,policies,maxIdentityRevisions,calculator)`，Pi reviewer/auditor 工厂第三个参数 `true` 使用联合契约；默认3、可配1–3，无状态 math 共享 L2/L3。[ADR-007](ADR-007-joint-identity-check.md)，75/75，旧组合不变。

R3.6.1：`boundedCognitionCampus(decision,generator,reviewer,auditor,ranker)` 选择独立认知检索与 v5 owner，保留全部必需 Identity、按当前情境最多选择32项其他认知。原 R3.6 P1 压力场景在新组合通过，79/79；旧档严格 pin，不自动迁移；无真实模型、向量或图谱验证。[ADR-008](ADR-008-cognition-retrieval.md)。

R4.1.1：`timedWorld(base,date,secondOfDay)` 在新组合中替换日级时钟，支持连续逻辑时间、日历、显式推进与活动边界，兼容原每日结算。[ADR-009](ADR-009-world-clock.md)。移动与实际对白自动计时仍待 R4.1.2；原 CLI 命令不变。

日语世界可使用 `timedJapaneseWorld(base,date,secondOfDay)`（300有效字符/分钟，工程近似；旧组合仍200）。R4.1.2-A 已按批准 [ADR-010](ADR-010-timed-action-settlement.md) 新增 Host 原子组 API；既有插件可直接参加，无额外注册器，真实移动/对白自动联动仍待 B 包。

R4.1.2-B1：[ADR-011](ADR-011-typed-decision.md) 独立 `world.typed-decision.v1`，`jevTypedDecision({supplier,apiKey})` 显式供应商和凭据，profile 配 `supplier/model/timeoutMs`；`mockTypedDecision` 仅测试夹具。原 profile 不变，B2 行动解释/确认与 B3 计时联动待实现。

R4.1.2-B2：`interpretedWorld(base,provider)` + `createPlayerActionSession(host)` 提供自然语言解释、公开上下文、待确认预览、确认/取消/结构化直接输入。仅候选，不发对白或改变世界；B3 接实际计时行动。[ADR-012](ADR-012-player-action.md)。

R4.1.2-B3：`settledWorld(base,durations)` + `createTimedActionSession(host)` 新组合实际结算；`confirm(id,actor?)`、`speak(actor,text)`、`explicit(move/wait)`、`continueTravel()`。NPC 拒绝同行留在原地；接受进入旅途，时间耗尽原子抵达。支持单回应者及其同场听众，原版 profile/CLI 保持；非对白邀请和多回应者批量为后续门。[ADR-013](ADR-013-timed-player-actions.md)。

B3 补充：`groupSettledWorld(base,durations)` + `speakGroup(actors,text)` 支持 2–8 位指定回应者、唯一玩家发言、独立 NPC 发言、原子计时及真实 L0；确认非对白邀请也可结算。旧 profile 不变；非对白动作自身的通用 L0 契约仍待版本化。[ADR-014](ADR-014-group-timed-dialogue.md)。

通用 L0：`eventEvidenceWorld(groupProfile,extra)` 冷选通用归档和领域元数据服务，原始对白、邀请、移动与其它显式绑定事件按来源序号唯一记录；逻辑时间由时钟回放提供。旧发言接口通过无状态兼容插件提供，行动尚未直接进入旧 L1/CIF 消费。[ADR-015](ADR-015-generic-event-evidence.md) · [架构审计](R4_ARCHITECTURE_AUDIT.md)。

通用消费者：`eventConsumerWorld(eventProfile,generator,reviewer,auditor)` 选用日记 V3、检索 V2、CIF V6，直接读取原始事件；Pi 工厂 `piDailyMemoryGenerator(binding,retry,true)`、`piIdentityReviewer(binding,retry,true,true)`、`piIdentityAuditor(binding,retry,true,true)` 提供新契约。逐字知识引文由领域发言投影校验，任何行动都不能冒充对白。[ADR-016](ADR-016-generic-event-consumers.md)。

通用活动时钟：`activityClockWorld(base)` 选用 clock V4/navigation V3；`planActivityDuration` 按数字时长和显式完成服务构造现有原子结算。无语速依赖或活动名称特判；旧组合与时钟事件语义保留。[ADR-017](ADR-017-generic-activity-clock.md)。

声明式玩家世界可用 `openPlayerWorld(profile, savePath)` 启动。`profile` 使用 `declaredActionWorld` 装配行动能力和解释器。启用日级记忆与认知时，使用 `eventConsumerWorld` 提供的新版服务。应用通过返回的 `interpret` 和 `confirm` 处理自然语言行动，普通对白调用 `speak`，结构化行动调用 `explicit`。关闭时调用 `close`。

启动和每次行动成功提交后均补投 L0，随后处理证据已到齐的闭合日。`startup` 和行动的 `maintenance` 返回处理进度、失败与 `pending` 状态。显式调用 `catchUp()` 可继续处理积压。每次处理最多补投 128 条事件，并为每个角色推进最多 4 个闭合日。每个会话一次接收一项操作。`host` 供可信应用侧诊断，玩家客户端应通过上述入口发起行动。[应用入口](src/adapters/player-world.ts) · [联合验收](tests/player-world.test.ts)

GM 通过 `withGm(profile, providers)` 显式装配机会服务，`gmCampus` 提供原创校园的偶遇、后台委托和私人消息样例。`openPlayerWorld` 在普通维护前调用调度适配器。同一来源事件的有效机会会一起保存到队列，每批最多处理 24 条来源事件，并分别尝试 1 个前台、4 个后台机会。Provider 声明关心的事件、有效时间与自己的提交命令。角色可拒绝联系。跨过有效窗口的可选机会按已提交时间过期。读档或 `catchUp()` 可以补跑失败任务，成功事件和调度完成在同一事务提交。实际发生的领域事件才进入 L0，受众由领域提供。玩家行动解释由对白 owner 提供当前场景的玩家可见投影。[ADR-019](ADR-019-gm-queue-player-dialogue-view.md)

运行 `node src/gm-demo.ts` 可查看原创校园的一日离线演示。加上 `--decline` 可验证角色不发消息的分支。演示从开发者视角展示三类事实，使用固定的离线角色决策。[GM 契约](src/sdk/services/gm.ts) · [联合验收](tests/gm.test.ts)

`scheduledCampus(profile)` 为已经启用活动时钟与声明式行动的原创校园组合接入独立 NPC 路线和固定通知。玩家可以在教室等待，班长会独立出发前往图书馆，读书会按配置开放。固定日程记录在已提交的世界历史中，`at` 表示节点的预定逻辑时间。[日程验证](tests/schedule.test.ts) · [ADR-020](ADR-020-campus-schedule.md)

关闭存档后可用 `previewAdditiveSaveUpgrade(path, source, target)` 做只读预检，再调用 `upgradeAdditiveSave(sourcePath, destinationPath, source, target)` 生成加装插件后的副本。源档继续使用原组合。见 [ADR-021](ADR-021-additive-offline-save-upgrade.md)。

使用按事件整理记忆的组合时，可通过 `withScheduledEvidence(withWorldSchedule(profile, config))` 启用 NPC 行程的逻辑日期归档。用 `withContinuousGroupDialogue(profile)` 可启用群聊回合内观察，之后调用 `openPlayerWorld` 启动所选组合。Profile 也可通过 `maintenance` 显式列出可信 Cordis 维护服务。独立组合及顺序见 [ADR-022](ADR-022-player-world-cooperation.md)。

通用开局试玩用 `npm.cmd start -- opening-campus` 或 `npm.cmd start -- opening-village`。按提示填写、预览并输入 `y` 确认，原存档用同一命令继续。世界作者通过 `withWorldOpening(profile, config)` 声明表单、起点及角色初始知情信息。声明式玩家会话通过 `game.opening` 提供表单、预览、确认和恢复。见 [ADR-023](ADR-023-world-opening.md)。

剧情节点试玩用 `npm.cmd start -- story-campus` 从 08:00 开始，输入 `wait 10800` 跳到 11:00，再用 `story` 查看触发日期。用 `npm.cmd start -- story-campus-late` 从 10:00 开始，查看同一清单如何读取明确的开局前史。两个试玩各自保存进度。内容格式与接入边界见 [ADR-024](ADR-024-story-nodes-and-flags.md)。

原创校园委托组合由 `commissionCampus(decision, interpreter)` 装配。用 `node --test tests/commission.test.ts` 复现剧情机会、角色请求、玩家次日发现和交付的完整流程。方案对照与领域边界见 [ADR-025](ADR-025-story-opportunity-and-commission.md)。

剧情生命周期版由 `lifecycleCommissionCampus(decision, interpreter)` 装配。用 `node --test tests/story-lifecycle.test.ts` 复现延期、读档、失效及纸质和在线结果分流。状态、结果与 GM 的职责见 [ADR-027](ADR-027-story-lifecycle-and-outcomes.md)。

春物单节点试验由 `oregairuSchool(decision, interpreter, opening)` 独立装配，节点出处、改编范围及三个开局见 [春物单节点资料](OREGAIRU_PRIMARY_EXCLUSION.md)。

新档用 `unifiedCommissionCampus` 或 `unifiedOregairuSchool` 选择统一剧情状态。双状态旧档可用原组合继续打开，也可用 `upgradeStorySave(sourcePath, destinationPath, legacyProfile)` 生成新副本。见 [ADR-028](ADR-028-unified-story-state.md)。

读书会可用 `flaggedCommissionCampus` 验证正式报名公告触发委托。用 `flaggedCommissionMemoryCampus` 选配事件归档、日记与 CIF，`scheduledCommissionMemoryCampus` 加入跨午夜日程，`continuousCommissionMemoryCampus` 启用回合内接话。

原创校园可用 `characterActivationCampus(decision, interpreter, generator, reviewer, auditor)` 装配并由 `openPlayerWorld` 启动。选择「旧识」或「初次见面」后，首次与同桌交谈会初始化本局 CIF。第六个参数可替换候选生成器。见 [ADR-029](ADR-029-character-first-activation.md)。

需要类型化 Flag 和组合触发时，世界可选择 `withStoryFlags(profile, definitions, bindings)` 和 `withStoryRules(profile, nodes, rules)`。配置支持事件到 Flag 的映射、AND / OR / NOT、开局与命名时间锚点，以及所属领域提供的当前观测。接线和跨时段语义见 [ADR-026](ADR-026-typed-flags-and-story-conditions.md)。

2026-12-06 R3.4.2：新增独立 `memoryCampus(decision,generator)`，`piMemoryGenerator(binding)` 使用同一 Pi JSON 调用及有限重试。可信应用 `openMemoryWorld` / `runMemoryTurn` 批量整理，`consolidateMemory(host,true)` 显式结束短窗口；角色候选经原始证据/引文校验与 prepared 提交，失败原事实不丢。48/48 本地测试通过，未接真实 API、自动场景生命周期或检索。

参考：[DeepSeek Harness architecture](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md)；实际本机采用 `@deepseek-ai/cordis` 4.0.1（MIT）、`@earendil-works/pi-ai` 0.84.1（MIT）及 Node.js 自带 SQLite。所有新代码仅使用可信内置插件；尚未实现第三方不可信代码隔离。
