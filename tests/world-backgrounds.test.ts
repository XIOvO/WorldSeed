import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAssetPack } from "../src/adapters/asset-pack.ts";

test("world aliases stay local and do not override manifest names", t => {
  const dir = mkdtempSync(join(tmpdir(),"ws-backgrounds-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,"manifest.json"), JSON.stringify({
    characters:{}, backgrounds:{
      a:{name_en:"Hall",variants:{day:"a.png"}},
      b:{variants:{day:"b.png"}}
    }
  }));
  const first=loadAssetPack(dir,null,{room:"a"});
  const second=loadAssetPack(dir,null,{room:"b",hall:"b"});
  assert.equal(first.resolveBackgroundUrl("Room","night"),"/pack/a.png");
  assert.equal(second.resolveBackgroundUrl("room","day"),"/pack/b.png");
  assert.equal(second.resolveBackgroundUrl("hall","day"),"/pack/a.png");
  assert.equal(loadAssetPack(dir).resolveBackgroundUrl("room","day"),null);
});
