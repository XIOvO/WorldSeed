# WSP 角色生成参考

## 离线试跑

在工程根目录执行 `node src/worlds/wsp/cli.ts cif-demo`。演示把灯影社和模板合到临时目录，使用固定回答，打印生成输入和重开存档后读取的补充档案，随后清理临时目录。不会调用远程模型。

## 给整理世界包的 AI

把 examples/cif-library/characters/templates 整个目录复制到目标世界包的 characters/templates。它是可选素材，不能单独当世界包导入。首次制作可直接添加，已发布的包需提升 manifest.version 并创建新存档。空表不会改变旧包摘要。

| 文件 | 每行内容 |
|---|---|
| structure.jsonl | id 为章节名，guide 为填写说明，最多 320 个 UTF-16 单元 |
| examples.jsonl | section 引用章节，role 写角色定位和关键词，text 为小段样板，可用 availableFrom 控制最早开局日期 |
| tiers.jsonl | id 取 light、standard、full，sections 列出顺序，较高规格必须包含较低规格的所有章节，最多 24 节 |

每条都需要 id、origin、refs。遵守世界包来源规范。样例采用原创内容，提供 3、8、18 节三档，可按世界需求替换。结构参考 CIF v0.4 的常用维度。真实角色既有档案仍放 characters/cif.jsonl。已有章节名称统一转小写并用短横线替换空格，建议与模板 ID 一致。

将优质角色档案改作样板时按章节拆分，先去除姓名、独特台词、事件答案、私人经历等内容。模板库是作者提供给生成器的写作资料，不能用它存放角色秘密。普通检索与日常对话不读模板库。示例使用本地关键词及字符对向量匹配，最多取三个不同的缺失章节。未命中时仅使用填写规范。日期以开局为准。

## 在 GM 或开发脚本中调用

openSession 及新建或恢复 campaign 后返回的会话可用以下接口。模型由调用方提供，未配置模板规格时 session.cif 为 undefined。

```ts
const result = await session.cif!.generate(
  {id:"yu", role:"社团负责人", level:"standard"},
  async (system,input) => provider(system,input)
);
const supplement = session.cif!.read("yu");
```

新原创角色传入未占用的 id 和 name。role 由可信 GM 填写，仅使用目标角色可知的信息。返回值可用 JSON 字符串或数组，必须按 missing 顺序逐项返回 section、text。每项正文最多 360 个 UTF-16 单元。生成器接收角色已有资料、该角色的当前认知片段、最近最多三天的部分日记、授权知识、样例和缺失章节规范。没有缺项时直接返回，不调用模型。系统不自动判断人物塑造是否合理。

补充档案由独立插件通过内核事务保存，生成期间存档发生变化时拒绝旧候选。read 只读补充档案，generate 的 entries 合并原作已生效章节和补充内容。开局名单内角色可通过私有上下文使用补充设定。既有 CIF 演化系统仍独立运行，补充条目不自动纳入长期修订。名单外原创档案可存取，暂不自动注册场景角色。何时触发生成、提升规格和接入真实模型由后续 GM 调用方决定。
