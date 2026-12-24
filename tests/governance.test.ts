import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

import { createPlayerActionSession } from "../src/adapters/player-action.ts";
import { LOCATION_V1 } from "../src/sdk/services/location.ts";
import { DIALOGUE_V1 } from "../src/sdk/services/dialogue.ts";
import {
  PLAYER_ACTION_INTERPRETER_V1,
  type PlayerActionContext,
} from "../src/sdk/services/player-action.ts";

function checkImports(file: string, source: string) {
  const imports =
    /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)["'`]([^"'`\s]+)["'`]/g;
  assert.doesNotMatch(
    source,
    /\b(?:import|require)\s*\(\s*(?!\s|["'])/,
    file + " needs static module paths",
  );
  for (const [, spec] of source.matchAll(imports)) {
    if (!spec.startsWith(".")) continue;
    const target = relative(resolve("src"), resolve(dirname(file), spec)).split(
      sep,
    );
    if (target[0] === "plugins")
      assert.ok(
        target.length === 3 && /^(index|public)\.ts$/.test(target[2]),
        file + " imports private plugin module " + spec,
      );
  }
}
test("web and adapters use public plugin entry points", () => {
  for (const dir of ["src/web", "src/adapters"]) {
    for (const name of readdirSync(dir, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (!name.endsWith(".ts")) continue;
      const path = resolve(dir, name);
      checkImports(path, readFileSync(path, "utf8"));
    }
  }
  checkImports("src/web-server.ts", readFileSync("src/web-server.ts", "utf8"));
  for (const code of [
    'import type { T } from "../plugins/a/x.ts"',
    'export * from "../plugins/a/x.ts"',
    'import("../plugins/a/x.ts")',
  ]) {
    assert.throws(
      () => checkImports("src/web/example.ts", code),
      /private plugin/,
    );
  }
});

test("only interpretation needs dialogue; confirmation still detects new events", async () => {
  let reads = 0,
    changed = false;
  const services: Record<string, unknown> = {
    [LOCATION_V1]: { view: () => ({ location: "a", exits: ["b"] }) },
    [DIALOGUE_V1]: {
      available: () => [],
      history: () => {
        reads++;
        return Array.from({ length: 8 }, (_, i) => ({
          character: "x",
          player: String(i),
          reply: "ok",
        }));
      },
    },
    [PLAYER_ACTION_INTERPRETER_V1]: {
      interpret: async (_: string, ctx: PlayerActionContext) => {
        assert.deepEqual(
          ctx.recentDialogue.map((t) => t.player),
          ["4", "5", "6", "7"],
        );
        return {
          kind: "candidate",
          action: { kind: "wait", seconds: 1 },
          speech: null,
        };
      },
    },
  };
  const session = createPlayerActionSession({
    service<T>(key: string) {
      return services[key] as T | undefined;
    },
    latestSequence: () => changed ? 1 : 0,
  });
  session.explicit({ kind: "wait", seconds: 1 });
  assert.equal(reads, 0);
  for (const mode of ["confirm", "cancel", "stale"]) {
    const result = await session.interpret("wait");
    assert.equal(result.kind, "confirmation");
    const id = result.preview.id;
    if (mode === "stale") {
      changed = true;
      assert.throws(() => session.confirm(id), /stale/);
    } else session[mode as "confirm" | "cancel"](id);
  }
  assert.equal(reads, 3);
  session.close();
});
