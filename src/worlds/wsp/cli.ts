import {existsSync,mkdtempSync,rmSync,cpSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {install,list,load,describe,readPackage} from "./store.ts";
import {simulate} from "./demo.ts";
import {searchKnowledge} from "./knowledge.ts";

const [op,arg,version,branch]=process.argv.slice(2);
const db=process.env.WSP_DB || "data/world-packages.sqlite";
async function run(){
  if(op==="list") return existsSync(db)?list(db):[];
  if(op==="cif-demo"){
    const temp=mkdtempSync(join(tmpdir(),"wsp-cif-demo-"));
    try{
      const root=join(temp,"pack"),file=join(temp,"session.sqlite");
      cpSync("examples/wsp-runtime",root,{recursive:true});
      cpSync("examples/cif-library",root,{recursive:true});
      const {openSession}=await import("./session.ts");
      const session=await openSession(readPackage(root),"morning",file);
      let brief;
      try{
        await session.game.opening!.confirm({name:"冬"});
        await session.cif!.generate({id:"yu",role:"社团负责人",level:"light"},async(_,input)=>{
          brief=JSON.parse(input);
          const lines:Record<string,string>={"self-model":"灯影社负责人，习惯分工协作。",motivation:"想让社员都有机会参与展演。",expression:"先听完建议，再简短确认下一步。"};
          return brief.missing.map(({section}:{section:string})=>({section,text:lines[section]}));
        });
      }finally{await session.game.close();}
      const reopened=await openSession(readPackage(root),"morning",file);
      try{return {mode:"offline-fixed",brief,saved:reopened.cif!.read("yu")};}
      finally{await reopened.game.close();}
    }finally{rmSync(temp,{recursive:true,force:true});}
  }
  if(op==="search"){
    const [role,...words]=process.argv.slice(6);
    if(!arg||!version||!branch||!role||!words.length) throw Error("expected world version preset gm|actor-id query");
    return searchKnowledge(load(db,arg,version),branch,words.join(" "),role==="gm"?undefined:role);
  }
  if(op==="demo"){
    if(arg&&!version) throw Error("expected world id and version");
    const mode=branch??"paper";
    if(mode!=="paper"&&mode!=="online"&&mode!=="expire"&&mode!=="decline") throw Error("unknown branch");
    if(arg) return simulate(load(db,arg,version),mode);
    const temp=mkdtempSync(join(tmpdir(),"worldseed-demo-"));
    try{
      const file=join(temp,"demo.sqlite");
      const {id,version}=install("examples/wsp",file);
      return await simulate(load(file,id,version));
    }finally{rmSync(temp,{recursive:true,force:true});}
  }
  if(!arg) throw Error("expected package directory");
  if(op==="import") return install(arg,db);
  const pack=readPackage(arg);
  if(op==="validate") return describe(pack);
  if(op==="preview") return {...describe(pack),presets:pack.presets,flags:pack.flags,hooks:pack.hooks,outcomes:pack.outcomes};
  throw Error("unknown operation");
}
try{console.log(JSON.stringify(await run(),null,2));}
catch(e){console.error(e instanceof Error?e.message:String(e)); process.exitCode=1;}
