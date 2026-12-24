import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname } from "node:path";
import { safeResolve } from "../../adapters/asset-pack.ts";
import { isLocalJsonRequest, readJsonBody, reply, serveFile } from "../http.ts";
import type { WebRuntime } from "../runtime.ts";

function serveDirectoryFile(
  res: ServerResponse,
  dir: string | null,
  subpath: string,
  missingError: string,
  cacheSeconds = 86400,
): true {
  if (!dir || !existsSync(dir)) return reply(res, 404, { error: missingError });
  const resolved = safeResolve(dir, subpath);
  if (!resolved) return reply(res, 403, { error: "forbidden_path" });
  return serveFile(res, resolved, cacheSeconds);
}

export async function handleAssetsAndStickers(
  rt: WebRuntime,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (rt.catalog && pathname.startsWith("/api/stickers/")) {
    if (req.method === "GET" && pathname === "/api/stickers/list") {
      return reply(res, 200, rt.catalog.result());
    }
    if (req.method === "GET" && pathname.startsWith("/api/stickers/image/")) {
      const entry = rt.catalog.image(pathname.slice("/api/stickers/image/".length));
      if (!entry) return reply(res, 404, { error: "missing_sticker" });
      res.writeHead(200, {
        "Content-Type": String(entry.mime),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=86400",
        "Content-Security-Policy": "default-src 'none'",
      });
      res.end(entry.data as Uint8Array);
      return true;
    }
    if (req.method === "POST") {
      if (!isLocalJsonRequest(req)) return reply(res, 403, { error: "invalid_origin" });
      if (pathname === "/api/stickers/import") {
        const { files } = await readJsonBody(req, 24 * 1024 * 1024);
        return reply(res, 200, rt.catalog.importFiles(files));
      }
      if (pathname === "/api/stickers/edit") {
        return reply(res, 200, rt.catalog.edit(await readJsonBody(req)));
      }
    }
    return reply(res, 404, { error: "missing_sticker_route" });
  }

  if (req.method !== "GET") return false;

  if (pathname.startsWith("/pack/")) {
    return serveDirectoryFile(res, rt.assets.assetsDir, pathname.slice("/pack/".length), "assets_not_configured");
  }
  if (pathname.startsWith("/game2-assets/")) {
    return serveDirectoryFile(res, rt.assets.game2Dir, pathname.slice("/game2-assets/".length), "game2_assets_not_configured");
  }
  if (pathname.startsWith("/extracted/")) {
    const dir = rt.dirs.extractedDir;
    if (!dir || !existsSync(dir)) return reply(res, 404, { error: "extracted_assets_not_configured" });
    const resolved = safeResolve(dir, pathname.slice("/extracted/".length));
    if (!resolved) return reply(res, 403, { error: "forbidden_path" });
    const ext = extname(resolved).toLowerCase();
    const isFont = ext === ".ttf" || ext === ".otf" || ext === ".woff2";
    const isCustomImage = pathname.startsWith("/extracted/custom/") && !isFont;
    return serveFile(res, resolved, isCustomImage ? 0 : 86400);
  }
  if (pathname.startsWith("/illustrations/")) {
    return serveDirectoryFile(res, rt.dirs.illustrationsDir, pathname.slice("/illustrations/".length), "illustrations_not_configured", 0);
  }
  if (pathname === "/api/assets-index") {
    return reply(res, 200, {
      ...rt.assets.publicIndex(),
      hasExtracted: Boolean(rt.dirs.extractedDir && existsSync(rt.dirs.extractedDir)),
      illustrations: rt.listIllustrations(),
    });
  }

  return false;
}
