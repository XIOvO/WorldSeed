import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { importCanon } from "./adapters/canon/import.ts";

const [manifest, output] = process.argv.slice(2);
if (!manifest || !output || process.argv.length !== 4) {
  console.error("Usage: node src/canon-import.ts manifest.json new.sqlite");
  process.exitCode = 2;
} else {
  try {
    const plan = JSON.parse(readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""));
    const report = await importCanon(plan, output, dirname(resolve(manifest)));
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    // Do not print parser input, book paths or excerpts.
    const message = error instanceof Error ? error.message : "";
    console.error(/^[a-z_]+$/.test(message) ? message : "canon_import_failed");
    process.exitCode = 1;
  }
}
