# Kernel 契约 v0.1

状态：已冻结首轮行为。源码：`src/kernel/kernel.ts`、`src/sdk/index.ts`；行为证据：`tests/world.test.ts`。

## 唯一职责

Kernel 为单会话唯一命令/事件/状态/提交 owner。它对所有 namespace 一视同仁，不知道人物、地点、战斗、时钟、剧情及模型。Cordis 生命周期由 Host 管理，Kernel 不加载世界或插件包。Kernel 是通用基础设施而不是 GM、角色 Agent 或业务规则引擎。

## 已实现契约

- JSON 数据：`Command {id,type,payload}`，`Candidate {type,payload}`，`Event {sequence,commandId,type,payload}`，`Receipt {commandId,events,revision}`。type 是 `namespace.name`。同步命令规则读取所属域的独立快照，返回非空 candidate 数组；对应 reducer 返回 JSON 新状态。Kernel 为候选生成事件序列，插件不可伪造事实。
- 所有候选须属于命令 owner 且存在已注册 reducer；同名 namespace 或外域事件拒绝。初始化在 seal 后原子完成；不允许运行期注册。已提交事件、所属域状态、收据在同一个 SQLite 事务中写入；任意一步失败全部回滚，失败不记收据，同请求可重试。
- 同一 command ID+规范化请求 fingerprint 返回原 Receipt，不再执行规则；相同 ID 不同请求拒绝。revision 是最后事件序列号。当前一次命令只修改一个域；其它域只读依赖通过服务完成，不承诺任意多域事务。
- SQLite 表：`meta` 记录组合哈希，`state` 记录每 namespace JSON，`events` 记录客观事实，`receipts` 记录已处理命令。精确 profile ID、顺序、插件 ID/version/config 参与规范化 SHA-256；不匹配在既有存档初始化前拒绝，历史不重写。当前哈希不证明实际发行物字节身份；未实现独立 schema 迁移、完整日志重建、存档备份管理及多进程独占写入。
- 规则和 reducer 同步、不得远程 I/O 或产生不可回滚副作用；模型/网络调用不可发生在持有写事务期间。当前仅可信插件，SDK 约束不是执行 sandbox。

## 通用异步提交（ADR-001）

Host 的 `prepare` 返回已有 receipt 或实例内票据，持有原请求快照和全局 revision，不持有事务。`executePrepared` 在原提交事务中先查 receipt，再检查取消、60 秒单调时钟期限、revision 与结算 handler 身份；失败无写入。`cancelPrepared` 取消未提交请求；关闭或重开后旧票据不可使用。仅可信 Host 持有票据，provider 不获取提交能力。领域插件通过 `worldSeed.prepared.v1` 注册同步结算函数，普通 execute 不可进入该函数。详见 [ADR-001](ADR-001-async-candidate-fence.md)；观察来源与实际 Agent 接线仍待验证。

## 下一阶段必须先冻结的接口

### ADR-010: Host-only atomic group (additive)

`prepareGroup({id,steps},signal?)` accepts 2–16 ordered registered commands from distinct namespaces, each with explicit `sync`/`prepared` mode and JSON payload. It snapshots the plan, binds the common revision, owner/handler identity, instance, cancellation and 60s monotonic deadline. Neither model nor domain plugins obtain group tickets or commit rights. `executeGroup(ticket,candidates)` supplies one aligned candidate per step (null for sync). Kernel rechecks receipt first, then fences, executes each owner in order in one `BEGIN IMMEDIATE`, validates its own event types, and atomically writes all states, ordered events and one shared receipt. Later steps may read earlier tentative state through ordinary owner services; no asynchronous work in transaction. `cancelGroup` invalidates outstanding tickets. Same ID and ordered plan replay returns prior receipt even after reopen; different plan or single-command ID collision rejects. Existing single-owner API, prepared API, table schema and old profile pins unchanged. Full external power-loss guarantees depend on SQLite/filesystem; external effects not rolled back. No general scheduler or arbitrary plugin write access. See [ADR-010](ADR-010-timed-action-settlement.md).

[ADR-002](ADR-002-evidence-replay.md) 仅允许可信应用使用已有 history/prepare/executePrepared 为独立证据域补投已提交 `talk.spoke`；当前未新增 Kernel 能力或改变旧事件/存档格式，不能从该 ADR 推导通用订阅、跨 owner 原子事务或任意证据写权。

跨 namespace 事件消费、授权证据、持久任务、逻辑时间投递、状态版本迁移和独占锁等不得偷用当前接口实现；先建立必要的通用扩展 ADR 和对应失败/恢复测试。原子多域结算仅限 ADR-010 的显式有序组接口。任何改变保存格式、事件语义或已冻结接口的方案不得以普通插件开发名义通过。

## ADR-039 可选按行存储

可信应用调用 boot 时可指定 StateLayout。布局由稳定 ID、SQLite 结构版本、初始化 SQL 和按命名空间选择的 StateCodec 组成。插件只能通过原有领域接口操作，不能注册存储或直接接触连接。读写函数同步执行，写函数只能在 Kernel 当前事务内更新本域表并返回紧凑状态头。禁止自行提交、回滚、发起异步操作或产生外部副作用。没有映射的模块继续直接保存 JSON。

新增布局须验证完整的读写往返、跨域回滚、重试与幂等、旧版保留和不兼容拒绝。布局不兼容时使用新标识并单独实现离线副本升级。首次落地和调用示例见 ADR-039-cif-catalog.md。
