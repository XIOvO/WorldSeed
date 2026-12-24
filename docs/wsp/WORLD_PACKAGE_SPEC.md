# WorldSeed 世界包 WSP 1

使用 Node 24.15 或兼容版本。世界包是一个纯数据目录，不能放脚本、压缩包、说明文件、符号链接或模型密钥。UTF-8，总量最多 32 MiB。manifest.json 是单个 JSON 对象，其他文件为 JSONL，每行一个对象。空表可省略。以 examples/wsp 为完整样例，templates/wsp 为沙盒起点。原创示例的开场设定第 1 段为「班长接到校园展览周的报名通知，由她负责汇总各班报名表。」

## 本地工作流

在项目根目录运行下列命令。独立作者包可在解压目录运行 node validate.mjs examples/wsp。

~~~powershell
npm.cmd run world:validate -- examples/wsp
npm.cmd run world:preview -- examples/wsp
npm.cmd run world:import -- examples/wsp
npm.cmd run world:list
npm.cmd run world:demo -- campus-exhibit 1.0.0 online
~~~

validate 只读目录。preview 会显示完整钩子和结果，仅供作者检查。import 在 data/world-packages.sqlite 事务写入版本与分表记录，环境变量 WSP_DB 可指定独立库，禁止指向游戏存档。相同 ID 和版本重复导入同内容会跳过。行顺序或对象字段顺序变化也可能改变摘要，修改后请提升版本号。安装新版本保留旧版。读取时重新校验数据与摘要。摘要用于发现意外变化，不提供作者身份认证。包内容不会执行脚本，也不会自动变成角色记忆、游戏历史或检索索引。

## 目录和引用

schemas/wsp/records.json 中的 $defs 以文件主名索引，例如 story/hooks.jsonl 每行使用 #/$defs/hooks。总入口 anyOf 只判断可能的记录形状。跨文件规则和真实日历时间还要运行校验器。

| 文件（省略 .jsonl） | 引用与用途 |
| --- | --- |
| manifest.json | format 固定 wsp-1，id、version、title、mode。版本为三段数字。canon 需要钩子以及选择钩子的开局，sandbox 可以为空 |
| sources/sources、sources/references | 版本信息和证据定位。source 指向 sources |
| entities/characters、locations、organizations、items | 实体定义。members 引用角色 |
| world/settings、calendar、rules | 设定、日历公告、描述性规则 |
| canon/events、facts | 原作事件与事实。participants 引用角色，location 引用地点，event 引用原作事件。没有可靠日期时省略事件 at |
| relations/relationships、cognitions | from、to、owner 引用角色。fact 指向事实，belief 是该角色自 since 起的主观看法 |
| characters/cif、corpus | 按 owner 存储有时间界限的档案段落和语境语料 |
| story/flags、hooks、outcomes、arcs | 布尔状态、机会、互斥结果、剧情线。arcs.hooks 引用钩子 |
| openings/presets | at、location、characters、hooks 声明开局时点、地点、角色和候选剧情 |

记录 ID 在同表内唯一，1 至 48 个小写字母、数字或连字符，以字母开头。时间采用世界内 YYYY-MM-DDTHH:mm:ss，不加时区。除清单和来源两表外，每行都有 origin 和 refs，canon 原文明确、inference 有据推断均须引用至少一个 references ID，design 玩法设计可用空数组。不能用 design 冒充原文。校验器不判断引文真伪。

## 剧情与运行范围

旗标 initial 为初始值，可用 notice 引用 calendar 公告开启。钩子 requester 与 participants 引用角色，location、work 引用地点。requires 中全部为真、excludes 中全部为假才有机会。opens 必须早于 closes，可选 retryAt 在两者之间。after 列出依赖的结果 ID，必须无环。outcomes 为非空候选，每个结果只归一个钩子。结果 setFlags 记录变为真的旗标。禁止在导入时应用任何结果。玩家行动和事件记录才决定结算。

第一版运行适配器只支持示例校园单委托。固定 2025-04-08 08:00 B 班从图书馆开始，班长在教室向同桌投递，图书馆处理，教室提交。保留示例的角色名、地点、开局、四种 result、非空 requires、首日公告、retryAt，priority 和 cooldownSeconds 为 0，after 为空。可替换报名主题、动机、旗标和结果说明。默认 demo 从临时库跑示例，指定 ID 与版本则读取已安装版本。脚本按示例时间在 09:10 和 09:15 检查，再模拟四天。paper 和 online 模拟玩家提交，decline 为委托方撤回，expire 为无人处理。使用固定决策和内存游戏存档，无需模型。

## 多剧情离线入口

world:demo 保留原单委托流程。world:play 使用另一套多剧情配置，见 examples/wsp-runtime 与 docs/wsp/RUNTIME.md。可以从世界包挂载开局角色、CIF、认知、地点、日历、优先级和结果分支。剧情线分组、物品和冷却尚未参与调度。正常游戏入口和调试面板尚无选包功能。结构校验与能否实际开局需分别验证。
