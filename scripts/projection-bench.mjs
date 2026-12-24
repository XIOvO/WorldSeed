import assert from "node:assert/strict";
import { boot } from "../src/host/boot.ts";
import { campus } from "../src/worlds/profiles.ts";
import { buildPlayerProjection } from "../src/adapters/web-projection.ts";
import { loadAssetPack } from "../src/adapters/asset-pack.ts";
const host = await boot(campus);
const assets = loadAssetPack(null);
try {
  for (let i = 1; i <= 1000; i++) {
    host.execute({
      id: "line" + i,
      type: "talk.say",
      payload: { character: "同桌", text: "放学后去哪里？" + i },
    });
    if (![10, 100, 500, 1000].includes(i)) continue;
    const times = [];
    let bytes = 0;
    for (let j = 0; j < 11; j++) {
      const start = performance.now();
      const view = buildPlayerProjection(campus.id, { host }, assets, null);
      bytes = Buffer.byteLength(JSON.stringify(view));
      times.push(performance.now() - start);
      assert.equal(view.transcript.length, i * 2);
    }
    console.log({ turns: i, bytes, medianMs: times.sort((a, b) => a - b)[5] });
  }
} finally {
  await host.close();
}
