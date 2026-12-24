# WorldSeed 消息编排

## 不调用真实模型的检查

在工程根目录运行 `node --test tests/prompt-layout.test.ts`。五项测试通过本地模拟 HTTP 传输验证消息、授权、缓存、旧路径、XML 解析及 Web 调试快照。测试使用临时游戏目录，未向模型服务发请求。

## 切换与回退

默认 legacy。保留既有启动参数，在使用 --models 的 Web 模型模式追加 `--prompts examples/prompts/messages.json --debug`，或在启动前设置 PowerShell 环境变量 `$env:WORLDSEED_PROMPTS = "examples/prompts/messages.json"`。仅调试时使用 --debug，会在本机显示含私密剧情的最近请求和响应。若使用已构建的静态站点，需在 web 目录重新执行 npm run build。去掉参数及环境变量或将 mode 改成 legacy 后重启可回退。不会开启远程权限、修改存档或切换离线 WSP 的固定回复。模型和密钥继续使用原配置。

## 调整风格

复制 examples/prompts/messages.json 到自己的配置文件，修改 instructions。id 唯一，enabled 默认 true，priority 数值高的先发，同值保留文件顺序。task 省略表示所有托管任务，可选 character、opening、summary、initialization、passage、identity、cognition。role 默认 system，也支持指定 developer，需要目标服务支持。变量 {{task}} 为任务，{{char}} 和 {{location}} 仅适用于具有角色和场景的决策请求。变量不存在会拒绝请求。配置来自可信本机文件，玩家输入无法定义模板。所有自定义条目可以整体替换，后端维护的动作、输出格式和权限约束始终保留。

在 messages 模式，托管角色决策按配置指令、任务契约、稳定资料、历史、动态资料和本轮输入组装。稳定资料保持数据角色。优先采用授权的实际发言记录，缺少时使用近期公开对话。只有当前角色的发言标记 assistant；其他角色带说话人标记。临时发言仍属于当前观察。其他任务保留其专用结构化输入，使用按任务配置的指令。JSON 与 Hybrid 的返回解析保持原样。

## 程序接口

configuredModels 创建的 OpenAI Chat Completions 兼容客户端提供 access.setPromptLayout(layout) 运行时切换，调用方可在下次请求前替换配置。文件在启动时读取，无文件监听。access.completeMessages(task, messages, signal?) 为受信任的后端入口，直接发送指定的 system、developer、user、assistant 文本消息，返回经过现有清理的文本。该入口不自动附加游戏指令，也不能直接提交游戏动作。沿用路由、授权、队列、超时与计费；使用 allow 的调用方应检查 messages。消息数量上限 512，正文合计不超过 180000 个 UTF-16 单元。未扩展工具调用、酒馆脚本或多模态。供应商能否接受连续相同角色或 developer 需要按具体接口验证。

## 对照检查

同一存档、同一输入和模型参数，先后使用 legacy 和 messages。在调试面板按发送顺序展开角色消息，比较模型输出、耗时、供应商上报的输入输出和缓存读写。分条估计按每四个 ASCII 字符约一个 Token，其他码点各约一个，未计协议开销。缓存比例按读取数除以普通输入、缓存读取和写入之和计算，零值可能来自服务未报告缓存。调试记录会脱敏和截断。各模型的质量、成本和实际缓存收益有待真机验证。
