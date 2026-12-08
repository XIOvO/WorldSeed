# ADR-001：事务外异步候选与通用提交围栏

状态：Accepted / 用户于 2026-12-06 明确批准实施（R2）。目标是与任何世界无关的机制，而不是为 Agent/对白在 Kernel 增加专用业务分支。

## 实际缺口

目前 Kernel.execute 在 SQLite `BEGIN IMMEDIATE` 内同步调用 domain handler，随后写事件、状态、receipt。`world.agent.v1` 的 decide Promise 可能耗时或取消。旧 Host 只暴露 execute/history/service/close，既无通用请求 epoch/revision 票据，也无内部候选输入与用户输入的区分。若把网络调用直接塞进同步命令，将破坏原事务契约；若先调用模型再用普通 command 携带任意候选，无法保证生成期间世界没改变，也没有可信来源边界。仅比较地点或文本不足：离开又回来仍可能让旧结果误提交。

## 候选决策

- 添加通用、host-owned 的准备/提交接口，不改现有 `execute` 行为和旧事件/存档格式。同步捕获 session 内 epoch、当前 revision、原始 command ID 与规范化请求 fingerprint，形成短生命周期内存票据；获权观察在同一同步准备阶段构建。
- Provider 在事务外消费规范化 Observation，返回纯候选；不接收票据或 commit 句柄。可信 host 协调器校验候选形状、取消/超时、所属 actor/请求、票据身份，结果仅交回对应 owner 的受限结算，不把模型字段当作 public command 的权威输入。
- 拟在 Kernel 内现有事务开始后先查原请求收据（同 ID 同输入返回原结果），未提交才校验活跃 session/epoch、票据、revision 与请求指纹；失效或不兼容拒绝，不生成事件、state、receipt。已提交事件、state、receipt 继续同一事务。旧版同步 command 完全兼容；不得增加世界/Agent/模型特例。close/取消使旧票据失效。
- 真正的候选关联、内部命令权限与票据精确类型/生命周期在实施之前冻结。已有临时 Rule provider 测试不保证异步提交安全，本 ADR 不批准公开 SDK 的任意跨域写入或模型权限。保守全局 revision 围栏先保证一致性，未来若优化范围须另做证据。

## 备选

1. `await` 模型后直接调用普通 execute：拒绝，迟到结果与外部候选来源无法可靠检查。
2. 在域插件自己持有 SQLite/另造 Runtime：拒绝，破坏唯一写入者及插件隔离。
3. 通用 host 准备票据及 Kernel 原子围栏：推荐；改动少量核心/Host 契约但可复用到 NPC、日程和通信等所有异步 provider，需用户审批后更新架构锁。

## 必要验收

原同步命令/历史/旧存档回归；真实临时 SQLite：延迟候选期间任意已提交行动→旧结果拒绝，无状态/事件/收据变化；取消/关闭/重开后旧票据拒绝；原 ID 重放/冲突；正常候选仅一次提交；提交失败/回滚；规则与替换 provider 不修改消费者/Kernel。模型等待时不持有 DB 写事务；无工具或外发未经同意的资料。实际 Pi 接入需另核验依赖与 faux、真实模型权限，不以该 ADR 自动授权。

## 实施冻结

新增 `worldSeed.prepared.v1` 注册服务：仅启动阶段为已有 domain 注册独立命令名和同步结算函数；候选与原请求分离，仍由同域 reducer 结算。Host 增加 prepare/executePrepared/cancelPrepared；票据为实例内对象身份，绑定原始 JSON 快照、全局 revision、AbortSignal 与单调时钟 60 秒期限。prepare 若已有同输入 receipt 直接返回，不调用 provider；否则产生票据。不持有跨 await 事务。提交在同一原事务内先检查 receipt，再检查票据活动性、revision 与 handler 身份；同票据已提交可重放收据。取消/关闭使未提交票据失效；新实例无法接受旧票据。旧 execute 不可调用 prepared handler。无新表、无新事件语义、无新依赖。可信模块注册不构成不可信代码沙箱。
