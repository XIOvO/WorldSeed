# 角色混合协议

默认使用 JSON。选择混合协议时，在世界装配处使用 `access.character({protocol:"hybrid"})`。可与 variant、vector、rerank、retry 组合。直接绑定 Pi 时在 binding 设置同名字段。模块标识不同，请新建测试档，旧档继续用原组合。模型自动重试沿用显式配置的策略。整理记忆、字幕和 GM 仍各用原协议。

## 离线验证

在项目根目录构建并启动，打开终端打印的开发者链接，在「离线示例 · 三天」的「决策与模型」检查分段预览、请求与返回原文。「召回追踪」可定位对应证据。不要分享调试链接。移除最后一个参数可对照 JSON。正常游戏仍使用原有规则角色。

```powershell
npm.cmd --prefix web run build
node src/web-server.ts --debug --debug-demo --hybrid-demo --port 0
```

## 协议

数据由原有权限、排序和预算模块选定，再进行转义、压缩与去重。证据编号留在调试记录中。只在历史发言逐句、说话人和顺序完全相等时省略重复对话。压缩后的最终请求仍受传输层字符上限约束。

单个 reply 根元素，标签无属性，不接受嵌套、声明、注释或 Markdown。正文支持五个 XML 预定义实体。下面三种选择互斥。

```xml
<reply><dialogue>稍等。</dialogue><action>抬起头。</action><dialogue>好，走吧。</dialogue></reply>
<reply><message>放学见。</message></reply>
<reply><command>{"capability":"message.decline.v1","args":{}}</command></reply>
```

仅开放状态更新的调用允许在最后、闭合 reply 前附加一次 `<state>{"emotion":{"text":"放松"}}</state>`。保留原有能力白名单和参数校验。一次决定只对应一个领域能力。多句台词按换行合并，表现动作不会写入发言、字幕或世界事件。动作不能单独提交。需要改变世界时必须使用当轮提供的能力。

角色配置的 onPresentation(actor,parts) 回调只返回解析和字段校验通过的展示候选，不能作为提交回执。示例仅在调试面板展示。尚未实现正式舞台播放、逐段流式输出、多指令事务或表现动作的存档重放。自由文本中的语义越界仍需模型质量评估。

