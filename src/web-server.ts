import { existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { safeResolve } from "./adapters/asset-pack.ts";
import { journalFailure } from "./adapters/debug-journal.ts";
import { journalRequest } from "./web/journal-route.ts";
import { inspectWorld } from "./adapters/debug-panel.ts";
import { startInspector } from "./adapters/debug-http.ts";
import { applyLocalCors, sendJson, serveFile } from "./web/http.ts";
import { createWebRuntime, type WebServerOptions } from "./web/runtime.ts";
import { handleAssetsAndStickers } from "./web/routes/assets.ts";
import { handleGameplay } from "./web/routes/gameplay.ts";
import { handleModelsAndPrompts } from "./web/routes/models-prompts.ts";
import { handlePhone } from "./web/routes/phone.ts";
import { handleSavesAndOpening } from "./web/routes/saves-opening.ts";
import { oregairuWebWorld } from "./worlds/oregairu-web.ts";

export type { WebServerOptions };

export async function startWebServer(options: WebServerOptions = {}) {
  const port = options.port ?? 3000;
  const rt = await createWebRuntime(options, options.world ?? oregairuWebWorld);

  const server = createServer(async (req, res) => {
    if (req.url === "/api/debug/journal") {
      const local = "127.0.0.1:" + req.socket.localPort;
      if (!rt.journal) return void sendJson(res,404,{error:"not_found"});
      if (req.headers.host !== local || (req.headers.origin && req.headers.origin !== "http://"+local) ||
          req.headers["sec-fetch-site"] === "cross-site") return void sendJson(res,403,{error:"invalid_origin"});
      return journalRequest(req,res,rt.journal);
    }
    applyLocalCors(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${rt.host}:${port}`);
    const pathname = url.pathname;

    const handle = async () => {
    try {
      if (await handleModelsAndPrompts(rt, req, res, pathname)) return;
      if (await handleAssetsAndStickers(rt, req, res, pathname)) return;
      if (await handleSavesAndOpening(rt, req, res, url)) return;
      if (await handlePhone(rt, req, res, pathname)) return;
      if (await handleGameplay(rt, req, res, url)) return;

      if (req.method === "GET" && existsSync(rt.webDistDir)) {
        const target = pathname === "/" ? "index.html" : pathname.slice(1);
        const resolved = safeResolve(rt.webDistDir, target);
        if (resolved && existsSync(resolved) && statSync(resolved).isFile()) {
          serveFile(res, resolved, target === "index.html" ? 0 : 3600);
          return;
        }
        const indexHtml = join(rt.webDistDir, "index.html");
        if (existsSync(indexHtml)) {
          serveFile(res, indexHtml, 0);
          return;
        }
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (error) {
      const code = error instanceof Error ? error.message : "internal_error";
      const status = code.includes("busy") ? 409 : code.includes("invalid") || code.includes("required") ? 400 : 500;
      journalFailure(code);
      sendJson(res, status, { error: code });
    }
    };
    if (rt.journal && req.method === "POST") {
      return rt.journal.run(pathname, rt.profile.id, () => rt.saves.current()?.number ?? null, () => res.statusCode, handle);
    }
    await handle();
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, rt.host, () => resolveListen());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  let inspector: Awaited<ReturnType<typeof startInspector>> | undefined;
  if (options.debug) {
    try {
      inspector = await startInspector(
        rt.webDistDir,
        actor => rt.saves.use(game => inspectWorld(
          game.host,
          game.trace!,
          rt.contactActors,
          rt.saves.current()?.number ?? null,
          actor,
          Boolean(game.opening && !game.opening.current()),
        )),
        rt.demo,
        rt.journal,
      );
    } catch (error) {
      server.close();
      try { await rt.saves.close(); } finally { rt.catalog?.close(); await rt.decisions.close(); }
      throw error;
    }
  }

  return {
    debugUrl: inspector?.url,
    host: rt.host,
    port: actualPort,
    url: `http://${rt.host}:${actualPort}`,
    assetsLoaded: Boolean(rt.assets.manifest),
    lipSyncCount: rt.assets.lipSyncCount,
    async close() {
      await inspector?.close();
      await new Promise<void>(resolveClose => server.close(() => resolveClose()));
      await rt.journal?.flush();
      try { await rt.saves.close(); } finally { rt.catalog?.close(); await rt.decisions.close(); }
    },
  };
}

function readArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const isMain = process.argv[1]?.replace(/\\/g, "/").endsWith("/src/web-server.ts");
if (isMain) {
  const port = Number(readArg("--port") ?? process.env.WORLDSEED_PORT ?? 3000);
  const assetsDir = readArg("--assets") ?? process.env.WORLDSEED_ASSETS_DIR ?? null;
  const game2Dir = readArg("--game2") ?? process.env.WORLDSEED_GAME2_DIR ?? null;
  const extractedDir = readArg("--extracted") ?? process.env.WORLDSEED_EXTRACTED_DIR ?? null;
  const illustrationsDir = readArg("--illustrations") ?? process.env.WORLDSEED_ILLUSTRATIONS_DIR ?? null;
  const modelsConfigPath = readArg("--models") ?? process.env.WORLDSEED_MODELS_CONFIG ?? null;
  const allowRemote = process.argv.includes("--allow-remote");
  const rawProtocol = readArg("--protocol");
  const protocol = rawProtocol === "hybrid" || rawProtocol === "json" ? rawProtocol : undefined;
  const instance = await startWebServer({
    debug: process.argv.includes("--debug"),
    debugDemo: process.argv.includes("--debug-demo"),
    demoProtocol: process.argv.includes("--hybrid-demo") ? "hybrid" : "json",
    hybridStage: process.argv.includes("--hybrid-stage"),
    modelsConfigPath,
    promptLayoutPath: readArg("--prompts") ?? process.env.WORLDSEED_PROMPTS,
    allowRemote,
    protocol,
    legacyPhone: process.argv.includes("--legacy-phone"),
    port,
    assetsDir,
    game2Dir,
    extractedDir,
    illustrationsDir,
  });
  if (instance.debugUrl) console.log("开发者面板（仅本机，请勿分享）", instance.debugUrl);
  console.log(`WorldSeed Web Bridge running at ${instance.url}`);
  console.log(`Assets: ${instance.assetsLoaded ? "loaded" : "none (fallback mode)"} · Lip-sync entries: ${instance.lipSyncCount}`);
  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
