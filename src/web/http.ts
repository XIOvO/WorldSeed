import { journalInput } from "../adapters/debug-journal.ts";
import { createReadStream, existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname } from "node:path";

/** Generic HTTP helpers for the local Web bridge. No world, plugin or game knowledge. */

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function sendJson(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

/** Same as sendJson, returning `true` so route handlers can `return reply(...)`. */
export function reply(res: ServerResponse, status: number, body: unknown): true {
  sendJson(res, status, body);
  return true;
}

export function serveFile(res: ServerResponse, filePath: string, cacheSeconds = 3600): true {
  if (!existsSync(filePath)) return reply(res, 404, { error: "not_found" });
  const stat = statSync(filePath);
  if (!stat.isFile()) return reply(res, 404, { error: "not_found" });
  const mime = MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": mime,
    "Content-Length": stat.size,
    "Cache-Control": cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : "no-store",
  });
  createReadStream(filePath).pipe(res);
  return true;
}

export async function readJsonBody(req: IncomingMessage, limit = 256 * 1024): Promise<Record<string, unknown>> {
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
  journalInput(parsed as Record<string,unknown>);
  return parsed as Record<string, unknown>;
}

export function applyLocalCors(req: IncomingMessage, res: ServerResponse) {
  const origin = req.headers.origin;
  if (origin && LOCAL_ORIGIN.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
}

/** A missing Origin (same-origin / CLI) is allowed; a foreign Origin is not. */
export function isLocalOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  return !origin || LOCAL_ORIGIN.test(origin);
}

/** Guard for state-changing settings routes: JSON content type and local Origin. */
export function isLocalJsonRequest(req: IncomingMessage, strict = false): boolean {
  const type = req.headers["content-type"] ?? "";
  const json = strict ? /^application\/json(?:\s*;|$)/i.test(type) : type.startsWith("application/json");
  return json && isLocalOrigin(req);
}

export function sendSse(res: ServerResponse, event: string, data: unknown) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((r): r is string => typeof r === "string" && r.trim().length > 0)
    : [];
}

export function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
