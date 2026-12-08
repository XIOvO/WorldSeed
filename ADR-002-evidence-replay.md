# ADR-002：从已确认事件补投角色获权证据

状态：Accepted / 2026-12-06 R3.4.1 范围。用户已批准证据入口及可恢复投递；无冻结核心修改、无新权限、无任意跨域事务。

## 决策

现有 `host.history()` 是可信应用内部权威事件读取口，`talk.spoke` 已保存提交时 audience、角色、地点、玩家原话和回复。旧公开对白视图没有原始序列/受众，不能作为证据来源。使用显式应用适配器只从已提交 history 快照读取配置支持的事件，按序列升序处理；不向模型、角色、CIF、Memory 或浏览器传整个 log。单个事实的受众/语义由对应事件 projector（Cordis 显式注入）决定；只接受拥有明确授权语义的类型。首轮只处理 `talk.spoke`，其它事件忽略而不是猜测其可见性。

`world.evidence.v1` 提供可信读取（cursor、supported types、按 actor 的证据视图）；`world.evidence-projector.<name>.v1` 提供纯同步投影。证据 owner 自有 `evidence` 域，通过 `evidence.deliver` prepared-only handler 从原始已提交事件调用 projector，生成 `evidence.delivered` 内部派生事件、证据记录与 cursor 在同一事务提交。记录 ID 由 source sequence、recipient 与 slot 确定；请求 ID 由 source sequence 确定。没有普通命令写入或模型可用能力。事件在世界事务完成后补投；不声称跨域原子性。当前全量内部 history 读取是正确性优先的小规模实现，不新增并行存储；未来索引/分页需证据与 ADR。

cursor 仅跟踪最后成功处理的**受支持源事件**；本域派生事件不是受支持源类型（禁止配置 evidence.*），避免自身触发无限循环。按序扫描，失败即停止，不跳过故障事实；已有成功 cursor 与 receipts 保留，重开继续。空投影可确认该受支持事件已处理，无需伪造证据。适配器在启动及已提交行动后执行补投；一次补投失败不撤销已确认行动，重试不重复。不同 composition 仍强拒绝，不能热加 projector 后改旧档。未实现跨进程后台 worker、消息队列、时间调度或自动补投所有调用者；非该适配器的直接 host 调用可积压，显式 catch-up 后恢复。

受众采用事实中**当时**记录的名单，不以当前地点/角色初始化状态推导，因此后登场者可以拥有先前真实获权证据。对白只是「听到某人说了什么」，不确认话语内容真实；不更新 Epistemic、L1 或 CIF。证据属于内部状态/内部 `evidence.delivered` 记录，不能通过 UI 返回 raw `host.history()` 或派生 receipt；现有玩家对白投影保持不变。

安全边界：Host/应用装配均为可信，只有它持有 prepare/commit；适配器不接受调用者提供的事件/受众，源数据来自 host.history。Kernel 不验证某个任意受信 host 自行伪造的 prepared request 真来自日志；这不构成恶意宿主/插件隔离或任意调用者认证。若未来向不可信端开放，需要独立来源证明和权限 ADR。本轮不改变既有信任边界。

## 验收

真实 SQLite：提交时 audience 与当前地点不同；缺 audience/非法源拒绝；角色陈述只为 utterance，来源可追溯；多 recipient/slot 确定 ID；失败不推进 cursor 或部分写，关闭重开补投，重复 catch-up 不产生额外记录；普通 execute 拒绝；无插件与替代 projector 冷组合通过；原 architecture lock 不变。
