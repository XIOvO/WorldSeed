# CIF 与 World Seed 的适配记录

当前可选的 CIF v0.4 运行视图见第 9 节，轻量角色状态见第 10 节。第 1–8 节保留 R3 阶段的 v0.2 审查与演进依据。

状态：R3.2 已审查的首版适配设计；只冻结最小边界与下一轮验收，不代表人格、记忆或更新代码已经运行。CIF 是可替换的具体认知模型，不是 Kernel 或公共 SDK 的必备类型系统。

## 1. 可核验来源

- [CIF-Framework](https://github.com/XIOvO/CIF-Framework)，2026-12-06 实际查询默认分支 `master`，HEAD `e84d7f170625381cf0207d9eaa2b1288402934ea`；根目录仅 README 和 docs，未发现 LICENSE、package manifest 或运行源码。其三份文档是核心 v0.2、创作模板 v0.1、SillyTavern 适配 v0.3；后者不是 CIF 理论 v0.3。核心基线 [CIF-v0.2.md](https://github.com/XIOvO/CIF-Framework/blob/e84d7f170625381cf0207d9eaa2b1288402934ea/docs/CIF-v0.2.md)。只采用理论与自有设计，不整份复制文档或推定未声明的开源许可。
- 旧 `agent game` 只读参考，HEAD `a1c2f487ee03a1e9565df8fa70c545a7aa1566f3`（checkpoint accepted playable baseline）。根 LICENSE 为 Apache-2.0；`docs/reference/CIF-v0.2.upstream.md` SHA-256 `531D8EAF71CA18825778E922FCFECE73F99DFEAA58B7C58FF9190B0091FD2B2E` 与旧适配记录一致。未来若复制旧工程明确授权的纯函数，必须先核对确切来源/许可/NOTICE 并保留归属与修改记录；本轮没有复制旧源码或引入运行依赖。
- World Seed 当前已验证 `world.context.v1` 和 `world.context-source.<name>.v1`，Kernel 独占事务/事件/状态。R3.1 的私有人格来源仅是 test fixture，不存在真正 CIF 持久状态。

## 2. 从理论到最小可运行模型

CIF v0.2 的原则不是简单的「Memory/Knowledge/Belief」字段清单。其认知表征区分感知材料、命题认识和解释；Knowledge 是认识状态的有效视图。身份、评价、情绪、目标、判断、意图及表达并非同义。首版以下结构仅属于 `character-cif` 的私有数据模型：

| CIF 原则/层 | R3 首版责任归属 | 更新方式 | 不允许 |
| --- | --- | --- | --- |
| 外部现实、客观 History | Kernel 与对应事实 owner | 追加已确认事件 | CIF 重写事实或自建第二历史库 |
| Evidence | 角色获权证据来源（后续） | 追加，关联事实序列、接收者和来源类型 | 收到证言即自动相信；全角色读取全局日志 |
| Episodic Record | 独立 Memory 实现（后续） | 以自己的证据形成主观回忆，保留旧理解 | 把模型总结当成客观事实 |
| Epistemic State / Knowledge | CIF 私有认知条目 | 命题及状态、置信度、支持/反对证据和版本 | 接受/怀疑/否定合并为同一事实标签 |
| Belief / Social Model | CIF 私有解释条目 | 版本化解释，社会模型含目标 ID | 他人真实心理被自动注入自己的社会模型 |
| Identity and Orientation | CIF 私有身份条目 | 慢速变化，初版仅初始化 | 普通聊天直接重写核心价值、需求、自我图式 |
| Event Response | 现有 Agent 推理消费获权片段；后续认知状态策略 | 当前评价、情绪、目标、行动意图与表达分离 | 把说出的对白认定为实际情绪、意图或价值 |

R3.3 最小初始档案采用自然语言正文 + 结构化字段；内部种类建议为 identity、epistemic、belief、social（存在理论不同实现时可改）。每角色独立条目 ID、正整数版本、来源标识以及类型特有字段，身份可再标记 self model/core schema/needs/values/possible self/dream/commitment 等章节。初始来源来自已批准原创世界配置或明确的历史设定，不能伪造本会话经历。当前关系目标 ID 只表示该角色已知或认识的对象，不代表真实客观关系。

初版不强制填满 CIF 所有理论维度，不借用量表假装心理模型已科学验证。当前 R3.3 只做到可信静态基线初始化、身份隔离、持久读取与上下文接线；R3.4/R3.5 再引入真实证据与版本更新，不预先实现模型更新或完整内部推理日志。

## 3. 旧工程复用清单（源码审查，不是已移植）

| 实际文件 / 符号 | 已观察行为 | 新工程决定 |
| --- | --- | --- |
| `src/cif/types.ts` | IdentityModel 14 章、8 种 EpistemicStatus、EvidenceRecord、InterpretiveModel、EpisodeMemory 等；还包含旧 session、角色能力、剧情/关系进度、审计类型 | 复用语义字段及层次；不要整体导入；内部版本可改，不进公共 SDK |
| `src/cif/identity-sections.ts` | 核心 8 章总在，重大事件/危险/战后追加章节 | 复用「稳定核心必需 + 情境选择」思路，由 CIF source 选择，不在通用构建器写型月标签；身份必要片段不随场景预算忽略 |
| `src/cif/character-identity-provider.ts`、`interpretive-model-provider.ts`、`epistemic-provider.ts` | 依赖窄读取接口；认识状态到 4 档公开视图会丢失反对证据及部分区分 | 保留读取/存储解耦；初版统一现有 ContextSource，不能把旧 publicStatus 当人物真实认识或玩家可见许可 |
| `src/cif/memory-service.ts` | 验证来源角色；从 evidence 形成 atom/episode；文本字符重叠 40%、重要性 25%、时间衰减 15%、参与者 10%、地点 5%、线索 5% 的启发式检索 | R3.4 优先取其小型排序思想；改用明确逻辑时间、确定 tie-break、严格可见证据、稳定幂等 ID。旧实现直接调用 repository.transaction/save、使用随机 UUID 与机器当前时间，不照搬；字符匹配非语义检索，先以可测试的小规模基线使用 |
| `src/cif/initializer.ts` 的 `validateCifInitializationDraft` | 验证角色/变体/剧情时间点、内容非空、有效来源、关系目标 | 复用来源校验原则；旧初始化器直连 Lore/Servant 专用权限，不能直接用；首版配置初始化，无模型自动生成 |
| `src/cif/pattern-consolidator.ts` 的 `validatePatternProposal` | 至少两不同 episode，含触发 episode；候选须有理由、置信度范围 | R3.5 可参考纯校验思路，阈值仅旧策略，不是人格规律；不直接引入旧 durable job 和审计器 |
| `src/cif/revision.ts` 的 `validateCifL3RevisionProposal` | 一次至多一章、高置信度、至少三 episode、有触发源，只允许六个适应/表达章自动修订 | R3.5 可借鉴保守更新门；首版核心身份禁止自动写，具体阈值待策略验证，不锁死理论 |
| `src/cif/context-builder.ts`、`pi-prompt.ts` | 直接依赖旧 SQLite 仓库、旧观察类型与提示词组装 | 不搬；World Seed 已有通用 ContextBuilder，CIF 只产生片段 |
| `src/cif/feedback.ts`、`sqlite-repository.ts`、`publisher.ts`、`*-worker.ts`、`*-publisher.ts` | 旧代码自行写 History、Evidence、内存窗口、数据库、Job；含型月剧情策略/旧事务与迁移 | 禁止直接复制整体；只复用经抽离的 owner 内纯校验/转换。否则会制造第二历史、第二写入者与旧 Runtime 依赖 |

## 4. 冻结最小外部边界（现有接口，不重复造轮子）

当前消费者真正需要的仅是模型中立的文本片段。R3.3 的 CIF 插件提供 `world.context-source.cognition.v1`，声明 actor scope，直接实现已有 `ContextSourceV1.read(query)`。这就是目前的公共读接口；**不向其他插件发布 IdentitySection、EpistemicStatus 或 CIF 存储结构。** 任何替代认知模型只要实现相同服务，即可被相同上下文构建器与 Pi provider 消费。

```mermaid
flowchart TD
    A[World profile 的初始档案] --> B[认知插件私有状态]
    B --> C[获权认知片段服务]
    C --> D[通用 ContextBuilder]
    D --> E[Agent Provider]
    B --> K[Kernel 持久化]
```

新认知插件通过已有 `DomainRegistry.register` 注册自身唯一 namespace（拟 `cognition`），初始 JSON 是经过校验的角色档案，`read()` 获取本域的独立快照；Kernel 已在 `seal` 将其与其它域一起初始化到 SQLite，无需新增表/仓库。相同 profile 重开读取原状态，不由插件自行覆盖。新组合与旧档不兼容须拒绝，严禁把现有存档迁移当作默认行为。先设定公开/私有分离：认知正文仅供可信当前 actor 决策使用；不公开全档 service、全局角色列表或 raw Kernel event；UI 只可使用独立公开投影。

片段映射：身份核心按 stable、长期命题/信念/关系按 long-term、当前相关回忆与即时状态按 dynamic；source 负责选择和重要性，builder 负责权限与预算。条目 ID/真实版本/正文参与确定性前缀；同一条目变化立即失效，不为缓存使用旧版本。角色源仅接受 scope=actor、精确匹配 actorId；社会模型可引用其他人物 ID，但仅使用当前角色已有判断。`ContextSourceV1` 仍是可信插件间契约，不是对任意调用者的身份认证，UI/模型不能取得 source 调用能力。

R3.3 不暴露任何对外写入接口。R3.5 再根据实际认知更新消费者设计通用提案边界，不能以任意 `setCif`、JSON patch 或模型工具写角色状态。写入须由认知 owner 的同步结算规则以及 Kernel.prepare/executePrepared 控制；跨域事务、证据授权与持久队列尚未有契约，若需扩展另行提出 ADR。模型只提交候选，不读取票据、内部状态或历史库。

## 5. R3.4/3.5 特别需要解决的事实缺口

目前 `talk.spoke` 事件保留 actor、player/reply、location、提交时 audience；这为对白证据提供初步授权材料。当前 `DialogueV1.history()` 删除 audience/地点且没有事实序列，不能作为可信长期记忆来源；`SceneV1.observe` 只提供同场有界对白，不能冒充历史证据。不能根据角色当前所在地推断过去可见性，也不能直接让 CIF 读取全局 History。

未来应由事实 owner/可信应用适配器产生获权证据引用（事实序列+接收者+允许内容），经现有或新获批服务消费。先提交事实，再以确定 ID 另事务追加证据；如中间崩溃，通过 durable cursor/幂等重试补偿（本轮未实现，不能承诺完整恢复）。不要为此让 Kernel 知道心理理论或让模型决定谁看见事实。私有认知事件若进入 Kernel 内部历史，玩家投影必须过滤；当前 `host.history()` 是可信 host 内部入口而非 UI API，不能将全量 log 直接暴露给未来浏览器。此类授权与恢复门需在首次动态写入前确定。

## 6. 后续验收（不提前宣称实现）

| 阶段 | 必须交付的行为证据 |
| --- | --- |
| R3.3 | 两个原创角色独立初始档案；拒绝非法/重复/无来源配置；SQLite 同 profile 重开、不同组合拒绝且原档未改；实际 Pi faux 收到对应角色认知片段；同一 builder 可冷换不同认知模型，省略时原规则对话仍可用；原核心锁通过 |
| R3.4 | 只有获得事件证据的角色形成记忆；证言不自动变知识；同证据重放不重复；主观记录与客观 history 分离，简单有界检索、逻辑时间和同档恢复；先解决证据入口/恢复门 |
| R3.5 | 即时状态、中速认识/解释、慢速身份分开；无获权依据、过期、重复、跨角色、非法更新拒绝；旧版本与理由保留；普通事件不修改核心身份；更新失败不影响已确认世界事实 |
| R3.6 | 真实可运行的长期对话连续性样例；两个角色对同一经历产生不同主观解释；替换/省略认知和记忆服务，不改 Kernel、其他插件；成本与人物真实性只作实际测量，不以自动化替代定性体验 |

R3.2 结论：当前 CIF 理论足以启动最小人格插件，不需要继续争论完整理论。当前工程不缺另一个框架或全局数据库；缺的是经过校验的认知数据、获权证据与可控更新策略。

## 7. R3.3 实现事实与延后原则（2026-12-06）

`src/plugins/character-cif/index.ts` 以 schemaVersion=1、角色数组、每角色独立资料标识及带版本条目实现上述私有状态。`sourceIds` 只能引用该角色配置中声明的人工基线或先前设定，不能冒充本会话证据；认识状态保留八种状态、置信度、反对来源，投影表达这是角色判断而非事实。Identity 必需且 stable，其余 long-term 且可按预算省略；所有条目仅向同 actor 投影，模型看不到来源清单、整个数据库或其他角色档案。未知、不在当前查询可见名单的角色或 public 查询拒绝。这是可信 owner 边界，非任意调用者认证或恶意插件隔离。当前没有认知更新 command/reducer，不能以聊天直接写人格；存档仍使用原组成精确 pin，不能在线换人格或直接加载不兼容旧档。

`src/worlds/cif-campus.ts` 为独立原创组合，人工准备同桌、班长及管理员三个基线，现有场景/对话/协调器保持不变；通过显式决策 provider 注入选择上下文版本。在真实 Pi faux 测试中，两名角色分别得到不同人格、相同会话的获权对白；实际 SQLite 读取/重开与无法改档证明独立持久化。完整门 34/34，未调用远端模型，尚不能断言角色自然度或长期演化。

未来初始化与生命周期设计已获用户方向确认，暂不写未验证的 API：

- `Character Initializer` 独立于 CIF 和 Agent Provider，消费 Lore、在时间点可用的资料、玩家开局条件、角色获权经历，生成初始档案候选。角色首次激活（不限首次见到玩家）时由生命周期协调触发；必须经认知 owner 校验与唯一权威提交，不能直接写 DB。初始化状态随角色持久化，重复激活/重试不重置已存在档案；失败保持未初始化，不伪造成功。R3.3 人工配置基线仅是首版持久能力验证，绝非已经实现延迟初始化或模型生成。
- `Character Lifecycle` 独立决定激活/休眠/再次激活；已初始化角色再次登场恢复原认知与已有记忆，按真实获权新经历补整合，不重建人格。与共享 initializer/Agent Provider 的绑定通过 actor 身份、授权输入与持久状态完成，不能仅依赖模型进程隔离。R4 具体实现范围与内容/时间点依赖届时领取。
- `Offscreen Simulation` / `World Director`（GM）在 R5 评估独立插件：按日程确定性推进、重要事件按需 Agent 决策、未确定间隔延迟补全候选；GM 仅协调登场、场景及事件，不拥有事实写权限或代替角色人格。后台补全不得倒填与既有确认历史/角色已知证据冲突的事实。角色 A 声称与 B 吃饭，History 只确认 A 说过；B 的记忆只能来自确认发生且其有途径知晓的事实/证言。说谎、误会与未知事实应区分；未确认的后台活动不能被当作事实。该设计不授权跨域原子性、隐式历史回填或新的持久任务机制，须在实际实现前验证并按需 ADR。

R4 已实现上述首次激活的原创校园切片。通过开局授权、绑定事实和逻辑时间筛选初始资料，由现有事件版 CIF 校验并持久化，已实际接续次日 L1/L2。场外激活由可信应用显式调用，后续 GM 调度可复用这一入口。见 [ADR-029](ADR-029-character-first-activation.md)。

## 8. R3.4 记忆分层与证据入口（2026-12-06）

R3.4.2 旧 v1 实现（保留兼容组合）：`memory` 域为每个明确配置 actor 保存 cursor 和 EpisodeMemory；程序按同地点且最多 6 个源事件的窗口规划（默认至少 3，或显式 flush/下一个已获权地点变化），保持原语句次序。48/48 本地门通过。

R3.4.2 修订 v2：用户确认日期是处理单位、条目是记忆单位、日记是聚合单位。通过 [ADR-003](ADR-003-daily-memory.md) 的逻辑日边界映射获权 Evidence，按角色批量生成一日独立记忆条目和摘要，来源验证、原子保存/游标、恢复及旧组合不变。无证据日不调用，超预算按序拆分；当前并非完整时间系统或真实远端记忆质量验收。

R3.4.3 基础检索：[ADR-004](ADR-004-memory-retrieval.md)。基于 actor 的获权独立 L1 与未整理 Evidence，明确日期概览才用日记；词项匹配、线索、重要性和逻辑日龄计算激活，近期 lane 独立、预算/去重后经动态 ContextSource 接入 Pi，57/57。向量/图谱、长期强化与遗忘后续独立安排；不使用机器时间或改写 CIF。

R3.5.1 L2 认知检定：[ADR-005](ADR-005-cognition-check.md)。对具体认知及版本的正反证据按语义组饱和，M/Q/N 评价后程序计算、门槛许可最小修订、源序列去重。修订后归档旧版本及证据，允许新的认知继续变化；保留原 CIF owner，Identity 不写。65/65，关系路径夹具与 Pi faux 已验，尚未验证真实模型的语义评分。

R3.5.2 L3 受限演化：[ADR-006](ADR-006-identity-check.md)。同 owner v3、以已提交 L2 作为背景（不重计其证据）、程序高门槛和多样/日期跨度、作者锚点、单项修订及独立审核，72/72；原角色 identity 不是可整体重写的文本。长期行为一致性待 R3.6。

R3.5.2 补充：[ADR-007](ADR-007-joint-identity-check.md)，v4 共享独立无状态检定数学插件，每次1–3条，逐项门槛和联合审核、全部批准才原子修订。75/75；旧 profile 保持。

R3.6 实验：[CIF 长期连续性与角色还原评估](R3_6_CIF_EVALUATION.md)。轻量30日全链通过；合法认知积累超过128个source片段阻断决策（P1）；当前即时情绪/目标/行为解释链尚缺明确接线，真实模型质量未验。77/77 含故障复现，不代表R3.6验收通过。

保留旧 L0 客观历史、L1 情节、L2 跨场景认知、L3 人格演化；工作记忆是当前获权信息的有界观察，不等同于完整 log。用户已确认在 L1 增加多粒度、线索触发、重要性/可提取性分离，以及独立 Retrieval/RAG、Activation、多样性重排序等可替换机制。L2/L3 更新 CIF 而非维护单独重复真相。R3.4.1 通过 [ADR-002](ADR-002-evidence-replay.md) 先实现对白获权证据、可重放 cursor、失败恢复；只保存听到的原话与 speaker、recipient、location、sourceSequence/type/commandId，不自动判断真实性、生成记忆、估算情绪或改变人格。未来 R3.4.2 建立角色独立 L1 和真实来源关联，R3.4.3 检索/激活/多样性，R3.4.4 多粒度回忆/遗忘与线索，R3.5 L2/L3。无需每句对白调用模型；未获得的信息不允许从全局事实或向量库为角色回溯。

## 9. CIF v0.4 运行视图（2026-12-16）

依据用户提供的 CIF v0.4 同步修订稿、创作指南 §6.2 及实例附录 B。采用人工筛选、按角色授权的结构化资料。仓库只带原创校园示例，不读取整份 Markdown 或原作语料。这里的 0.4 是人物规范版本，与插件实现的主版本独立。

### 启用与回退

- 首次登场示例见 [cif04-campus.ts](src/worlds/cif04-campus.ts)。在使用 characterActivationCampus 的应用入口，用相同的决策、解释、日记、评审和审核 provider 调用 `cif04Campus(decision, interpreter, generator, reviewer, auditor)`，再将返回值传给 `openPlayerWorld`。决策端需要消费 ContextV1，例如启用上下文的 piDecision。原 CLI 和 Rule 固定答复保持原行为。
- 其他世界完成组合后可调用 `withCif04(base, profiles)`。适用于支持这一配置的 character-cif 有界检索、事件及首次激活组合（v5、v6、v7）。未列入 profiles 的角色继续走原逻辑。新增配置由原有组合指纹保护，使用独立存档。回退时以原组合重开原档，不在两个组合间共用档案或自动迁移。
- 角色的原始 entries 继续存放可修订的 Identity、Epistemic、Belief 与 Social。L0 表示该角色获权的证据，客观 History 另由世界持有。L1 日记与检索路径不变。新配置只读，不在状态中另存人物副本。

### 编写与调用

在 [profile04.ts](src/plugins/character-cif/profile04.ts) 定义的 Cif04Profile 中，每名角色填写 actorId、references 和 social。所有可用信息必须由作者先按当前时间点和角色权限筛选，尤其要清理既有 entries 与旧 profile 中的重复透露。来源校验保证引用属于本角色，无法判断文字描述是否真实、是否暗含未来信息。

| 数据 | 处理方式 |
| --- | --- |
| references | 仅 use 为 actor 的条目进入组合。latent、pending、audit 在装配前排除。basis 为 inferred 的内容保留推断标记。sourceIds 必须来自角色基线 |
| preferences、knowledge、competence | 分别表达相对稳定的偏好、知识边界与能力条件。不能用来授权行动或保证成功 |
| expressive-style、event-response | 作为表达及情境评价参考，不要求逐步输出心理过程。首轮不启用逐字语料 |
| cues | 空数组表示常备候选，其余按本轮玩家输入或地点匹配，采用 NFKC 规范化后不区分大小写的子串匹配。每角色最多 32 条运行参考，每条至多 1000 字符。作为可省略动态片段，按预算取舍，不进入日记的认知材料 |
| social | entryId 引用原有 social 条目，facet 可选画像、主观解释、关系、他人视角推测、期待。每个维度可关联同一对象的不同条目。输出沿用当前文本及版本，跨日修订后无须重写配置 |
| recognition | known 允许按已认识的在场对象、对象名或提示词召回。topic-only 仅允许本轮话题命中配置线索。无标注时只按玩家对象或名字匹配。先筛选再排名，返回未授权候选会失败。该规则仅作用于 Social 召回，不负责匿名化场景可见 ID、其他观察或历史 |

未激活角色不会提前得到这些片段。此轮没有增加长期偏好修订策略、跨场景心理状态、动态身份识别或语料检索。若需持续更新，先确定状态归属、失效条件、读档与证据语义。真实人物表现仍待独立模型实验。

本地专项可运行 `node --test tests/cif04.test.ts tests/character-activation.test.ts`。覆盖模拟 Pi 实际输入、预算、角色隔离、非法配置、召回伪造、首次激活、关系修订、兼容替换与旧档保护。

## 10. 可选的当前角色状态（2026-12-16）

[ADR-038](ADR-038-character-state.md) 在第 9 节基础上接入单人和多人对白。角色状态可跨场景、跨日和重开继续生效。它只提供主观背景，不替代世界事实、CIF 认知演化、活动时钟和地点规则。

### 使用方式

对现有已注入供应方的程序入口，选用 [piCharacterDecision](src/plugins/decision-pi/index.ts)，再把最终的声明式对白组合传给 [withCharacterState](src/worlds/character-state.ts)。保留原模型绑定、记忆和审核配置。例如在已有应用装配函数中：

```ts
const decision = { module: piCharacterDecision(binding), config: modelConfig };
const campus = cif04Campus(decision, interpreter, generator, reviewer, auditor);
const world = withCharacterState(campus);
const game = await openPlayerWorld(world, newSavePath);
```

需要群聊中后说话者看到前面草拟的公开台词时，使用 `withCharacterState(withContinuousGroupDialogue(campus))`。独立决策供应方也可按 [CharacterReplyV1](src/sdk/services/character-state.ts) 返回候选，同时保留普通 DecisionV1。默认 CLI 不启用该组合。使用独立存档路径，退回旧组合时重开原档。

### 写入、读取与限度

每人七个可选项，各保留一个简短结论。attention 表示注意对象，emotion 表示情绪，need 表示当前需求压力，goal 表示目标，intention 表示意图，plan 表示未完成计划，body 表示主观身体感受。输出变化示例：

```json
{
  "emotion": { "text": "刚才有点不自在", "ttlSeconds": 600 },
  "plan": { "text": "看完手头这一章", "phase": "paused" }
}
```

未提及的项保持原时间，空对象不写入，null 清除。每项文字上限 240 个 UTF-16 代码单元。计划用 active 或 paused，可由后续决策恢复或清除。ttlSeconds 以提交后的游戏时间计算，未设时持续到主动更新。当前上下文只提供仍有效的项与经过时间，已过期项不再提供，后续同角色写入时清理。没有后台轮询或固定情绪分值。

声明式对白每位发言者在同一次决策中返回回复和状态变化。状态随对白、耗时一起提交，不能在多人草稿、公开对白、对外行动收据或 L1 证据里读取该字段。原始存档和内部事件日志含私有数据，仅限可信宿主读取。代码不能证明模型不会把隐私写进公开台词，真实模型的表达边界仍需评估。

首版不自动执行计划，不主动生成离场经历。导航邀请、纯等待及其余非对白动作不会创建心理变化。可通过 `node --test tests/character-state.test.ts` 复现离线验收。
