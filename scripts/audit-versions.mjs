import { readFileSync, readdirSync } from "node:fs";
import { dirname, posix, sep } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(dirname(fileURLToPath(new URL("../package.json", import.meta.url))));
const files = new Map();
for (const dir of ["src","tests"]) {
  for (const name of readdirSync(dir, { recursive: true }).sort()) {
    if (!name.endsWith(".ts")) continue;
    const path = dir + "/" + name.split(sep).join("/");
    files.set(path,readFileSync(path,"utf8"));
  }
}
// Conservative static reachability. Includes type-only edges and literal dynamic imports.
const graph = new Map();
for (const [path,source] of files) {
  const imports = source.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?)["'](\.[^"']+\.ts)["']/g);
  graph.set(path,Array.from(imports,m=>posix.join(posix.dirname(path),m[1])));
}
const names = [...files.keys()];
const groups = {
  entry: ["src/cli.ts","src/web-server.ts","src/worlds/wsp/play.ts","src/worlds/wsp/cli.ts"],
  tools: names.filter(p=>p.startsWith("src/experiments/") || /^src\/[^/]+\.ts$/.test(p) && !["src/cli.ts","src/web-server.ts"].includes(p)),
  tests: names.filter(p=>p.endsWith(".test.ts")),
};
function reachable(roots) {
  const seen=new Set(roots);
  for (const file of seen) for (const dep of graph.get(file) ?? []) seen.add(dep);
  return seen;
}
const sets=Object.entries(groups).map(([key,roots])=>[key,reachable(roots)]);
console.log("# WorldSeed 版本引用清单\n\n在仓库运行 node scripts/audit-versions.mjs 可重新生成。统计包含类型引用和字符串字面量动态导入，未覆盖运行时拼接路径。未检出引用的文件仍需人工确认。");
console.log("\n## 适配层服务引用\n\n服务 | 出现标识符的文件\n---|---");
for(const [family,max] of [["COGNITION_CHECK",4],["IDENTITY_AUDIT",3],["EVIDENCE",2]]) {
  for(let i=1;i<=max;i++){
    const id=family+"_V"+i;
    const users=names.filter(p=>p.startsWith("src/adapters/")&&new RegExp("\\b"+id+"\\b").test(files.get(p)));
    console.log(id+" | "+(users.join(", ")||"未检出"));
  }
}
console.log("\n## 校园配置\n\nentry 包括 Web、CLI、WSP play 和 WSP CLI。tools 包括其他 src 顶层脚本及实验。tests 包括后端测试。静态可达不代表实际启用。\n\n文件 | 可达范围\n---|---");
for(const path of names.filter(p=>p.startsWith("src/worlds/")&&p.endsWith("-campus.ts"))) {
  console.log(path+" | "+(sets.filter(([,set])=>set.has(path)).map(([key])=>key).join(", ")||"未检出"));
}
