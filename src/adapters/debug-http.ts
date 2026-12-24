import type { IncomingMessage, ServerResponse } from "node:http";
import type { Journal } from "./debug-journal.ts";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

async function readJournalBody(req: IncomingMessage, limit = 4096): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > limit) throw Error("body_too_large");
    chunks.push(buf);
  }
  if (total === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error("invalid_json_body");
  return parsed as Record<string, unknown>;
}

function sendJournalJson(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

export async function journalRequest(req: IncomingMessage, res: ServerResponse, journal: Journal) {
  if (req.method !== "POST") return sendJournalJson(res, 405, { error: "invalid_method" });
  if (
    req.headers["x-worldseed-debug"] !== "journal" ||
    !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")
  ) {
    return sendJournalJson(res, 403, { error: "invalid_debug_request" });
  }
  try {
    sendJournalJson(res, 200, await journal.command(await readJournalBody(req, 4096)));
  } catch {
    sendJournalJson(res, 400, { error: "journal_request_failed" });
  }
}

type Snapshot = (actor?: string) => unknown;

/** A distinct origin with no game endpoints, CORS, external fonts or persistent credentials. */
export async function startInspector(dist: string, live: Snapshot, demo?: Snapshot, journal?: Journal) {
  const key = randomBytes(32).toString("hex");
  let origin = "";
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Content-Security-Policy","default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Referrer-Policy","no-referrer");
    const fail = (status:number) => { res.writeHead(status); res.end(); };
    if ("http://" + req.headers.host !== origin) return fail(403);
    if (journal && req.url === "/api/debug/journal") {
      if (req.headers.authorization !== "Bearer " + key) return fail(401);
      if ((req.headers.origin && req.headers.origin !== origin) || req.headers["sec-fetch-site"] === "cross-site") return fail(403);
      return journalRequest(req,res,journal);
    }
    if (req.method !== "GET") return fail(405);
    try {
      const url = new URL(req.url ?? "/", origin);
      if (url.pathname === "/api/debug") {
        if ((req.headers.origin && req.headers.origin !== origin) ||
            req.headers["sec-fetch-site"] === "cross-site") return fail(403);
        if (req.headers.authorization !== "Bearer " + key) return fail(401);
        const sample = url.searchParams.get("source") === "demo";
        if (sample && !demo) return fail(404);
        const snapshot = await (sample ? demo! : live)(url.searchParams.get("actor") ?? undefined);
        const json = JSON.stringify({snapshot, demoAvailable: !!demo, journalAvailable: !!journal});
        res.writeHead(200, {"Content-Type":"application/json; charset=utf-8"});
        return res.end(json);
      }
      if (url.pathname === "/debug") {
        const entry = readFileSync(join(dist,"index.html"),"utf8").match(/src="(\/assets\/[\w.-]+\.js)"/)?.[1];
        if (!entry) return fail(503);
        res.setHeader("Content-Type","text/html; charset=utf-8");
        return res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>WorldSeed · 开发者面板</title><div id="root" data-inspector></div><script type="module" src="'+entry+'"></script></html>');
      }
      if (!/^\/assets\/[\w-]+\.(css|js)$/.test(url.pathname)) return fail(404);
      const asset = readFileSync(join(dist,url.pathname.slice(1)));
      res.setHeader("Content-Type",url.pathname.endsWith(".css") ? "text/css" : "text/javascript");
      res.end(asset);
    } catch (e) {
      fail(e instanceof Error && e.message === "save_manager_busy" ? 409 : 503);
    }
  });
  await new Promise<void>((resolve,reject) => {
    server.once("error",reject);
    server.listen(0,"127.0.0.1",resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("debug_address_invalid");
  origin = "http://127.0.0.1:" + address.port;
  return {url: origin + "/debug#" + key, close:() => new Promise<void>(resolve => server.close(() => resolve()))};
}
