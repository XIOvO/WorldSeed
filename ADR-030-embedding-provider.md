# ADR-030 可选的文本向量编码服务

状态为 implemented，2026-12-12。范围仅含服务契约、OpenAI 兼容请求适配及离线验收。工作包进度见 [开发计划](DEVELOPMENT_PLAN.md)。

## 动机与边界

[ADR-004](ADR-004-memory-retrieval.md) 的候选源和上下文来源同步执行。远程编码需要异步等待、超时与取消，不能从 rank、ContextSource、命令或 reducer 发起。现有 Pi JSON 调用服务用于生成结构化内容，在本次适配中复用其可信装配方式和 SDK 的 ModelError 分类。使用 Node.js 24 内置 fetch，无新增依赖。协议依据为 [SiliconFlow 嵌入请求](https://docs.siliconflow.com/cn/api-reference/embeddings/create-embeddings) 与 [OpenAI Create embeddings](https://developers.openai.com/api/reference/resources/embeddings/methods/create)。

新增 [world.embedding.v1](src/sdk/services/embedding.ts)。服务只编码调用者选定的一批文本。调用者须在发送前确认角色可见性和外发许可，持有此服务的可信插件具备对绑定端点发送文本的能力。插件本身没有读档、读取角色、写入状态、索引、自动重试或生成提示词的职责。现有世界组合均未挂载此服务。

## 使用方式

可信装配端创建一个 profile 条目。下例展示参数含义，模型、地区端点、输出维度和版本标识均需按所用账户核对。版本标识由部署方管理，后端权重变化时必须更换。

```ts
import { openAIEmbeddings } from "./src/plugins/embedding-openai/index.ts";
import { EMBEDDING_V1, type EmbeddingV1 } from "./src/sdk/services/embedding.ts";

const entry = openAIEmbeddings({
  provider: "siliconflow-cn",
  baseUrl: "https://api.siliconflow.cn/v1",
  apiKey: trustedKey,
  model: "Qwen/Qwen3-Embedding-0.6B",
  revision: "deployment-1",
  dimensions: 1024,
  requestDimensions: true,
  timeoutMs: 15000,
});

// 在独立新组合的 consumer 之前加入 entry。consumer 声明 inject: [EMBEDDING_V1]。
// 在异步准备阶段调用，authorizedTexts 由调用方提供。
const encoder = ctx.get(EMBEDDING_V1) as EmbeddingV1;
const vectors = await encoder.embed(authorizedTexts, signal);
```

仅在受信任的程序装配处提供 HTTPS API 根地址和 Bearer 密钥。根地址应包含服务所需版本段，插件追加 /embeddings。凭据与端点不进入 profile JSON，拒绝 URL 内嵌凭据、查询、片段和 HTTP 跳转。服务商、模型、部署版本、维度和选项会参与现有组合指纹。相同维数不代表向量能互用，切换端点时必须使用相应的 provider 或 revision。现有存档仍遵守精确组合校验，不能直接给旧档加装插件。移除实验组合时使用原组合与原存档，无迁移。

## 输入、结果和失败

- 每次只发一个 JSON 请求，input 为原顺序字符串数组。限制为 1 至 64 条，每条至多 32768 个 UTF-16 码元，合计至多 131072 个码元。拒绝纯空白，保留原文。限制用于约束资源消耗，服务商的 token 限额仍由调用方处理，插件不会静默截断。
- encoding_format 为 float。dimensions 必须声明，范围 1 至 8192。默认仅用于核对返回长度，明确设置 requestDimensions 才发送该字段。返回的 model 必须与请求一致。只接受索引完整、唯一、从 0 开始的 data，按 index 还原顺序。每条向量必须能以有限且非全零的 Float32 表示。保留原始数值，调用方按选定距离算法另行归一化。
- 默认超时 15 秒，可设 1 至 60000 毫秒。调用取消、关闭、超时、网络异常或无效响应均使整批失败。错误为安全的 ModelError，HTTP 状态复用现有分类。retryable 仅提供判断，服务不重复调用。取消无法撤回已发送的内容或保证免计费。
- 未实施后台任务、缓存、批次拆分、外发同意界面、索引或自动回退。后续异步准备需核对存档分支、记忆版本、文本哈希、角色与编码空间，屏蔽迟到结果。缺少可用向量时应继续使用既有词法检索。

## 验证

运行 `npm.cmd run check` 和 `node --test tests/embedding.test.ts tests/architecture.test.ts tests/recall.test.ts`。模拟端点仅使用测试凭据与虚构文本，包含本地回环 HTTP、模型与服务替换、缺依赖及省略、响应校验、错误脱敏、限流、重定向、取消与关闭。不包含真实供应商账号、TLS 联调、费用、中文相关性或完整回合延迟验收。
