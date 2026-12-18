import { readFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { configuredModels, parseModelConfig, modelRoute } from "./adapters/model-config.ts";
import { tasks, type ModelTask } from "./adapters/model-access.ts";
import { ModelError } from "./sdk/services/model-error.ts";

const template = fileURLToPath(new URL("../models.example.json", import.meta.url));
const local = fileURLToPath(new URL("../data/models.json", import.meta.url));
const offline: typeof fetch = async () => {
  const events = [
    { choices: [{ index: 0, delta: { role: "assistant", content: '{"ok":true,"id":"worldseed-1"}' }, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 80, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 20 } } },
  ];
  return new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } });
};

export async function checkModel(input: unknown, task: ModelTask, live?: { key: string; transport?: typeof fetch }) {
  const config = parseModelConfig(input);
  const { preset, model, provider } = modelRoute(config, task);
  if (live && new URL(provider.baseUrl).hostname.endsWith(".invalid")) throw Error("model_endpoint_placeholder");
  if (live && !live.key.trim()) throw Error("model_key_required");
  // A probe receives only the selected model and a fixed synthetic prompt. Never load a save or other keys.
  const access = configuredModels({
    providers: { [model.provider]: provider }, models: { [preset]: model }, tasks: { [task]: preset },
    limits: { ...config.limits, maxCalls: Math.min(1, config.limits?.maxCalls ?? 1) },
  }, () => live ? live.key : "offline-placeholder", r => r.task === task && r.preset === preset,
  live ? live.transport ?? fetch : offline);
  const start = performance.now();
  let error: string | undefined;
  try { await access.probe(task); } catch (e) {
    error = e instanceof ModelError ? e.code : "model_probe_failed";
  }
  return { mode: live ? "live" : "offline", task, preset, provider: model.provider, model: model.model,
    endpoint: provider.baseUrl, elapsedMs: Math.round(performance.now() - start), validJsonShape: !error,
    error, usage: access.usage() };
}

export async function runModelCheck(args: string[], readKey: () => string) {
  const flags = new Set<string>();
  let task: ModelTask = "character";
  let path: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flags.has(flag)) throw Error("model_arguments_invalid");
    flags.add(flag);
    if (flag === "--task") {
      const requested = args[++i];
      const value = tasks.find(t => t === requested);
      if (!value) throw Error("model_arguments_invalid");
      task = value;
    } else if (flag === "--config") {
      path = args[++i];
      if (!path || path.startsWith("-")) throw Error("model_arguments_invalid");
    } else if (!["--init", "--live", "--list", "--target"].includes(flag)) throw Error("model_arguments_invalid");
  }
  if (flags.has("--init")) {
    if (flags.size !== 1 || existsSync(local)) throw Error("model_init_refused");
    mkdirSync(dirname(local), { recursive: true });
    writeFileSync(local, readFileSync(template), { flag: "wx" });
    console.log("已创建本地配置", local);
    return true;
  }
  const live = flags.has("--live");
  if ([live, flags.has("--list"), flags.has("--target")].filter(Boolean).length > 1) throw Error("model_arguments_invalid");
  const file = path ?? (existsSync(local) || live || flags.has("--target") ? local : template);
  const config = parseModelConfig(JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")));
  if (flags.has("--target")) {
    const { model, provider } = modelRoute(config, task);
    if (new URL(provider.baseUrl).hostname.endsWith(".invalid")) throw Error("model_endpoint_placeholder");
    console.log("将向以下地址发送一次固定的 JSON 测试请求", provider.baseUrl + "/chat/completions", task, model.model);
    return true;
  }
  if (flags.has("--list")) {
    console.table(tasks.filter(t => config.tasks?.[t] || config.defaultModel).map(t => {
      const { preset, model, provider } = modelRoute(config, t);
      return { task: t, preset, provider: model.provider, model: model.model, endpoint: provider.baseUrl,
        currency: model.pricing?.currency ?? (model.usdPerMillion ? "USD" : "未定价") };
    }));
    return true;
  }
  const result = await checkModel(config, task, live ? { key: readKey() } : undefined);
  console.log(live ? "真实连接测试，费用为配置估算" : "离线模拟，耗时及用量仅用于检查流程");
  console.log(result.task, result.model, result.endpoint, result.elapsedMs + " ms");
  console.log(result.validJsonShape ? "JSON 结构符合预期" : "未通过检查", result.error ?? "");
  const row = result.usage.tasks[0];
  if (row) {
    if (row.missingUsage) console.log("接口未返回有效 Token 用量");
    else console.log("普通输入", row.input, "缓存读取", row.cacheRead, "缓存写入", row.cacheWrite, "输出", row.output);
    const pricing = config.models[result.preset].pricing;
    if (row.missingUsage && pricing?.mode !== "request") console.log("缺少用量，费用未知");
    else if (row.estimatedUsd !== null) console.log("预估费用 USD", row.estimatedUsd);
    else if (row.estimatedCny !== null) console.log("预估费用 CNY", row.estimatedCny);
    else console.log("未配置单价，仅统计用量");
  }
  return result.validJsonShape;
}

if (import.meta.main) {
  try {
    if (!await runModelCheck(process.argv.slice(2), () => process.env.WORLDSEED_PROBE_KEY ?? "")) process.exitCode = 1;
  } catch (e) {
    const code = e instanceof Error && /^(model|pi)_[a-z_]+$/.test(e.message) ? e.message : "model_file_unreadable";
    console.error(code, "请检查本地配置、任务和参数。首次配置请使用 --init。");
    process.exitCode = 1;
  }
}
