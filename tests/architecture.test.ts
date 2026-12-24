import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";

const root = resolve("src");
function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(directory, entry.name)) : entry.name.endsWith(".ts") ? [join(directory, entry.name)] : []);
}
test("architecture: kernel and SDK never import concrete plugins; plugins depend only on SDK and their own package", () => {
  for (const file of files(root)) {
    const parts = relative(root, file).split(sep);
    const source = readFileSync(file, "utf8");
    if (!["kernel", "sdk", "plugins", "host"].includes(parts[0])) continue;
    // All project imports are statically analyzable; dynamic imports require a separate reviewed boundary.
    assert.doesNotMatch(source, /\b(?:import|require)\s*\(/, file);
    const imports = [...source.matchAll(/(?:\bfrom\s*|\bimport\s*)["']([^"']+)["']/g)].map(match => match[1]);
    for (const specifier of imports) {
      if (!specifier.startsWith(".")) {
        const reviewedPi = parts[0] === "plugins" && parts[1] === "decision-pi" && specifier === "@earendil-works/pi-ai";
        assert.ok(parts[0] === "kernel" ? specifier.startsWith("node:") : parts[0] === "host" ? specifier === "@deepseek-ai/cordis" || specifier.startsWith("node:") : specifier === "@deepseek-ai/cordis" || reviewedPi, `${file}: external ${specifier}`);
        continue;
      }
      const target = relative(root, resolve(dirname(file), specifier)).split(sep);
      const allowed = parts[0] === "kernel" ? ["kernel", "sdk"].includes(target[0]) : parts[0] === "host" ? ["host", "kernel", "sdk"].includes(target[0]) : parts[0] === "sdk" ? target[0] === "sdk" : target[0] === "sdk" || (target[0] === "plugins" && target[1] === parts[1]);
      assert.ok(allowed, `${file}: forbidden dependency ${specifier}`);
    }
  }
});

test("architecture lock: existing kernel, host and SDK cannot drift silently", () => {
  const lock = JSON.parse(readFileSync("architecture-lock.json", "utf8")) as { version: number; files: Record<string, string> };
  assert.equal(lock.version, 1);
  for (const directory of ["kernel", "host"]) {
    for (const file of files(join(root, directory))) assert.ok(Object.hasOwn(lock.files, `src/${relative(root, file).split(sep).join("/")}`), `Unreviewed foundational file: ${file}`);
  }
  for (const [path, expected] of Object.entries(lock.files)) {
    const actual = createHash("sha256").update(readFileSync(path, "utf8").replace(/\r\n/g, "\n")).digest("hex");
    assert.equal(actual, expected, `${path}: frozen contract changed; require approved ADR, not an automatic lock update`);
  }
});

test("web layer boundary: src/web has no IP-specific world names or imports", () => {
  const ipTerms = /雪乃|结衣|八幡|oregairu|chiba|千叶|总武|奉仕部/i;
  for (const file of files(join(root, "web"))) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, ipTerms, `${file}: IP-specific identifier belongs in src/worlds, not src/web`);
    const imports = [...source.matchAll(/(?:\bfrom\s*|\bimport\s*)["']([^"']+)["']/g)].map(m => m[1]);
    for (const specifier of imports) {
      if (!specifier.startsWith(".")) continue;
      const target = relative(root, resolve(dirname(file), specifier)).split(sep);
      assert.notEqual(target[0], "kernel", `${file}: web must not import kernel directly (${specifier})`);
      assert.notEqual(target[0], "host", `${file}: web must not import host directly (${specifier})`);
    }
  }
});
