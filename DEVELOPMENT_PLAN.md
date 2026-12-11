# World Seed 开发计划

状态：唯一新项目任务台账（2026-12-05）。旧项目仅作为素材/规则研究参考，不是兼容门。每轮只领取一个工作包，先跑现有门，开展该范围内实现与真实验收；不得把文档或演示当成完成。

| ID | 状态 | 交付目标 | 复用优先与验收 |
| --- | --- | --- | --- |
| R0 | accepted | 最小核心、两套原创 profile、规则对话/移动/存档 CLI | Cordis + Node SQLite，已实际验证两世界、替换、不兼容保档、回滚与重开 |
| R1 | accepted | 架构冻结、可执行防漂移门 | 架构/插件/核心契约、核心锁、独立性验收，`npm.cmd test` 7/7 通过，未改生产源码 |
| R2 | verified | Agent provider 与角色输入/输出契约 | 本机 25/25（含真实 Pi faux、能力替换、存档）；独立安装尚待有包缓存/网络的环境补证，真实 API 另行授权；尚未 accepted |
| R3 | verified | CIF 和多层记忆（本地工程门） | 真实模型 A/B 因网络 DNS 阻塞，用户同意暂缓；不宣称真实人物质量 accepted |
| R4 | in_progress | 时间、身份/开局、Flag、世界内容、首次激活初始化 | R4.1.1 权威时钟与活动约束；内容驱动、不改核心；后续跨领域接线另设门 |
| R5 | planned | NPC 日程、自主活动、游戏通信、幕后模拟与世界导演 | 核验成熟调度/消息机制与原有实现；逻辑时间、持久任务、通信获权、断开/重开不重放；GM 仅协调、未确认陈述不当事实，见 CIF 适配计划 §7 |
| R6 | planned | 最小可玩第一版：表现适配、两个原创世界实跑 | 优先现有开源图形/对话表现；真实模型/Rule 与前端游玩、完整存档与错误恢复。型月/春物完整内容另做插件，不列入首版前置 |

## 每个工作包领取与验收

### R2 第一轮开工门（2026-12-05）

目标：先冻结 additive `world.agent.v1` 的有限观察/纯对白候选接口，验证无模型 provider 与兼容替代 provider 经 Cordis 装配，不改核心、不改变已有规则对话或存档。观察只包含自身批准的角色提示、当前可见场景/参与者、玩家公开对白及有界公开历史，不包含 DB、其他角色私有状态、密钥、工具或任意路径。输出单一纯文本发言候选，不产生事实或写入。取消、非法输入/结果应拒绝；无 provider 时不伪装生成。未接真实对话提交路径之前，不把 provider 成功当作游戏回合成功。

允许新增 `src/sdk/services/agent.ts`、`src/plugins/agent-rule/index.ts`、`tests/agent.test.ts`、`ADR-001-async-candidate-fence.md`，编辑本台账与 README。禁止锁定文件、现有 dialogue、Kernel、Host、存档、依赖、真实模型调用或权限变化。基线 `npm.cmd test` 7/7；最终新增独立 provider/错误/取消/观察限定测试和完整本地门。待审 Pi adapter 与异步提交机制单独验收。

源码核查（本机旧工程已安装包，只读参考，不作为新项目运行依赖）：`@earendil-works/pi-ai@0.84.1`（MIT）提供 `createModels` / `Models.completeSimple` / `fauxProvider`；实际无网络 faux probe 一次返回文本、stopReason=stop。`@earendil-works/pi-coding-agent@0.84.1`（MIT）提供 `createAgentSession` 与可禁用工具，但默认含工具、资源/凭据发现和 session 管理，首版单对白不需要这些。优先复用较窄的 pi-ai 显式 Models 运行时，避免隐藏凭据/文件发现、Agent 第二状态或工具执行。现有锁文件中该包依赖闭包94项（含4个嵌套项）；本轮不引入依赖，后续核验安装、license 闭包、实际 faux 和显式凭据/出站门后再接入。并非新项目已接 Pi。

2026-12-06 证据：`world.agent.v1` 的有限观察、纯对白候选及无模型 Rule provider 已实现。`npm.cmd test` 10/10 通过（零跳过），含独立 provider 替换、不影响现有对话/导航、输入形状与长度限制、取消/不可见角色拒绝、候选不写事实和原核心锁。R2 尚未完成实际异步提交、获权观察来源及 Pi 装配；[ADR-001](ADR-001-async-candidate-fence.md) 待用户明确批准通用提交围栏，批准前不修改冻结核心或将候选写成事实。不领取 R3。

### R2 第二轮开工门（2026-12-06）

用户已批准 ADR-001。基线本地 10/10。目标：通用事务外准备与原事务内提交；输入原 command 与独立候选，输出 receipt 或无写入拒绝；Kernel 唯一事实 owner，失败回滚，迟到则重新准备。允许修改 Kernel/Host、新增 prepared SDK 与测试、ADR/本台账和相关契约，验证后按 ADR 更新锁。禁止修改现有插件、profile、旧 SDK、数据库 schema、依赖、外部模型权限。验收完整本地门、真实 SQLite 延迟/取消/重放/回滚/重开及旧插件回归。R2 实际角色接线仍是后续子任务。

2026-12-06 实现证据：ADR-001 通用围栏已实现并重新冻结，`npm.cmd test` 14/14 通过，无跳过。四项新增测试覆盖原请求快照、同 ID 重放冲突、普通命令不能越权提交、真实 SQLite 等待期间同步移动、迟到/取消/关闭/跨实例拒绝、超时、同 owner 原子回滚与重试。未修改原插件、profile、旧 SDK 或 schema。R2 仍 in_progress；下一步将 Rule/替代 provider 接入真实对话结算与获权观察，再审查 Pi 安装及实际 faux。全局 revision 为保守围栏，不承诺独立多写者或持久异步任务。

### R2 第三轮开工门（2026-12-06）

用户批准能力声明与多角色协调。基线 14/14。新增独立 capability/decision/turn SDK、对话替代实现、V1 决策适配、协调插件、可信调用适配器、独立试玩 profile 与测试；只允许新增上述源码及编辑 CLI/权威文档。原 Kernel、Host、所有已冻结 SDK、原插件和原 profile、锁、依赖禁止修改；不迁移旧档。单角色是多角色顺序回合的特例，每角色独立观察与决策，已提交结果进入下一观察；每个行为独立事务，失败保留已完成行为，固定请求 ID 恢复重放。功能插件提供描述与自身结算，不给 Provider 命令名、提交句柄或数据库。采用 Cordis 显式服务注入，不另造插件注册表。测试实际 SQLite、多角色、独立能力/Provider 替换、不可见信息、迟到/错误/重放与旧门。Pi 与 CIF 不在本轮。

2026-12-06 证据：`npm.cmd test` 19/19 通过，无跳过。新增 agent-campus 独立 profile，CLI `group 内容`/`talk 角色 内容`，Rule 与替代 provider 实际提交；SQLite 重开、同 ID 重放、顺序观察、不可见角色/其他档案隔离、部分失败恢复、迟到拒绝、额外参数/未知能力拒绝及无 Agent 省略通过。同一通用 provider 及协调器源码在仅对白和新增挥手能力两组合实跑，通过新 owner 结算，未改 Kernel/Host/锁/旧插件或旧 profile。当前 V1 适配仅发言；通用决策接口仅支持受限字符串参数，名单明确且上限 8，尚无动态参与策略、沉默、跨域反馈或持久回合队列。R2 仍 in_progress，下一步 Pi 依赖/许可/安装及 faux 真实接线验收；完成 R2 后再领取 R3。

### R2 第四轮开工门（2026-12-06）

用户批准 Pi 决策接入；基线 19/19。固定 `@earendil-works/pi-ai@0.84.1`，先审核依赖许可与安装证据；只允许新增 `src/plugins/decision-pi/`、测试及显式外部依赖白名单、必要 package/lock、本文与 README/架构事实。Pi 实现 `world.decision.v1`，只消费授权观察和能力描述，输出经现有校验的纯候选，取消/超时/非正常停止/非法 JSON 拒绝，不写事实、不自动发现凭据/网络模型/工具或文件。真实 API 未授权；先以实际 Pi faux 实跑不改消费者的多角色回合、能力替换、异常和重放；Kernel/Host/既有 SDK/插件/profile/架构锁/存档禁止修改。安装或许可门无法完成须明确记录，不冒充完整发布验证。

2026-12-06 证据：固定 Pi AI 0.84.1（MIT），94 项依赖闭包的锁记录均有 integrity，声明许可分布 MIT 34、Apache-2.0 47、0BSD 1、BSD-3-Clause 11、ISC 1；已核对本机包版本与锁、无现有依赖版本或 integrity 冲突。仅 Pi 决策插件允许静态 import Pi SDK。离线 `npm install --package-lock-only` ENOTCACHED，遂从本机已安装的同版本发布包复制闭包至新项目 node_modules，旧工程仅作安装源，运行不引用其路径；据原锁闭包生成新锁（未自行改 registry/integrity）。`npm ls --all --omit=dev` 无 problems。`npm.cmd test` 25/25、零跳过，新增六项实际 Pi faux 测试：多角色提交+重开重放、非法结果拒绝+重试、非对白能力消费及隔离、独立功能 owner 结算、超时/取消/迟到、配置拒绝。无真实网络调用或密钥。可信绑定明确指定 provider/model/key；禁用 Pi auth context 的环境/文件探测，不发现模型，不给工具；不是任意 provider 的网络沙箱。真实远程接入需显式选择供应商/模型和授权。独立临时目录 `npm ci --offline --ignore-scripts --no-audit --no-fund` 到获取包阶段因 zod-to-json-schema 3.25.2 缓存缺失失败，清理出现 sandbox EPERM；未破坏工作目录。R2 本地行为 verified，未满足独立安装门、未 accepted。R3 仍 planned，下一步先明确安装门的补证安排或用户批准重排；不要求用户重复本地测试。

### R3.1 开工门（2026-12-06）

用户批准先开始上下文构建，按上一轮建议将 R2 独立安装补证集中至发布门，不将 R2 标为 accepted；R3.1 为唯一执行项。基线 25/25。输入为既有获权观察、行动描述与显式 Cordis 片段服务，输出有确定公共/角色稳定前缀与动态尾部的只读模型文本；来源 owner 声明可见范围、稳定性、版本、优先级与必需性，构建器不持久化或结算。公共/角色/动态独立字符预算（非精确 token），必需溢出拒绝，任选按优先级省略。新增 SDK `context.ts`、context-builder、静态上下文示例来源、测试；仅既有 Pi 插件内增加 opt-in 组合工厂，默认行为/身份不变；不修改 Kernel、Host、现有 SDK、Rule/协调器/领域插件、锁、存档或依赖。真实 Pi faux 捕获模型输入，验证共享前缀、动态变化、权限、更新、缺失/预算、来源及 provider 冷替换；不声称远端 KV 命中或真实 API 调用。后续 R3.2 审查 CIF，R3.3 持久认知，R3.4 主观记忆，R3.5 分层更新，R3.6 长期验收。

2026-12-06 R3.1 已通过本地验收，`npm.cmd test` 30/30，无失败、跳过。新增 5 项测试覆盖公共前缀跨角色一致/actor 私有隔离、动态输入不改变稳定前缀、revision 变化立即反映、确定性排序/预算、来源省略与替换、scope 拒绝/缺服务、实际 Pi faux 多角色请求及 Rule 冷组合、来源失败不调用模型或写事实。复用 Cordis 显式注入、旧观察规范化、Pi Models 请求链以及原事务；未新增依赖/状态库，不改架构锁。`context-world` 是公开规则样例，角色来源为测试 fixture，不冒充已实现 CIF；缓存仅具文本前缀证据，远端命中及精确 token 预算还未验证。R3 整体保持 in_progress，下一步 R3.2 审查已有 CIF-Framework 数据结构、理论更新机制、许可及可复用实现，不能直接假定旧工程契约可迁移。

### R3.2 开工门（2026-12-06）

用户确认接受现有 CIF 草案作为可替换首版人格模型。仅领取 CIF 理论及旧工程可复用实现审查、适配设计与最小边界冻结；基线 30/30。允许新增 `CIF_ADAPTATION_PLAN.md`、更新本台账/架构及 README 索引；禁止生产源码、旧工程、锁/依赖/存档/权限变化。审查准确版本与许可、上游数据结构、旧工程纯算法/耦合、当前 Kernel 与上下文服务是否足以承载最小认知、明确后续证据与验收；如需跨 owner 扩展另行 ADR。当前唯一生产读取边界复用 `ContextSourceV1`，未实现的更新接口不得当作现行 API。

2026-12-06 R3.2 审查完成：[CIF 适配计划](CIF_ADAPTATION_PLAN.md) 固定上游 HEAD、快照 hash、旧实现/许可证据、复用/拒绝清单、最小读取边界及 R3.3–R3.6 验收。确认上游仅规范草案，旧 SQLite/CIF feedback/worker 与旧 Runtime 耦合，不能整体迁移；初版可通过现有 DomainRegistry + ContextSource 实现私有持久认知，不新增公共 CIF 分类接口。后续证据投递、私有事件投影和恢复门须在动态写入之前通过。当前只改文档；`npm.cmd test` 30/30 本地通过，尚未实现 CIF 插件。R3 仍 in_progress，唯一下一领取项 R3.3 初始认知档案与持久上下文，不领取记忆或动态更新。

### R3.3 开工门（2026-12-06）

用户确认实现首版 CIF 初始档案。基线 30/30。只新增 `src/plugins/character-cif/`、独立原创 `src/worlds/cif-campus.ts` 与 `tests/cif.test.ts`，更新本台账/适配计划/架构/README；不修改 Kernel、Host、旧 SDK、其它插件、原 profile、锁、依赖、存档格式或权限。私有 owner `cognition` 使用 DomainRegistry 的初始 JSON/只读快照，严格验证角色、条目、种类、来源与版本；`world.context-source.cognition.v1` 只投影当前 actor 的 stable/long-term 片段，不直接写状态或暴露私档。真实 SQLite 重开、不同组合拒绝且原档不变、非法配置、角色隔离、真实 Pi faux 决策、替代/省略及全门验收。首次激活的模型初始化、幕后模拟、记忆更新与 GM 不在本轮，记录至后续安排；当前可信人工基线不是每次登场初始化。

2026-12-06 R3.3 本地验收完成：`npm.cmd test` 34/34，无失败/跳过。新增实际 SQLite 私有认知状态、重开与不兼容档字节不变、无写入口与读取副本、非法/重复/跨角色资料来源拒绝、实际 Pi faux 多角色上下文与原对话事实、替代认知 source/省略运行验证。未改已有生产源码或冻结文件。R3 保持 in_progress；R3.4 为下一领取项，先解决获权事实证据入口及可恢复幂等投递设计，再实现主观记忆。首次激活、再激活、幕后活动、World Director 的用户方向已记录于 [CIF 适配计划 §7](CIF_ADAPTATION_PLAN.md)，分别待 R4/R5，不提前实现或宣称动态人格已完成。

### R3.4.1 开工门（2026-12-06）

用户批准获权证据与可恢复投递，基线 34/34。仅新增 `ADR-002-evidence-replay.md`、`src/sdk/services/evidence.ts`、`src/plugins/evidence/`、`src/plugins/evidence-dialogue/`、可信 `src/adapters/evidence.ts`、独立 `src/worlds/evidence-campus.ts`、`tests/evidence.test.ts` 与权威文档。复用 Host 已有内部 history、prepare/executePrepared 与证据域原子提交；不新增全局订阅/后台队列或第二数据库，不修改 Kernel/Host/旧插件/旧 SDK/原 profile/锁/依赖/事件语义/存档格式。只接入已确认且具有提交时 audience 的 `talk.spoke`；按原序列处理、显式 owner projector、记录语句而非确认陈述内容、确定 ID、证据与 cursor 同事务。适配器在独立组合启动及回合结算后显式补投，失败保留已提交世界事实，恢复必须同 profile 读原档；测试跨地点/未知权限、抗重复、故障/重开、普通命令拒绝、无证据插件仍可游戏、替换 projector。R3.4.2 L1 情节记忆、3.4.3 检索/激活/多样性、3.4.4 多粒度/遗忘与线索回忆，R3.5 L2/L3；暂不实现这些后续行为。

2026-12-06 R3.4.1 本地验收完成：ADR-002 已记录，`npm.cmd test` 38/38，无失败/跳过。两类语句按提交时 audience 分配而非当前所在，来源 sequence/commandId/type 与独立 recipient+slot 确定 ID；真实 SQLite 分批、提交后断开重开补投、重复不写、失败不跳过、普通命令/外部候选拒绝、替代 projector 及省略通过。默认有限批次 128，报告剩余数量/失败；只有使用 `openEvidenceWorld` 与 `runEvidenceTurn` 或显式 `catchUpEvidence` 的可信应用组合会处理，原 CLI 不改，不承诺自动全局后台投递。现阶段仅 `talk.spoke`，内部派生 log 不可直接展示。无新增依赖或底座修改；R3 仍 in_progress，下一领取项 R3.4.2 角色私有 L1 情节记忆与证据引用。

### R3.4.2 前置小包：模型错误与有限重试（2026-12-06）

用户确认简化方案：接收 API/SDK 已给出的错误码，补充空回复、截断、格式/结构错误，有限重试；不建模型调度平台。基线 38/38。仅新增 `src/sdk/services/model-error.ts`、`src/plugins/model-retry/`、`tests/model-error.test.ts`、修改现有 `decision-pi` 的请求错误处理和显式 opt-in retry 组合及相关文档。复用固定 Pi AI、原请求总截止时间、取消和 ADR-001 围栏；底层 SDK `maxRetries:0`，单一可选 retry 服务负责上限与等待。原 Pi 默认不自动重试，旧代码接口/错误行为兼容，新增空回复及供应商可识别错误；领域校验失败不自动重试。无真实 API、无新依赖、无 Kernel/Host/冻结 SDK/存档/其它插件修改。实际 faux 验证重试次数、取消、耗尽、限额/认证不重试、非法输出以及无世界写入；后续 L1 可复用，不提前实现记忆层。

2026-12-06 本地验收完成：`npm.cmd test` 43/43、零失败/跳过。新增 5 项验证错误码保留/敏感正文不外露、Pi faux 503/明确限流/空回/JSON 重试并一次结算、额度/认证/含义不明 429/领域拒绝/耗尽无写入、取消等待/总截止时间、默认不重试与显式依赖。Pi 0.84.1 本地源码 `utils/error-body.js` 与 `types.d.ts` 表明 SDK 可能将 HTTP 错误压成 AssistantMessage.errorMessage，不能保证原始 code 存在；仅提取数值状态与已知字段/有限格式，未知安全失败，不转发原正文。已核查 Pi `retryAssistantCall` 只处理 AssistantMessage 的 provider error，不覆盖本地 JSON/空输出；保留 Pi 底层 maxRetries=0，轻量 opt-in 服务统一两类重试，默认 1、上限 2、指数等待，API 不接通不需凭据。没有 scheduler、持久任务、自动供应商切换或全局日志。参考官方 [Gemini 错误](https://aistudio.google.com/docs/api-errors)、[Google Cloud 重试](https://cloud.google.com/vertex-ai/generative-ai/docs/model-reference/api-errors)、[OpenAI SDK](https://github.com/openai/openai-node)、[AI SDK 结构错误](https://ai-sdk.dev/docs/reference/ai-sdk-errors/ai-no-object-generated-error)。R3 仍 in_progress，下一领取项 R3.4.2 L1 情节记忆与来源验证；本轮没有提前编写 L1。

### R3.4.2 开工门（2026-12-06）

用户批准 L1 实现，基线 43/43。新增 `src/sdk/services/memory.ts`、独立 `src/plugins/memory/`、`src/adapters/memory.ts`、`src/worlds/memory-campus.ts`、`tests/memory.test.ts`；在原 Pi 插件包内抽取共同 JSON 调用并增加独立 `memory-generator` factory（复用已核验 Pi 0.84.1 与 model-retry），保持既有决策行为。每角色独立 cursor，程序按同地点有界证据窗口/阈值或显式场景结束触发，单次模型判断 remember 或 skip 并生成主观候选；原始证据引用由程序校验，关键引文必须来自原话，L1 不认定证言真假、不改 CIF。既有 prepared-only 围栏校验证据范围与 cursor，成功记忆/skip 同事务推进；失败、取消、迟到不推进，原证据和事实不丢；同 ID/同窗幂等。仅可信应用显式启动/回合后处理，无独立持久 worker；默认阈值 3 个源事件、每窗最多 6，按 profile 配置；CIF 通过原 actor context source 显式读取当前快照，非历史心理快照。禁止 Kernel/Host/锁/旧 SDK/证据 owner/原 profile/依赖/存档格式变化；不实现检索、遗忘或 L2/L3。真实 Pi faux 及 SQLite 验证。

2026-12-06 R3.4.2 本地验收完成：`npm.cmd test` 48/48、零失败/跳过。新增 5 项实际 Pi faux 主观记忆/skip 独立认知、阈值、真实跨角色证据及虚构引文拒绝、错误恢复/SQLite 重开、显式 flush/迟到拒绝/省略、复用格式重试与额度错误测试。Memory 保存独立 cursor 与主观摘要/解释/情绪/线索/重要性/来源 ID/关键原话，证据完整保留，记忆及 skip 游标一次事务提交；模型不生成 actor/id/version。Pi transport 抽取同包 `json-call.ts`，原决策接口及测试保持不变；无新依赖、底座或已有证据/CIF 插件改动。当前每次补整合每角色最多一窗，显式 `flush=true` 是可信应用场景结束接口，尚未自动接入未来场景生命周期；失败未存任务草案，后续可能重新规划同起点更多已获权证据；不能声称持久任务队列或模型输出自然度已经验证。R3 仍 in_progress，下一领取 R3.4.3 检索、激活与去重。

### R3.4.2 修订：日级 L1（2026-12-06 / in_progress）

用户批准以日期为处理单位、条目为记忆单位、日记为聚合单位，替代窗口方案。基线 48/48。先接最小世界逻辑日边界（显式推进，不实现 R4 完整历法），由可信应用从已提交序列映射日期，证据补投完整后才整理闭合日期；独立 v2 服务和 profile，旧 v1 组合保留，拒绝不兼容旧档。输入角色当日获权 Evidence 和当前 CIF，输出细粒度条目、来源和日记；原子提交每日结果，失败保持原游标。允许新增 clock/daily-memory SDK、插件、适配器、profile、测试及 ADR；Pi 同包新增生成器，沿用传输。禁止 Kernel/Host、锁、旧 SDK/插件、依赖、旧档、旧工程、网络实际调用、检索/激活和完整 R4 历法。验收跨地点、日期、无证据、跨日恢复、来源、分批、独立替换/省略、Pi faux 和完整门。

本地实现与验收（verified）：[ADR-003](ADR-003-daily-memory.md)。新增可替换日级时钟/记忆 owner、Pi v2 生成器与独立 `daily-memory-campus`，保留旧 profile 与旧 memory v1。日期来自已提交边界，等待证据补齐；每条独立 ID、重要性、情绪、线索及证据引用，日记为聚合，单次提交整日；失败留原证据与日期游标。普通日一次模型调用/活跃角色，超预算分批且同日原子聚合；无证据不调用。新增真实 Pi faux、SQLite 重开、补投完整性、跨日隔离、替代 provider、超预算分批、越权引用、迟到拒绝、空记忆与省略测试。尚未接完整历法、当日证据/条目检索、持久后台任务及真实远端模型。当前 `npm.cmd test` 52/52、零失败/跳过，含 TypeScript 和原架构锁，R3 仍 in_progress；下一项 R3.4.3。

### R3.4.3 开工门（2026-12-06 / in_progress）

用户授权基础检索与激活，基线 52/52。复用日级 L1、Evidence、ContextSource/Cordis 与 Pi；无需新数据库、embedding 或模型调用。新增可替换同步候选源（按已获权文档提供 ID/相关度）、独立激活/预算、动态上下文源和独立 profile；按角色隔离、日期过滤、细粒度为默认、明确日期概览才用日记；未整理 Evidence 通过 memory owner 的可选增量只读 port 保留，日期未确定时不冒充当日；补投延迟不跨 actor。允许新增 SDK/retrieval、候选和激活插件、profile、测试、ADR/文档，修改 daily-memory factory 增加 opt-in 只读 port（旧 profile 等值）；不改 Kernel/Host/锁、既有 SDK、旧存档/事件、依赖、不接外部模型/向量/图谱或 L2/L3。检索全程只读、未知 ID 拒绝、命中可审计、失败不泄露内容。验证真实 Pi faux 决策上下文、多个日期、跨角色、失败、SQLite 重开、替换/省略和完整门。

R3.4.3 本地 verified：[ADR-004](ADR-004-memory-retrieval.md)。新增 lexical 候选、独立激活/预算与动态 ContextSource；日级 store opt-in pending port、独立 recall-campus。无新增依赖或远端模型请求；旧 profile/锁保持。全门 `npm.cmd test` 57/57（无失败/跳过），含真实 Pi faux 决策输入及提交、SQLite 重开、日期及角色隔离、旧线索、近期 lane、预算/去重、非法候选拒绝、兼容 provider 替换及省略。下一项 R3.4.4 多粒度回忆/可提取性与遗忘（需先确定范围）；向量、图谱、真实语义质量与规模性能待单独决策，不提前计入通过。

### R3.5.1 开工门（2026-12-06 / in_progress）

用户确认暂缓 R3.4.4 遗忘/强化，实施 L2 Cognition Check，并验证不同相处路径能产生喜欢而非固定好感奖励。基线 57/57。复用 cognition 唯一 owner、日级 L1、获权 Evidence、prepared 及 Pi；新增独立 v2 cognition 组合、评价/修订候选服务与应用适配器。每项已配置非 identity 认知使用固定语义组的饱和上限、M/Q/N 评分、来源序列去重、正反净动摇与门槛；跨修订保留组累计、历史证据和旧版本，当前检定重新开始。达到门槛才请求最小修订；知识新增仅归因可核对原话，不认定陈述为事实。证据评估、检定、修订和日期游标一次原子提交，失败保留原认知。用户允许新增 SDK/插件同包 owner/provider、profile/adapter/tests 及 ADR；禁止旧组合、Kernel/Host/锁、依赖、已有 SDK/事件/旧档改变，L3 不写。通过多日情感路径、重复饱和、反向证据、低门槛事实、核心不变、真实 Pi faux 决策、SQLite 恢复与错误门验收。

本轮实施（verified）：[ADR-005](ADR-005-cognition-check.md)，独立同 owner cognition v2、Pi 评价/修订、日级闭环。开工后发现永久组饱和会封死后续版本，故最终按认知版本及方向计算，历史分组快照、证据与版本全部保留，旧来源不能重计；未完成修订时不重置。添加日期范围 helper 的 additive export 以直接复用既有获权投递边界，不修改旧行为。数学不可达阈值拒绝装配。三种阶段式喜欢路径、单组饱和、反证、拒绝强制喜欢、连续版本、独立 belief/knowledge、L1 省略/原证据、SQLite 恢复、无越权写、迟到与实际 Pi faux 后续决策接入均有测试。`npm.cmd test` 65/65、零失败/跳过，含 TypeScript 和原架构锁。真实模型表现、极端预算、长期正反平衡与 L3 待后续；R3.5.1 不等于整段 R3.5 accepted。下一项 R3.5.2 L3 受限演化及长期连续性评估，实施前明确边界。

### R3.5.2 开工门（2026-12-06 / in_progress）

用户批准 L3 高门槛、多样证据、最小修订、连续性审核与历史追溯。基线 65/65。复用同一 cognition owner、L2 饱和公式/版本/日游标和 prepared；新增 opt-in v3 profile、v2 评价契约/独立审核服务，日级评估一次同时对直接挑战 Identity 的 Evidence 或关联既有 L2 修订提出 L3 影响，普通日无额外人格模型调用。只有高阈值、正反净压力、多组、多日跨度同时通过才允许最多一条 Identity 修订，作者明确可变项及必须保留的锚点；独立 reviewer 审核必要、证据、连续、最小并绑定 exact 文本/版本，拒绝则保留原人格及累计。保存原版本/依据/审核、同事务提交，原始证据禁止重复计分，L2 修订仅上下文不重复计分。允许新 SDK/同包 owner/provider/profile/adapter/tests/ADR，原 v1/v2 profile 保持；禁止 Kernel/Host/锁、旧契约、依赖、真实 API、跨 owner 写入、未授权人格条目。验收长期普通/单组、充分多样经历、审核拒绝/锚点、L2 兼容、实际 Pi faux 后续决策、SQLite 重开/迟到/来源隔离。

R3.5.2 本地 verified：[ADR-006](ADR-006-identity-check.md)。同一 owner v3 复用原检定，新增分组/日期/跨度硬门、锚点、最多单项、独立四项连续性审核，真实 SQLite 回放及 Pi faux 决策接线；旧 profile 不变，无新依赖、网络或底座修改。全门 `npm.cmd test` 72/72 无失败/跳过；原65项回归与新增7项身份测试通过。普通感情/重复互动只改变 L2、单日高分仍拒绝、4组/4日/7天与核心价值6日/14天均有正例。实际模型长期连续性、真实远程费用及极端上下文未验，下一项 R3.6 长期认知与行为一致性验收。

### R3.5.2 补充：独立检定计算与联合 Identity 修订（in_progress）

用户批准将计算抽为无状态可替换插件，并将每日 Identity 上限设为 profile 可配1–3（默认3），每条独立过原门槛、联合审查、全通过才同一事务提交。新增 versioned math/批量契约、v4 cognition 冷组合、provider、adapter 和测试；旧 v1–v3 profile/存档/接口保持，禁止 Kernel/Host/架构锁/依赖及未授权门槛变化。独立计算只收数值，不拥有角色、数据库或写权；owner 仍校验授权、去重、时间、多样性、锚点及结算。验收计算等价/替换/省略、1/2/3/超限、各自门槛、联合通过/否决/绑定、SQLite 恢复、Pi faux 和全门。

补充包本地 verified：[ADR-007](ADR-007-joint-identity-check.md)。独立 math v1、v4 owner L2/L3 共用、默认3可配1–3、单次联合提案/独立审核与原子批准，旧组合不变。75/75（零失败/跳过；原72项、新增3项），等价替换、4选1/2/3、L2/L3、Pi faux、SQLite、联合否决/错绑定、非法上限与缺依赖均通过；下一项 R3.6 长期认知行为验收。

### R3.6 开工门（2026-12-06 / in_progress）

用户明确要求全面测试与人物还原/行为解释评估，暂不新增生产机制。基线 75/75。允许新增独立测试夹具、实验报告及本台账/索引；不改生产源码、SDK、配置默认组合、锁、依赖、旧档或真实 API。先验证 v4 CIF 的多日组合、相同情境差异、L1 跨日/隔离、L2/L3 新版本进入真实 Pi faux 输入、SQLite 重开、同请求重放、预算/长知识量。区分确定性候选的反事实接线验证和真实模型的语义/人格质量；无可用真实绑定则不得宣称真实质量通过。发现工程缺口记录复现与后续修复建议，不自行扩包。

R3.6 实验（blocked）：[R3.6 CIF 评估](R3_6_CIF_EVALUATION.md)。`npm.cmd test` 77/77（基线75，新增30逻辑日真实SQLite/v4/上下文条件 faux 联通与独立压力诊断；无失败/跳过）。真实旧记忆召回、L2/L3版本、角色隔离、重开与重放通过；非同义 lexical 查询漏召回；现仅说话。P1 可重复：每天32条独立获权陈述，4日新增128加已有条目，认知 source>128 触发 `context_source_invalid`，实际回合拒绝且不调用模型/无写入；诊断测试绿不等于产品绿。影响长期正常交互。解除：用户授权有界角色认知投影/筛选修复及原场景成功回归；真实模型心理行为科学性未验，当前无有效模型绑定，另行安排。未改生产源码、原锁或依赖，不提前领取 R4。

### R3.6.1 开工门（2026-12-06 / in_progress）

用户授权独立认知检索及有界投影。只读当前 actor 的 L2/L3；全部 Identity 仍必需，其他认知择优，空查询优先信念和社会认知；不改变 L0/L1、检定、存储或世界事实。新增 `src/sdk/services/cognition-retrieval.ts`、`src/plugins/cognition-retrieval/`、v5 opt-in CIF factory 与新 profile、测试及 ADR/索引；候选 provider 只返回 scoped ID 与分数，owner 验证并重读原条目，非法结果拒绝无写入。旧 v4 组合严格保留，精确 pin 不允许混用，无迁移。禁止 Kernel/Host/锁/已有 SDK、依赖、真实 API、旧档及协议指令改造。验收旧77项、同一压力场景成功、相关旧条目、隐私、重开、替换/缺依赖/省略和错误路径。

R3.6.1 本地 verified：[ADR-008](ADR-008-cognition-retrieval.md)。新增独立 lexical 认知排序、v5 有界投影及 `boundedCognitionCampus`；8日×32条报告压力、旧认知线索、角色隔离、身份不变、实际 Pi faux 回合及 SQLite 重开、兼容替换/非法 ID/缺依赖均通过；全门79/79，原锁不变。P1 在新 profile 解除，旧 v4 历史诊断仍保留；真实模型质量及语义召回仍待验。

### R3.6.2 前置实验（in_progress）

用户要求先比较是否需要运行提示词，不预先实现端口。允许新增 `src/experiments/cognition-ab.ts`、独立测试、空本地密钥模板及实验说明；禁止生产插件、SDK、锁、依赖、存档修改。本轮只准备 DeepSeek 官方 Flash A/B 实验与离线测试，真实网络请求和费用待用户填好密钥后另行启动。3角色×5场景×2次×2组=60次，固定输入与采样、盲评、记录使用量，失败停止、不得自动重试。正式协议端口待实验结果决定。

实验准备见 [CIF A/B 预实验](COGNITION_AB_EXPERIMENT.md)。离线准备 verified：完整门81/81，最终类型检查、dry run 60次计划及两项相关测试通过；实际模型实验 blocked，等待本地密钥及用户启动授权。未发送请求或修改生产文件，下一步真实对照实验及盲评。

实际实验尝试第1次即 DNS ENOTFOUND，0有效响应，停止；用户撤销密钥并同意暂缓，未引入认知运行协议。

### R4.1.1 开工门（2026-12-06 / in_progress）

用户授权时间系统通用规则。先做单 owner 时钟、日历、单个活动结束边界、显式等待与对白时长策略；活动与对白重叠只消耗剩余时间，返回边界及未消耗时长，不把未发生内容写作事实。事件 `clock.day-ended` 原样兼容，跨日顺序与 SQLite 重开验证。允许新增 `src/sdk/services/world-clock.ts`、`src/plugins/world-clock/`、`src/plugins/speech-duration/`、`src/worlds/timed-campus.ts`、测试、ADR及文档。仅新 profile 替换旧 day-clock；保持 Kernel/Host/旧 SDK/旧组合/锁/依赖。R4.1.2 实际移动与对白 owner 跨域结算需独立 ADR，现阶段显式计时命令不是已提交对话或地点变更，不宣称自动接线。基线81项、日历/边界/复用/错误/重开及 CIF 闭合日联通全门。

R4.1.1 本地 verified：[ADR-009](ADR-009-world-clock.md)。`npm.cmd test` 85/85，零跳过/失败；真实 SQLite 活动中重开、重复命令、超时截断、闰日跨多个午夜、旧 CIF adapter 消费闭合日、非法输入/独立策略替换/缺依赖/省略及原81项回归通过。原锁及依赖不变；下一项 R4.1.2 真实移动/对白与计时协调，必须先冻结跨域恢复协议，禁止将手动计时命令当作实际行动接线。

R4.1.1 参数补充（verified）：用户指定日语语速参考。仅 `timed-campus.ts` 新增可选日语 profile factory（300有效字符/分钟的工程近似），保留旧组合和策略算法；`npm.cmd test` 86/86。R4.1.2 blocked：待用户决定 [ADR-010](ADR-010-timed-action-settlement.md) 通用跨域原子结算或应用层恢复协议，未改核心、Host、锁或旧 SDK。

### R4.1.2-A 开工门（2026-12-06 / in_progress）

用户批准 ADR-010 通用跨域事务。仅修改 `src/kernel/kernel.ts`、`src/host/boot.ts`、新增 `src/sdk/services/atomic-group.ts`、`tests/atomic-group.test.ts`，按批准更新锁和契约文档。复用原 SQLite 表、事务、注册 owner、prepared 围栏和收据；新增有界有序同 revision 组票据，拒绝跨 owner 事件/重复 owner、失效票据；全部写入或回滚。保持旧 API/保存格式/组合、所有业务插件、依赖不变。基线86/86；验收真实 SQLite、失败、重开、重复、旧接口、边界/锁及完整门。业务移动/对白联通属于随后 R4.1.2-B。

R4.1.2-A 本地 verified（2026-12-06）：`npm.cmd test` 90/90，零失败/跳过；新增4项实际 SQLite 有序跨域事务、第二 owner 失败/越权全部回滚、失效票据及重复/重开、子进程在第二 reducer 中直接退出后的恢复、原导航与时钟不改源码参与。锁仅按 ADR-010 更新 Kernel/Host 加新 SDK 哈希；旧表结构、旧 API、旧组合及依赖不变。下一领取 R4.1.2-B 实际移动/对白时间接线，尚未实现完整活动协调；未进行物理断电或多进程写入验收。

### R4.1.2-B1 开工门（2026-12-07 / in_progress）

用户批准调整顺序：B1 类型化决策服务 → B2 玩家行动解释及确认 → B3 实际计时行动。B1 只新增 `src/sdk/services/typed-decision.ts`、`src/plugins/typed-decision-jev/`、`src/plugins/typed-decision-mock/`、`tests/typed-decision.test.ts`、ADR及台账/接口/README。只读批量 Choice/Boolean/Score，严格校验输入及输出、显式供应商/key、固定 endpoint、有限超时、取消/卸载、无自动重试、无状态/写权；程序或领域消费者决定政策。基线90/90，模拟 HTTP 与真实 Cordis 装配验证替换/升级/缺依赖/省略，报告真实 API 未验。禁止 Kernel/Host/锁/原 SDK/业务插件/旧组合/依赖/存档修改；不发送真实计费请求。B2/B3 不提前领取。

R4.1.2-B1 本地 verified（2026-12-07）：[ADR-011](ADR-011-typed-decision.md)，`npm.cmd test` 95/95，零失败/跳过。新增5组无网络测试（两供应商 wire、三类型/批次、非法输入输出、错误/超时/取消/卸载、替换及可选省略），原90项与核心锁通过。真实 API 适配器尚未联机验收；Jev pilot 仅为独立语义实验，不是此 adapter 的实际运行证据。下一领取 B2：独立玩家行动解释及玩家确认；先确定确认状态、失效及领域结算边界，暂不改 CIF 或接 Laya。

### R4.1.2-B2 开工门（2026-12-07 / in_progress）

用户批准行动解释及确认。新增 `src/sdk/services/player-action.ts`、`src/plugins/player-action-interpreter/`、可信 `src/adapters/player-action.ts`、`src/worlds/interpreted-campus.ts`、独立测试及 ADR/文档。仅向 typed provider 发送当前公开位置/出口/在场角色/有限玩家可见对白；单次批量分别判断原话可作为对白、行动及适用性、目的地/同行对象，模糊或不支持的复合行为澄清；已知时长由程序提取。模型无提交权，玩家确认绑定会话、revision、原候选及期限；取消、过期、重开、迟到无事实写入。显式结构化移动/等待无需模型，确认只向可信应用交付候选，B3 才消费并结算时空或 NPC 接受同行；普通对白原样可交给原有路径，不在 B2 自动写世界。基线95/95；真实 Cordis/mock、实际 SQLite revision、替换/省略/失败/重开测试。禁止 Kernel/Host/锁/旧 SDK/旧组合/依赖/存档格式修改，真实 API、前端、计时移动及 CIF 接线另行处理。

R4.1.2-B2 本地 verified（2026-12-07）：[ADR-012](ADR-012-player-action.md)，`npm.cmd test` 100/100，零失败/跳过。5组新增测试（公开上下文及对白并存、未知地点/同行/显式等待、确认一次性与防篡改/过期/revision/重开、迟到/替换、失败与省略），原95项和架构锁通过。只读确认/取消返回候选，不形成世界事实；当前等待限明确阿拉伯数字和单位，混合叙述不提取自由文本，未接真实模型或玩家 UI。下一领取 B3：绑定同会话真实授权、导航/时钟/对白 owner 原子结算，NPC 同行独立处理。

### R4.1.2-B3 开工门（2026-12-07 / implemented）

用户确认同行拒绝后留在原地，不自动独行。按 ADR-010/012 复用现有 group、prepared、CIF 决策和对白证据，新增 opt-in 定时导航、时钟及对白组合与可信 session 结算适配；出发/到达分别原子提交，路途中仅同行者可见，普通对话/邀请先在出发地结算，拒绝只结算对白与时间。活动/午夜超长对白拒绝、无事实写入；玩家重新选择继续活动或短对白。单次对白仅一位实际回应者，其余同场角色为听众，避免重复玩家话语；多回应者批量与无对白邀请证据另设门。允许新增 `src/sdk/services/timed-action.ts`、`src/plugins/navigation/timed.ts`、`src/plugins/dialogue-agent/index.ts` 与 `src/plugins/world-clock/index.ts` additive factory（共享已有规则）、`src/plugins/decision-v1-adapter/index.ts` 独立 Rule 邀请替代、`src/adapters/timed-action.ts`、`src/worlds/settled-campus.ts`、测试及 ADR/台账/README/插件索引。不改 Kernel/Host/锁定 SDK/旧 profile、依赖、旧存档、证据语义或模型网络。验收真实 SQLite/原子回滚/重开、拒绝/接受、到达/计时/午夜、迟到与重复确认、实际 Pi faux 与旧100项回归。

B3 首片本地验证（2026-12-07）：[ADR-013](ADR-013-timed-player-actions.md)。`npm.cmd test` 108/108，零失败/跳过；新增8项实际行为测试：独立拒绝/接受及真实 Pi faux/CIF、出发/旅途/到达、SQLite 重开、边界与日结束顺序、原 `talk.spoke` 获权证据、取消/重复/迟到围栏、后续 owner 失败与估算不一致回滚、阻止旧单域对话路径绕过计时。与 B2 源码压缩包逐文件哈希比对，只有本包白名单文件有变化；核心锁原样通过。B3 保持 implemented，未提前关闭 ADR-010 的多 NPC 回应与不含对白的邀请语义/证据验收；下一轮仍领取 B3 补充门，禁止通过重复 player-speech 或虚构引文绕过。未调用真实 API，未接 UI/自主日程，旧组合不变。

### B3 补充门（2026-12-07 / implemented）

范围：显式回应者名单、同一 revision 多角色独立候选、单次对白 owner 提交、逐条实际发言事件与唯一计时、真实受众证据、非对白邀请的独立事实和真实 NPC 回复。旧 `talk.spoke` 与旧组合不变；新版额外事件与只读逐条记录接口。现行 EvidenceV1 只允许 utterance，非语言事实不得伪装为引文；其进入 L0 的通用 action 契约另需明确版本化，不能宣称已支持。允许 dialogue-agent/evidence-dialogue、timed-action adapter、settled-campus 新组合、additive SDK、专项测试和 ADR/文档；不改 Kernel/Host/锁、已有 SDK、CIF/记忆算法、依赖或真实 API。验收原108项、多人一次输入及独立来源/计时、非对白邀请拒绝/接受、rollback/reopen/迟到。

本地证据：[ADR-014](ADR-014-group-timed-dialogue.md)。`npm.cmd test` 114/114，0失败/跳过；6个新增用例含多人精确计时/L0/SQLite重开、第二NPC失败与时间边界/非法名单、迟到、非对白拒绝/接受及获权上下文、真实 Pi faux 独立角色输入及日级 L1。保留 B3 implemented：下一门是非语言经历的版本化 L0 与下游消费，不可把 action 当 utterance。未接 UI 或真实 API，旧组合、锁与依赖不变。

### B3 通用 L0 门（2026-12-07 / verified）

用户批准通用原始事件记录与架构职责审计。新 `world.evidence.v2` 冷替换同一 evidence owner，按事件来源序号单次归档原始 payload、类型、逻辑时间、地点、参与者、获权角色；领域 metadata projector 由 profile 绑定，时间由 clock 的已提交事件投影提供，L0 不依据事件类型写业务分支。旧 V1 原样保留；新版从同一档案导出只含真实发言的兼容读接口，旧记忆/CIF 不得把行动伪装为发言。先验证对白、邀请、移动和未知第三领域的独立接入，失败/重试/重开/私有权限及原114项。范围：新增 versioned SDK、evidence owner 和领域 projector、时间投影、可信 evidence adapter、新 profile、测试、ADR 和架构审计；禁止 Kernel/Host/锁/旧 SDK、旧 profile、依赖和真实 API 变更。通用行动进入旧 L1/CIF 需独立 consumer 契约，不能默认为旧版本已消费。

本地证据：[ADR-015](ADR-015-generic-event-evidence.md) · [架构审计](R4_ARCHITECTURE_AUDIT.md)。`npm.cmd test` 120/120、0失败/跳过。新增6个用例覆盖唯一客观事件、跨午夜延迟归档、来源 payload 原样、获权与原 V1 兼容、SQLite重开、未知 gift 域与通用 metadata 直接接入、错误/重试/省略/缺依赖、时钟投影不一致拒绝、旧日级L1实际接线。旧V1与新版兼容投影分离，后者无状态 owner；无核心、锁、旧接口或依赖修改。B3 通用记录门 verified，整体仍 implemented：下一领取通用事件的 L1/检索/CIF 消费；审计另外记录时钟 travel-prefix 耦合、玩家行动固定枚举等后续缺口。未接真实API/UI。

### B3 通用证据消费者门（2026-12-07 / verified）

用户批准先改 L1、检索、L2/L3 输入。新版本消费 `EvidenceV2` 的实际事件；按闭合日和原受众读取，L1及认知引用统一原事件 ID；知识的逐字引用必须经独立领域发言投影验证，非对白 payload 不可冒充原话。复用现有 L1 owner、检索排序、认知检定数学、L3审核与原子提交，不修改门槛或人格规则。新增 versioned SDK、quote 只读投影、daily-memory/recall/cognition factory、可信适配器、Pi provider 版本、显式 profile、专项测试和文档；禁止 Kernel/Host/锁、原接口、旧 profile、依赖、真实API及时间/行动解释器改造。验收任意事件源、L1/检索/L2/L3、引文拒绝、去重、权限、跨日与恢复、原120项。

本地证据：[ADR-016](ADR-016-generic-event-consumers.md)。`npm.cmd test` 124/124，0失败/跳过；4个新增用例：任意新域的已提交非对白事件进 L0/L1/检索/L2/L3、真实 Pi faux 联合审核及原多日/多组门、跨日/跨角色/假引文拒绝、实际 Pi 新日记与评价接口、补投 backlog/非法记忆/重复认知来源回滚重试及 SQLite 重开。新 profile 无 `EvidenceV1` 依赖，旧组合不变，数学和阈值不变。B3 本地 verified，不宣称真实模型语义或 UI 已验；下一项通用时钟活动控制（消除 travel-prefix），后续独立领取玩家行动声明通用化。

### 通用时钟活动控制门（2026-12-07 / verified）

用户批准先改时钟。领域提供整数逻辑秒、最低不可截断时长、活动期限及可选通用完成服务；时钟不识别移动/对白名称，不依赖语速估算器；可信适配器按已挂载完成服务构造原子组，领域 owner 验证实际完成。保持单一逻辑时钟、单活动、跨日和截断语义，保留旧命令/组合；新 clock v4、navigation v3 和新增 versioned SDK、通用时序适配器、显式 profile、专项测试及文档。禁止 Kernel/Host/架构锁/旧SDK/旧 profile/依赖或行动解释器改造。不宣称恶意可信Host原始命令隔离；测试普通/受控活动、新无关领域、语速省略与替换、跨日/回滚/重开/拒绝、原124项。

本地证据：[ADR-017](ADR-017-generic-activity-clock.md)。`npm.cmd test` 129/129，0失败/跳过；新增5项：无语速时钟及不透明ID、真实独立练习领域与原对话/等待适配器无改动协作、领域完成失败全组回滚及SQLite重开、导航同伴到达/跨午夜L0真实时间、完整L1/L2/L3闭日接线。新 clock v4 按 prepared-only numeric proposal 和 completion service 工作，旧读接口与旧 profile 保留。架构核心、锁、依赖、CIF规则与行动解释器不变；下一项玩家行动能力声明通用化。未实现并发活动/NPC日程、真实模型或UI验收。

### 玩家行动声明通用化门（2026-12-07 / verified）

用户授权按合理方案实现。新增 versioned SDK 能力描述、参数选择/确定性字面解析、只读领域计划、显式 Cordis provider 绑定、通用解释器与可信确认/原子结算适配器；保留旧固定枚举 profile。标准移动/邀请/等待/对白由独立领域动作 provider 提供（复用现有导航、角色决策、通用时钟与事件结算）；测试未知新领域只挂载 provider 和世界配置，无解释器/通用适配器改动。原话不生成、模型无命令或提交权；校验参数、过期/状态变化、独立 owner 计划、时钟和原子回滚。范围新增 SDK/解释器/领域 capability/适配器/profile/测试/ADR与接入指南，禁止 Kernel/Host/锁/旧 SDK/旧 profile/依赖/真实API及新增生产玩法。单次行动、2阶段有界语义判断，未实现多动作流程或不可信插件沙箱。

本地验收：`npm.cmd test` 133/133，0失败/跳过；新增4项验证独立赠书领域、未知参数、事务失败回滚、动态库存、真实L0元数据接入、标准对白/移动/等待/邀请及取消/复用/状态变化、可选省略与必需服务缺失拒绝。参见 [ADR-018](ADR-018-declared-player-capabilities.md) 与 [接入指南](PLAYER_ACTION_PLUGIN_GUIDE.md)。下一步进行完整跨模块架构验收；真实模型、UI与完整发行形态仍未验收。

### 玩家世界运行协作门（2026-12-08 / verified）

复用声明式行动会话、L0 补投、L1 日级整理与 CIF 检定。在应用入口启动和成功结算后自动补投与处理已闭合日期，允许显式补跑。以已提交事件和现有持久游标为准。范围为新增应用适配器、组合验收测试、本台账和使用说明。保持既有世界组合与存档标识，禁止修改 Kernel、Host、SDK、领域插件、依赖或数据库 schema。

`openPlayerWorld` 单会话串行处理玩家请求。行动保存回执与衍生整理结果分别返回。每次补跑至多补投 128 条证据，每角色至多推进 4 个闭合日。SQLite 重开、下一次成功行动或显式补跑均可继续恢复。`npm.cmd test` 137/137，新增 4 项覆盖跨午夜接线、模型失败补跑和 SQLite 去重、并发与多日积压、可选省略。验收使用本地模型夹具。此入口供可信应用调用，既有 CLI 仍使用原有试玩入口。

### GM 运行机会调度门（2026-12-08 / verified）

新增机会 SDK、GM 状态插件、三个原创校园机会 provider、应用补投适配器、可选世界组合与联合测试。允许 `player-world.ts` 添加可选接线，补充试玩入口和用法。沿用 Cordis 显式装配、已提交 History、既有 prepared 原子组与 L0 元数据；核心、Host、架构锁、旧 SDK、旧组合及依赖保持原样。规则选择机会与节奏，角色独立决定是否联系，领域事务拥有事实写入。首版处理可选机会及超时补跑，跨时段过期按已提交逻辑时间处理。验收包含独立替换、省略、事务失败、读档去重、后台获权和跨午夜。

`npm.cmd test` 142/142。新增 5 项联合验收，覆盖三个 provider、L0 受众隔离、联系拒绝与读档去重、故障补跑与跨午夜错过窗口、可选省略、同服务冷替换、派生事件防循环及领域事务失败恢复。`node src/gm-demo.ts` 和 `--decline` 两种离线演示已通过。单个来源事件最多调度一个机会。真实在线模型、运行中热卸载、精确到点分段结算与完整 NPC 日程仍待独立验收。

### GM 多机会及玩家对白投影修复门（verified）

整改同来源候选遗漏与玩家输入上下文的受众边界。范围为新增服务契约、GM 状态及适配器、对白 owner 与标准行动消费者、回归测试及文档。复用现有事务与组合指纹，给既有 GM 待处理记录提供向后兼容读取。验收包括同时入队、拒绝/失败不阻塞、分预算、重开去重，以及 NPC 私聊进入 History 后玩家投影仍隔离。

`npm.cmd test` 145/145，新增 3 项回归。校园离线拒绝分支通过。实现决策与兼容范围见 [ADR-019](ADR-019-gm-queue-player-dialogue-view.md)。

### 校园日程与存档兼容验证（partial）

校园日程切片新增定时活动与 NPC 独立路线，按已提交逻辑时间补做所有到期节点。范围包括附加 SDK、日程插件、独立移动版导航、可选应用协作、校园组合和联合测试。存档兼容另起规范与只读迁移预检，验证可选插件加装条件和原档拒绝边界。Kernel、Host、SQLite 格式和架构锁仍受冻结约束。

`npm.cmd test` 149/149。校园日程的逐步/跳时一致、跨午夜恢复与省略验证完成。离线加装的只读预检和防写回测试完成，迁移写入等待 ADR-021 批准。见 [ADR-020](ADR-020-campus-schedule.md) 和 [ADR-021](ADR-021-additive-offline-save-upgrade.md)。

### R4 玩家世界维护解耦（2026-12-08 / verified）

目标：玩家会话只负责串行、提交回执与关闭，独立应用适配器保留日程、GM、证据和日级整理的顺序、批量上限及取消语义。可信 Profile 可声明有序的可选维护服务，通过已挂载的 Cordis 服务解析；服务接收维护信号，返回待处理状态，无 Host 或提交句柄。失败单独回报，后续维护可重试，已提交回执仍然有效。允许修改玩家世界适配器、增补维护适配器及 SDK 服务契约、联合测试和此台账。冻结 Kernel、Host、锁、既有 SDK、默认组合、存档格式和依赖。以上一轮 149 项为基线，验收既有跨日、恢复和省略，新增扩展服务顺序、缺失拒绝、失败补跑、独立替换和取消验证。

本地验收：`npm.cmd test` 151/151。旧入口、组合和 SQLite 恢复继续通过。新增两项验证声明顺序、服务替换与省略、失败保留行动回执且可补跑、关闭取消。

### R4 日程事实与闭日记忆（2026-12-08 / verified）

目标：在显式新组合中，以已提交 NPC 出发、到达的逻辑秒归档本人可见证据。闭日整理须等已到期日程补齐及该日证据归档完成。保留历史提交顺序、旧组合和旧记忆规则。范围为新增日程证据服务和组合，证据、日记及认知适配器、日记 owner 的新冷选实现、台账和联合测试。冻结 Kernel、Host、架构锁、既有 SDK、依赖和旧存档。基线 151 项，验收跨午夜跳时、获权隔离、积压与重开去重。

本地验收：`npm.cmd test` 152/152。32 条日程积压阻止闭日整理，SQLite 重开后补做两条跨日行程事实，分别写入正确日期的证据、日记与认知输入；无关角色没有该证据，再次重开无重复。

### R4 群聊回合内观察（2026-12-08 / verified）

新冷选对话能力将已验证的前序候选发言标为回合内草案，只交给同场、同一回合的后续回应者。历史、CIF、计时和 SQLite 仍由原有整组提交产生；中途失败或观察失效则整组放弃。范围为玩家标准对白能力、显式 Profile、未锁定 Agent 观察的可选字段、提示构建、回归测试及本台账。旧组合、锁定接口、Kernel、Host、依赖、命令与事件格式冻结。基线 152 项，验收顺序、无提前提交、失败回滚及上下文传递。

本地验收：`npm.cmd test` 153/153，零失败、零跳过。实际 Pi faux 请求验证后续角色收到回合草案，而且已提交历史仍为空。第二位角色返回无效响应时整轮无写入，重试成功后由原原子组提交。实现边界见 [ADR-022](ADR-022-player-world-cooperation.md)。真实模型仍待验收，存档迁移写入和架构锁扩围分别待明确批准。R4 主线继续保留身份、开局和 Flag 等未完成事项。

### R4 通用玩家身份与开局（2026-12-08 / verified）

目标：世界通过 Profile 声明文本、选择、条件字段、起点及角色知情范围。可信应用提供表单、预览、确认与恢复入口；身份 owner 和导航通过既有原子组提交，时间读取本世界时钟。失败无部分初始化，同一选择可重试，已开局不可改写。允许新增开局插件和 SDK、导航冷选实现、应用适配器、两个原创组合与 CLI、验收及文档。冻结 Kernel、Host、架构锁、既有 SDK、旧组合与存档。基线 153 项，验收两世界独立表单、真实会话与 SQLite 重开、条件校验、取消、回滚和角色获权。

本地验收：`npm.cmd test` 156/156，零失败、零跳过。两套原创表单、条件校验、出生点与回执原子回滚、SQLite 重开、角色上下文隔离、确认前拦住行动与维护均通过。独立 CLI 试玩覆盖校园确认后对话与重开、村镇工匠条件字段。见 [ADR-023](ADR-023-world-opening.md)。R4 后续为通用 Flag 与首次登场初始化；图形面板和世界专属身份玩法待接入。

### R4 通用剧情节点与 Flag（2026-12-08 / verified）

同一份世界节点清单适用不同开局。剧情 owner 接收开局、逻辑时钟与可选事实投影，按半开时间窗检查节点；确认过的前史、触发、过期与完成经已有事务保存。前史必须有显式事实，跳时按条件实际成立时间补算。应用在开局、行动、重开及补跑后接入。允许新增剧情 SDK、插件、适配器和原创配置、更新维护接线、原创 CLI 试玩及文档测试。冻结 Kernel、Host、架构锁、既有 SDK、依赖及旧存档。基线 156 项，验收同清单两开局、跳时与动作事实、恢复、预算和有界读取。

本地验收：`npm.cmd test` 161/161，零失败、零跳过，独立原创 CLI 验证早晚两开局、跳时及重开。覆盖已提交条件、窗口过期、完成事实、依赖校验、32 项分批、事实读取故障恢复与 4,096 节点有界读取。单次合成性能及边界见 [ADR-024](ADR-024-story-nodes-and-flags.md)。R4 后续保留首次登场初始化、正式内容生产与各领域对节点的消费。

### R4 剧情机会与原创委托结算（2026-12-09 / verified）

按《方案.txt》接通剧情机会、GM、角色选择和领域结算。剧情节点达到条件后提供场景机会，委托 owner 保存实际投递、玩家知晓、接取、准备和交付，完成事实回流 Story。输出沿用已有回执和获权证据。允许新增委托领域、SDK、原创组合、ADR 与测试。冻结 Kernel、Host、架构锁、既有 SDK、旧组合、依赖及存档格式。基线 161 项；验收角色拒绝、窗口失效、故障补跑、跨日缺席与重开、内容可见性及完成。

本地验收：`npm.cmd test` 164/164，零失败、零跳过。三项新增端到端用例覆盖玩家缺席后次日重开、权限和阶段验证、角色拒绝、过期、推理故障读档补跑与一次性提交。使用受控角色决策验证，真实模型和更完整的剧情结果生命周期待验。见 [ADR-025](ADR-025-story-opportunity-and-commission.md)。

### R4 剧情生命周期与结构化结果（2026-12-09 / verified）

按《方案(1).txt》以原创校园验收延期、失效、跨回合交付、结果分流和故障恢复。Story 保存生命周期及来源，GM 沿用机会队列，委托负责世界事实。新增独立装配的生命周期服务、Story 适配、委托扩展及验收。冻结旧组合、既有 SDK、Kernel、Host、数据库格式和架构锁。基线 167 项。

本地 `npm.cmd test` 173/173，零失败、零跳过。六项新增测试覆盖延期重开、独立履行造成的失效、角色短暂缺席、两条持久交付分支、模型失败补跑及进行中委托过期。更换样例节点 ID 无须改动生命周期逻辑。契约与长档性能边界见 [ADR-027](ADR-027-story-lifecycle-and-outcomes.md)。

### R4 同节点跨开局实验（2026-12-09 / verified）

同一原创目录分别以早期开局、晚期开局有明确前史、晚期开局无事实运行。输入为可信开局日期、开局事实和已提交行动。Story 确认前史与当场资格，生命周期投影进度，GM 只调度当场机会。验收角色知情隔离、按实际结果推进及 SQLite 重开去重。以 173 项为基线，允许增加实验用例和文档，并修复生命周期对既有前史事件的投影。冻结 Kernel、Host、架构锁、已有冻结 SDK、运行中的 Profile 配置和数据库格式。

实验先复现了 Story 正确标记前史、生命周期却将其标为过期的问题。生命周期现消费已提交的 `story.historical`，前史节点不进入 GM 队列。三条跨开局路径均通过，`npm.cmd test` 176/176，零失败、零跳过。见 [ADR-027](ADR-027-story-lifecycle-and-outcomes.md)。

### R4 春物单节点内容接入（2026-12-09 / verified）

单独装配春物试验组合。来源资料记录小学经历及证据等级，世界配置声明游玩窗口和开局前史，Story 与 GM 复用已验证接口。校园求助域提交实际发现、介入与老师受理事实；后续节点依赖受理结果。基线 176 项，验证早晚三路径、角色获权、结果驱动、冷替换与省略、恢复和真实 SQLite。修改限内容资料、单独组合、校园求助插件和测试、使用说明及本台账。冻结核心、架构锁、已有 SDK、既有组合、存档格式与正式首版范围。

本地 `npm.cmd test` 181/181，零失败、零跳过。五项新增验收覆盖三种开局下的同一节点目录、真实 SQLite 重开、老师受理触发可完成的约谈、私下陪同、角色授权隔离、兼容版本冷装配及缺失能力拒绝。见 [春物单节点资料](OREGAIRU_PRIMARY_EXCLUSION.md)。

### R4 剧情双层状态查询（2026-12-09 / verified）

P0 兼容性子项，接入可信只读剧情视图。Story 仍提供资格与旧完成事实，Lifecycle 提供受其管理的执行阶段和结果。按节点读取，无生命周期返回空值，未知 Story 节点沿用现有拒绝行为。允许新增只读 SDK、生命周期查询端口、应用适配器、相应测试并补充 ADR-027。基线 181 项，验收延期、终态与重开、未托管节点、旧组合和结算条件语义。冻结 Kernel、Host、已有契约、插件组合指纹与存档格式。

本地 `npm.cmd test` 181/181。既有用例增补只读查询、延期、结算、未知节点、读档、旧 Story-only 完成和结果事实与旧阶段条件隔离的断言。玩家可见投影及同回合 Flag 补投另按各自验收推进。见 [ADR-027](ADR-027-story-lifecycle-and-outcomes.md)。

### R4 统一剧情状态与旧档副本升级（2026-12-09 / verified）

统一组合让 Story 持有每个节点的唯一记录，将资格时间、阶段、执行进度和结果分别保存。GM、Flag 和领域事件保持独立所有权。旧组合保留用于打开既有存档；离线升级只生成新文件，核对源组合、历史和冲突，并验证目标能普通重开。允许修改 Story 包、相关应用适配器、世界装配、离线升级工具、测试与 ADR；冻结 Kernel、Host、已有 SDK 和架构锁。基线 181 项，验收旧读/新写、失败保档、读档、合法转换、幂等和外域机会恢复。

本地 `npm.cmd test` 188/188，零失败、零跳过。新增七项覆盖真实 SQLite 单 namespace、GM 原队列升级续跑、延期与失效、批次回滚与重复收据、前史冲突恢复、未知冲突拒绝、迁移副本发生写入失败。既有交付测试还验证终态与证据来源的迁移。正式组合与兼容边界见 [ADR-028](ADR-028-unified-story-state.md)。后续继续 P0 的 GM 提交后 Flag 补投与维护积压验收。

### R4 GM 提交后同回合补投（2026-12-09 / verified）

目标为同轮处理 GM 提交的 Flag 来源及剧情后续。预算耗尽、失败或新派发在下一轮开始时恢复，维护状态准确报告积压。输入为已提交日志，Flag、Story、Lifecycle 和 GM 沿用各自游标与所有权。允许修改应用维护接线及必要的查询辅助函数、回归和本台账。冻结 Kernel、Host、插件契约、存档、模型派发预算和既有组合。基线 188 项，验收真实委托、后续机会、批次积压、读档与防重复。

修复前的回归复现了委托已发出但 Flag 未更新、后续节点未触发。修复后 `npm.cmd test` 191/191，新增三项验收覆盖当轮 Flag 与后续剧情、批次超限后的 SQLite 读档补齐，以及新 Flag 和 GM 来源的待处理报告。GM 仍按每次维护原有预算派发。见 [维护顺序](ADR-028-unified-story-state.md#gm-提交后的维护顺序)。

### R4 类型化 Flag 与组合触发条件（2026-12-09 / verified）

独立 Flag 从明确绑定的已提交事件派生，记录值、发生时间、来源序号与修订。Story 新组合支持 AND / OR / NOT、时间锚点、节点状态、领域事实、开局与当前领域条件。时间窗口回算使用有时间依据的条件，当前观测仅在当前时点可证。允许新增 SDK、Flag 域、Story 条件实现及世界装配、维护接线、ADR 和测试。冻结 Kernel、Host、架构锁、既有 SDK、旧组合及旧存档。基线 164 项。

本地验收：`npm.cmd test` 167/167，零失败、零跳过。新增三项覆盖真实 SQLite 的标记来源与修订、重开补投、窗口内最早满足时点、实时位置和取反、异常配置及循环。原 GM 委托场景与架构锁通过。契约与性能边界见 [ADR-026](ADR-026-typed-flags-and-story-conditions.md)，更细的剧情结果生命周期另行演进。

1. 核对当前任务、源码与测试；明确目标、输入输出、owner/依赖、禁止文件、失败恢复及验收。只领取唯一在途或最前满足依赖的任务。
2. 先检查复用：具体上游版本/文件、许可证、实际接口、依赖和最小可用行为。如果现有机制足够直接适配，不写平行框架。发现无法复用说明实际缺口及代价。
3. 先编写可执行验收（正常、错误、恢复、独立替换）；不能满足既有架构时暂停，不在 Kernel 加世界分支。兼容扩展需 ADR，改变冻结核心/契约需要用户明确同意。
4. 运行 `npm.cmd test`：TypeScript、架构边界、锁、生命周期、事务、真实组合；新插件另加必需验收。执行环境限制记为 blocked/未验，不要求用户重复运行；不能假装通过。发布前才集中检查安装/实际服务/候选形态，不以局部测试签发。
5. 更新本台账：accepted 仅当全部所需门关闭；其余记录在途、阻塞和证据。不得另建重复完成率。

### R4 / P1 分支整合（2026-12-11 / verified）

整合 `c4167e2` 与 `dcbca70`。以 ADR-028 的单一 Story owner、领域结果与旧剧情档副本升级为基线，接入校园联合流程、角色首次激活、独立的加装插件升级、SDK 回归及 GitHub Actions。CIF 仅在显式装配时初始化，失败或过时候选不写入；加装升级仅写私有副本并保留原档。云端试验 Story 的服务和快照不纳入兼容承诺。

允许修改校园装配、Player World 和声明式行动、开局与 CIF 的激活接线、离线加装升级、对应增量 SDK、专项测试、CI 和项目文档。冻结 Kernel、Host、架构锁、依赖、主线已有剧情状态与迁移语义。验证三种春物开局和读书会 Flag/日程/L0–L2/群聊、首次激活替换和取消、两种存档副本升级、原有回归和 `git diff --check`。基线 `main` 为 188/191，三个用例在沙箱创建硬链接时遇到 EPERM。

整合结果：TypeScript 通过，定向回归 13/13，完整 `npm.cmd test` 206/213。剩余七项在两种离线升级发布副本时被硬链接 EPERM 阻塞，独立 Node 文件系统探针重现；并发发布用例的两个操作也均报同一错误。旧剧情升级与加装插件升级仍各有独立入口。用户在普通 Windows PowerShell 对整合提交 4a2a6f2 重跑完整门，213/213 通过、零失败、零跳过，两种升级均通过。下一门为 GitHub Actions 首次运行，待核对远端证据。

## 变更审批

- 世界内容新增加、功能插件兼容实现独立升级：不需要修改 kernel、已有 SDK 或其它插件；需替换与兼容测试。
- 新服务契约：优先在 `src/sdk/services` 添加新 major 文件及消费/提供 conformance；不改已冻结契约。
- 底座扩展（例：异步 fenced candidate、跨域事务、恢复/迁移）：证明真实缺口、提出 ADR（备选方案、影响、旧读、回滚、验收），获明确批准后变更锁定文件；新规则需求不是底座扩展理由。禁止仅为通过测试更新 `architecture-lock.json`。

## 首版完成标准

两个世界在同一核心上可独立建立/加载，玩家身份、自由输入、真实角色认知与回应、时空/Flag、NPC 自主活动/通信、多层记忆、公开前端和存档连续性具备实际证据。任一兼容规则 provider 替换不需要改动其它插件和 Kernel；可选玩法缺失时基础游玩仍可进行。第一版只用原创世界，真实 IP 内容和商业发行另行安排。
