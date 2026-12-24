import {createHash} from "node:crypto";
import {lstatSync,readFileSync,readdirSync,mkdirSync} from "node:fs";
import {dirname,join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {indexKnowledge,restoreKnowledge} from "./knowledge.ts";
import {tables,kind,validate,type Pack} from "./format.ts";

const paths=Object.keys(tables);
const empty=():Pack=>Object.fromEntries(paths.map(p=>[kind(p),[]]));
export function readPackage(root:string){
  const pack=empty();
  const allowed=paths.map(p=>p+(p==="manifest"?".json":".jsonl"));
  let bytes=0;
  function scan(dir:string,prefix:string){
    const stat=lstatSync(dir);
    if(stat.isSymbolicLink()||!stat.isDirectory()) throw Error("invalid directory "+dir);
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      const file=join(dir,entry.name), name=prefix+entry.name;
      if(entry.isDirectory() && allowed.some(p=>p.startsWith(name+"/"))){scan(file,name+"/");continue;}
      if(!entry.isFile()||!allowed.includes(name)) throw Error("unsupported file "+name);
      if((bytes+=lstatSync(file).size)>32*1024*1024) throw Error("WSP exceeds 32 MiB");
      const raw=new TextDecoder("utf-8",{fatal:true}).decode(readFileSync(file));
      const key=kind(paths[allowed.indexOf(name)]);
      const lines=key==="manifest"?[raw]:raw.split(/\r?\n/);
      for(const [i,line] of lines.entries()) if(line.trim()){
        try{pack[key].push(JSON.parse(line));}catch{throw Error(name+":"+(i+1)+" invalid JSON");}
      }
    }
  }
  scan(root,"");
  return validate(pack);
}
export function describe(pack:Pack){
  const {id,version,title}=pack.manifest[0];
  // Absent template tables must not change existing world or save pins.
  const content=Object.fromEntries(Object.entries(pack).filter(([k,v])=>v.length||!["structure","examples","tiers"].includes(k)));
  return {id,version,title,digest:createHash("sha256").update(JSON.stringify(content)).digest("hex"),
    counts:Object.fromEntries(Object.entries(pack).map(([k,v])=>[k,v.length]).filter(([,n])=>n))};
}
export function install(dir:string,file:string){
  const pack=readPackage(dir), meta=describe(pack), {id,version,title,digest}=meta;
  mkdirSync(dirname(file),{recursive:true});
  const db=new DatabaseSync(file);
  try{
    db.exec("BEGIN IMMEDIATE");
    db.exec("CREATE TABLE IF NOT EXISTS wsp_packages(id TEXT,version TEXT,title TEXT,digest TEXT,PRIMARY KEY(id,version)) STRICT;"+
      "CREATE TABLE IF NOT EXISTS wsp_records(world TEXT,version TEXT,kind TEXT,id TEXT,position INTEGER,body TEXT,PRIMARY KEY(world,version,kind,id)) STRICT");
    const old=db.prepare("SELECT digest FROM wsp_packages WHERE id=? AND version=?").get(id,version);
    if(old && old.digest!==digest) throw Error("version conflict: bump package version");
    if(!old){
      db.prepare("INSERT INTO wsp_packages VALUES(?,?,?,?)").run(id,version,title,digest);
      const write=db.prepare("INSERT INTO wsp_records VALUES(?,?,?,?,?,?)");
      for(const [key,rows] of Object.entries(pack)) for(const [i,row] of rows.entries()) write.run(id,version,key,row.id,i,JSON.stringify(row));
    }
    indexKnowledge(db,digest,pack);
    db.exec("COMMIT");
    return {...meta,installed:!old};
  }finally{db.close();}
}
export function list(file:string){
  const db=new DatabaseSync(file,{readOnly:true});
  try{return db.prepare("SELECT * FROM wsp_packages ORDER BY id, version").all();}finally{db.close();}
}
export function load(file:string,id:string,version:string){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const meta=db.prepare("SELECT digest FROM wsp_packages WHERE id=? AND version=?").get(id,version);
    if(!meta) throw Error("package version missing");
    const pack=empty();
    for(const row of db.prepare("SELECT kind,body FROM wsp_records WHERE world=? AND version=? ORDER BY position").iterate(id,version)){
      if(!Object.hasOwn(pack,String(row.kind))) throw Error("unknown record");
      pack[String(row.kind)].push(JSON.parse(String(row.body)));
    }
    if(describe(validate(pack)).digest!==meta.digest) throw Error("package digest mismatch");
    restoreKnowledge(db,String(meta.digest),pack);
    return pack;
  }finally{db.close();}
}
