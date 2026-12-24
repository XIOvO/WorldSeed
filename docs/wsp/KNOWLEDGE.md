# 世界包检索与知情范围

在 WorldSeed 工程目录下执行。最后两个参数是读者与查询。gm 为本机作者检查视角，角色使用开局名单中的 ID。请勿把本机命令直接作为玩家接口。

```powershell
npm run world:import -- examples/wsp-runtime
npm run world:search -- lantern 1.0.0 morning gm 旧道具
npm run world:search -- lantern 1.0.0 morning yu 旧道具
```

样例中的旧道具没有公开，GM 可查，小羽不可查。输出含 backend、graph、命中来源、引用 ID、关键词重合数、余弦分数和图扩展路径。graph 表示执行了图检索阶段，有 link 才代表该条由关系扩展找到。

## 给整理原作的 AI

沿用 WSP 1 文件布局与来源引用规则。每行只放一条可独立授权的资料，拆开人物公开身份、个人秘密、后续揭示。以下是自拟记录，人物 ID 需要在包内存在。引用原作时使用 canon 并填写 refs，推断用 inference 并注明证据。

示例可写入 world/settings.jsonl。

```jsonl
{"id":"festival","origin":"design","refs":[],"text":"灯会每年秋季举办。","public":true}
{"id":"storage","origin":"design","refs":[],"text":"灯会清单收在北阁。","knownBy":["yu"],"availableFrom":"2026-05-01T08:00:00"}
```

- settings、rules、relationships、facts、events、locations、organizations、items 支持上述三个可选字段。public 为 true 时不能同时指定 knownBy。默认只供 GM 检索。参与者、组织成员和关系当事人不会自动取得阅读权限。
- 一条事实若来自特定事件，应填写 event。对事件与事实分别授权。事件必须有 at，且不得晚于开局。剧情钩子绑定的原作事件及挂靠事实一律排除。不要把可变剧情的结果另写成无关联的背景条目。
- availableFrom 为资料生效下限。除事件及语料外，省略表示开局基础资料。characters/corpus 仅限 GM 和 owner，必须给出 availableFrom 才可被检索。语料只供表达参考。
- hooks 只向 GM 提供已选开局、窗口、初始 Flag 允许且无前置结果的标题和背景。多个候选开局取最早时间并跳过钩子。剧情结果留给存档。CIF、主观认知与存档记忆继续走原有通道。
- 权限仅作用于本检索通道。请人工检查公开文本和已有 CIF、角色认知中是否夹带剧透。游戏经过多天不会自动放开后续原作资料。

## 执行方式

SQLite 的 wsp_records 保留原文。导入在同一事务内按包摘要写入 wsp_search_v1 的词项与向量。旧库仍可只读加载并在内存构建，重新导入同版同内容即可补索引。改变原作内容需升级版本。

查询先限定读者和时间，再在内存建立关键词倒排表与可见向量池。中文按相邻字切分。向量复用 512 维本地字符对特征，不调用外部服务，对完全不同措辞的同义表达没有语义保证。可见记录超过 120 且本机支持时用 USearch，否则精确计算。Graphology 按事件、角色、地点扩展一跳，最多补三条，跳过超过八个连接的公共节点。可见记录超过 4096 或缺少依赖时跳过图扩展。

GM 开局规划根据玩家描述及字段值查找，角色按当轮输入查找。命令最多显示八条，提示词至多取四条，每条正文最多 180 个 UTF-16 单元。检索结果只供参考，不直接写档、不设置 Flag。离线运行可检查提示词，角色回复仍由离线规则提供。
