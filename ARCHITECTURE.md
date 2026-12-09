# World Seed Architecture — v0.1

状态：已冻结的架构原则 / 首轮实现证据与目标区分；2026-12-05。

## 1. 产品目标

通用、可扩展的 AI 游戏框架。玩家可以自定义身份，在可推进时空的世界内自由输入行动与对白；角色依据自身 CIF 档案、有限认知与经历做出反应，也可自主活动或通信。客观历史与主观记忆明确分离。型月、春物及原创世界都只是不同的内容、规则插件与 profile；核心不知道任何 IP、角色或剧情节点。第一版以小型原创世界验收，不要求旧工程兼容或大规模内容资产。

## 2. 唯一依赖方向

```mermaid
flowchart TD
    W[世界内容和 Profile] --> H[装配 Host]
    H --> C[Cordis]
    H --> K[Kernel]
    C --> P[独立插件]
    P --> S[版本化 SDK 契约]
    K --> S
    K --> D[SQLite]
    F[表现适配器] --> S
```

| 层 | Owner | 允许 | 禁止 |
| --- | --- | --- | --- |
| SDK `src/sdk` | 架构 | 数据契约、版本化服务、候选接口 | 具体规则、世界内容、数据库、模型、前端实现 |
| Kernel `src/kernel` | 事务 | 命令路由、状态 namespace、事件序列、原子提交、收据、恢复机制 | 行动语义、剧情、HP、好感度、时空规则、模型调用、插件选择、UI |
| Host `src/host` | 装配 | 选择可信 profile；使用 Cordis 注入/生命周期；单会话启动/关闭 | 实现领域规则或第二插件注册表、第二状态库 |
| 功能插件 `src/plugins/<id>` | 各领域 | 独立命令、事件、状态、规则、服务及配置 | 其它插件内部 import、直接 SQLite、直接修改其它 owner 状态 |
| 世界 `src/worlds` | 内容 | profile 组合、角色/地图/设定/规则参数、候选知识来源 | 核心源码修改、世界规则写入装配器 |
| 表现层 | 客户端 | 玩家可见投影、发送命令、显示回执 | 自行持久化权威世界、读取私有 CIF/DB、直接结算 |

只允许通过 SDK 中稳定且有版本的服务名称或已授权事件协作。插件内部变化对兼容消费者透明；依赖服务的插件不能在缺少必需服务时假装运行。可选功能通过省略插件实现，不增加 Kernel 条件分支。已冻结服务契约的破坏性更新必须引入新 major 与明确兼容路径。

## 3. 目标功能和 owner

| 功能 | 目标 plugin owner | 依赖/输出 | 当前事实 |
| --- | --- | --- | --- |
| 空间导航 | navigation | 世界地图；`world.location.v1`、移动事实 | 两原创小地图、单步移动、独立替换已验证 |
| 对话 | dialogue | `world.location.v1`、角色目录；对话候选 | 同场规则回复、持久历史已验证 |
| 时间与历法 | clock | 逻辑时间推进、已确认时间事件 | R4.1.1 新组合支持连续整数秒、日历与单活动边界，兼容日级结算；真实移动/对白自动接线待 R4.1.2 |
| 身份与初始化 | opening / content | 世界表单、玩家身份、起点与获权认知 | 两原创组合已接入可确认的通用开局；首次登场初始化待实现，见 [ADR-023](ADR-023-world-opening.md) |
| Agent 决策 | agent provider | 结构化有限观察→候选行动 | Rule 与独立 Pi AI 0.84.1 已接入；实际 faux 通过，未调用远程 API |
| 模型异常与重试 | model-retry / 模型 adapter | 安全错误码、可选有限重试 | 小型服务已验；默认旧 Pi 不重试，不建全局调度平台 |
| 上下文构建 | context builder / 各内容 owner | 获权片段、稳定前缀、动态尾部 | R3.1 构建与 Pi faux 实际输入验证完成；远端缓存命中未测 |
| CIF | character-cif / cognition-math | Identity、Epistemic、Belief、Social；独立 Memory/无状态计算 | R3.5.2 补充 v4 共用 math、独立门槛和联合1–3项 Identity 审核；真模型长期一致性待验，详见 [ADR-007](ADR-007-joint-identity-check.md) |
| 历史与记忆 | history / evidence / memory / retrieval | 已提交客观事实；角色获权证据、授权检索、记忆形成 | R3.4.3 基础 lexical 检索、激活、动态上下文与日级 L1 已验；旧组合保留，向量/图谱/遗忘未实现 |
| Flag 与剧情 | story / flags | 同一内容清单、开局、逻辑时钟与领域事实 | 节点触发、跳时补跑、原创委托机会、类型化 Flag 和组合条件已实现，见 [ADR-024](ADR-024-story-nodes-and-flags.md)、[ADR-025](ADR-025-story-opportunity-and-commission.md) 与 [ADR-026](ADR-026-typed-flags-and-story-conditions.md) |
| 日程及自主行为 | scheduler | 时间事件、角色状态、任务候选 | 未实现 |
| 通信 | messaging | 联系人可达性、投递/阅读/回复事实 | 未实现 |
| 可选玩法 | combat、inventory 等 | 稳定领域能力，独立规则与状态 | 未实现；校园不得被要求安装战斗 |
| 表现适配 | CLI、后续图形 adapter | 公开投影和指令 | CLI 可玩；图形前端未实现 |

## 4. 跨域交互

当前同步命令由一个 namespace 产生候选并原子写入自身状态、事件及收据；只读依赖可查询其它服务的公开投影。[ADR-001](ADR-001-async-candidate-fence.md) 已增加事务外通用候选围栏，绑定实例、revision、原请求与结算 handler，Rule 与 Pi faux 多角色路径已通过验收。[ADR-010](ADR-010-timed-action-settlement.md) 增加 Host-only 有序多 owner 原子组，原 owner 独立验证，无任意跨域 patch 权。真实移动/对白计时接线仍待下一小包。未来已提交事件订阅、持久任务仍需独立 ADR。CIF 不以全知历史直接当作个人记忆；只消费角色真正获权证据。日程/通信按游戏逻辑时间，不将机器时间当世界事实。

[ADR-002](ADR-002-evidence-replay.md) 为 R3.4.1 冻结有限的应用层补投：仅可信应用读取已提交内部 History，对指定类型调用独立 projector，证据 owner 以既有 prepared-only 提交自己的证据与 cursor；不修改 Kernel/Host、不形成跨 owner 原子事务或全局订阅。当前只支持拥有提交时 audience 的 `talk.spoke`；角色说出某命题是事实，该命题为真并未因此确认。派生内部记录不得直接用于玩家投影。

## 5. 复用和边界

角色行动能力由功能插件声明，而非由 Kernel 或通用决策 provider 枚举业务类型。`world.decision.v1` 消费角色有限观察与当前获权能力描述，返回 capability ID 和参数；领域 owner 自行校验/结算。Cordis 显式装配能力服务及协调器；可信应用适配器持有通用提交票据。每个角色独立顺序决策，后续观察读取已经提交的事实。现阶段只验证有限字符串参数、显式参与名单、单角色单行动；动态激活、沉默、跨域观察和长期任务尚未实现。旧 `world.agent.v1` 通过对白适配保留，不冒充通用能力 provider。

上下文内容所有权与组装权分离。公共世界规则与角色私有认知由独立 `world.context-source.<name>.v1` 服务提供；`world.context.v1` 只负责授权范围复核、确定排序、独立预算、序列化。公共稳定/长期片段先于角色稳定/长期片段，动态尾部保留当前观察及行动；同样内容生成同样前缀。新增/替换来源用 profile 显式装配，不需要修改构建器。Pi 决策可选消费该服务，原 Rule/传统 Pi 路径兼容。来源是可信 owner，标签校验并非不可信代码沙箱，也不能证明内容来源真实授权；CIF/Memory 的获权证据尚需另做。字符预算非模型 token 预算，实际远端缓存命中取决于供应商，未验证。

Cordis 4.0.1（MIT，DeepSeek Harness 同一底座）已实际运行；使用其服务、inject、fiber、effect；Host 只做声明预检和装配，不复制 loader/manager。SQLite 使用 Node 24 内置实现。Pi、CIF、检索、规则引擎、表现框架均是候选来源，逐包验证源码版本、许可、依赖与回归后再接入；不能将研究结论当作已实现。禁止为了复用引入平行 Runtime、状态库或隐式模型权限。现阶段只支持可信内置插件，非安全沙箱；不可信执行、真实独立包安装、在线热切换、迁移和多写者治理尚未完成。

核心现有代码和 SDK 契约由 `architecture-lock.json` 哈希锁及自动测试保护，修改须先获批 ADR，并补齐契约回归，再显式更新锁。无世界规则例外。该锁是防止无意架构漂移的工程门，不是安全签名或反恶意保护。
