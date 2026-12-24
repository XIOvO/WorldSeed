import type { IncomingMessage, ServerResponse } from "node:http";
import type { KeyPatch } from "../../adapters/web-models.ts";
import { isLocalJsonRequest, isLocalOrigin, readJsonBody, reply } from "../http.ts";
import type { WebRuntime } from "../runtime.ts";

export async function handleModelsAndPrompts(
  rt: WebRuntime,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (pathname.startsWith("/api/models/")) {
    if (req.method === "GET" && pathname === "/api/models/config") {
      return reply(res, 200, rt.modelsStore.publicView());
    }
    if (req.method === "POST") {
      if (!isLocalJsonRequest(req)) return reply(res, 403, { error: "invalid_origin" });
      if (pathname === "/api/models/preset") {
        const {id, model} = await readJsonBody(req, 16384);
        const updated = rt.modelsStore.savePreset(id, model);
        let runtimeWarning: string | undefined;
        if (updated.config.activeMode === "model") {
          try { runtimeWarning = (await rt.hotReloadFromUi()).warning; }
          catch { runtimeWarning = "运行时更新失败，请重启服务"; }
        }
        return reply(res, 200, { ...updated, runtimeWarning });
      }
      if (pathname === "/api/models/list") {
        const body = await readJsonBody(req, 16384);
        try {
          return reply(res, 200, { models: await rt.modelsStore.listModels(body, rt.options.modelTestTransport) });
        } catch (error) {
          const code = error instanceof Error ? error.message : "";
          const reason = code === "provider_changed" ? "地址已更改，请为新地址重新输入密钥" :
            code === "key_required" ? "请填写 API Key" :
            /^provider_40[13]$/.test(code) ? "密钥无效或无模型列表权限" :
            code === "provider_404" ? "供应商未找到 /models，请检查 Base URL 是否误填了完整对话地址" :
            code === "provider_429" ? "供应商请求频率受限，请稍后再试" :
            code === "invalid_response" ? "供应商返回的格式不兼容，请手动填写模型 ID" :
            error instanceof Error && error.name === "TimeoutError" ? "供应商连接超时，请检查网络后重试" :
            code.startsWith("model_url") ? "请检查 Base URL" : "无法读取模型列表，请检查地址或手动填写模型 ID";
          return reply(res, 200, { models: [], reason });
        }
      }
      if (pathname === "/api/models/config") {
        const body = await readJsonBody(req);
        const updated = rt.modelsStore.save(body.config, body.keys as KeyPatch | undefined);
        const reload = await rt.hotReloadFromUi();
        return reply(res, 200, {
          ...updated,
          activeRuntimeMode: rt.runtimeMode,
          ...(reload.warning ? { runtimeWarning: reload.warning } : {}),
        });
      }
      if (pathname === "/api/models/test") {
        const body = await readJsonBody(req);
        const kind = body.kind;
        if (kind !== "llm" && kind !== "decision" && kind !== "embedding") {
          return reply(res, 400, { error: "invalid_test_kind" });
        }
        const preset = typeof body.preset === "string" ? body.preset : undefined;
        return reply(res, 200, await rt.modelsStore.testConnection({ kind, preset }, rt.options.modelTestTransport));
      }
    }
    return reply(res, 404, { error: "missing_model_route" });
  }

  if (pathname === "/api/prompts" || pathname.startsWith("/api/prompts/")) {
    if (req.method === "GET" && pathname === "/api/prompts") {
      return reply(res, 200, { ...rt.promptStore.view(), appliedLive: Boolean(rt.modelAccess) });
    }
    if (!isLocalOrigin(req)) return reply(res, 403, { error: "invalid_origin" });

    if (req.method === "PUT" && pathname === "/api/prompts") {
      if (!isLocalJsonRequest(req)) return reply(res, 403, { error: "invalid_origin" });
      const body = await readJsonBody(req);
      const updated = rt.promptStore.applyLayout(
        body.layout ?? body,
        typeof body.activePresetId === "string" ? body.activePresetId : null,
      );
      return reply(res, 200, { ...updated, appliedLive: rt.trySetPromptLayout(updated.active) });
    }

    if (req.method === "POST" && pathname === "/api/prompts/presets") {
      if (!isLocalJsonRequest(req)) return reply(res, 403, { error: "invalid_origin" });
      const body = await readJsonBody(req);
      const updated = rt.promptStore.savePreset({
        id: typeof body.id === "string" ? body.id : undefined,
        name: String(body.name ?? ""),
        description: typeof body.description === "string" ? body.description : "",
        layout: body.layout,
        apply: Boolean(body.apply),
      });
      const appliedLive = Boolean(body.apply) && rt.trySetPromptLayout(updated.active);
      return reply(res, 200, { ...updated, appliedLive });
    }

    if (req.method === "DELETE" && pathname.startsWith("/api/prompts/presets/")) {
      const presetId = decodeURIComponent(pathname.slice("/api/prompts/presets/".length));
      const updated = rt.promptStore.deletePreset(presetId);
      return reply(res, 200, { ...updated, appliedLive: Boolean(rt.modelAccess) });
    }

    return reply(res, 404, { error: "missing_prompt_route" });
  }

  return false;
}
