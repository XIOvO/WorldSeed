# 玩家行动能力接入指南（V1）

新增领域行动不需要在解释器增加枚举、提示词分支或命令映射。

1. 领域插件仍按现有 SDK 注册自己的命令、事件与 reducer，负责合法性和状态变更。
2. 提供 `world.player-capability.<domain>.v1` Cordis 服务，实现 `src/sdk/services/player-capability.ts` 中的 `PlayerCapabilityV1`。
3. 在世界配置选定该插件，并在 `declaredActionWorld(base,[serviceName])` 显式注入能力服务。标准移动、邀请、等待、继续活动、对白由独立桥接 provider 提供。
4. 若领域事件需要 L0 记录，在事件证据 profile 中绑定领域元数据或已有 `recordedMetadata` 服务；不要修改 L0。

| 字段 | 责任 |
|---|---|
| `namespaces` | 该 provider 有权提出的领域命令命名空间，不含 clock |
| `describe()` | 动态返回当前可选择的动作 ID、短描述、结构化参数、speech 策略 |
| `context()` | 可选，有限的玩家可见信息；不提供私密角色认知 |
| `parseLiteral()` | 如有 literal 字段，仅从原始输入确定性解析 |
| `validate()` | 检查参数及当前状态；不写入状态 |
| `plan()` | 只读计算 `before` / `after` 领域步骤、`seconds`、`minimumSeconds`、可选 `start` 和 `maxConcurrentSeconds`；不自行提交 |

参数使用字符串值，`choice` 由插件提供有效候选，`literal` 由插件从原始文字解析。`speech: separate` 表示可以并行结算独立对白，`handled` 表示领域自身处理语句，`forbid` 表示必须澄清后才能执行带话语的行动。`speechOnly` 只允许一个无参数对白能力。模型的选项 ID 由解释器生成，不是命令。

例如赠送物品的 provider 可动态声明 `gift.give`、`item` 和 `recipient`，库存为零时不声明；计划返回 2 秒和 `after` 中的 `gift.give` 命令。适配器负责确认、时序和提交，库存 owner 再次验证，并产生 `gift.given`。同一事务内任何 owner 拒绝都回滚。`tests/declared-action.test.ts` 包含可执行的完整例子（测试领域，不是正式赠礼玩法）。

新增 provider 至少验收：正常确认、未知参数、缺失服务、取消/过期/状态更改、领域拒绝后无部分写入、按需记录 L0、禁用时不影响标准行动。使用 `npm.cmd test` 检查所有架构及行为测试。
