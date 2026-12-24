import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {unzipSync} from "fflate";
import {join} from "node:path";
import {mkdirSync} from "node:fs";
import type {StickerItem} from "../plugins/phone/public.ts";

const invalid=(reason:string):never=>{throw Error("invalid_sticker_"+reason)};
const maxFile=4*1024*1024;
type Meta={label:string;tags:string[]};
type Entry=Meta & {bytes:Buffer;mime:string;id:string};
type Item=StickerItem & {favorite:boolean;active:boolean};
const clean=(s:string)=>s.normalize("NFC").replace(/[\x00-\x1f\x7f]/g," ").trim();
function tags(v:unknown) {
  const values=Array.isArray(v)?v:typeof v==="string"?v.split(/[,，、;；|]+/):[];
  return [...new Set(values.filter((s):s is string=>typeof s==="string").map(s=>clean(s).slice(0,32)).filter(Boolean))].slice(0,12);
}
function imageMime(b:Buffer) {
  if(b.length<24 || b.length>maxFile) return invalid("size");
  function dims(w:number,h:number,mime:string){
    if (!w || !h || w>4096 || h>4096 || w*h>12_000_000) return invalid("dimensions");
    return "image/"+mime;
  }
  if(b.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex")) && b.toString("ascii",12,16)==="IHDR" &&
     b.toString("ascii",b.length-8,b.length-4)==="IEND")return dims(b.readUInt32BE(16),b.readUInt32BE(20),"png");
  if(/^GIF8[79]a$/.test(b.toString("ascii",0,6)) && b.at(-1)===59)return dims(b.readUInt16LE(6),b.readUInt16LE(8),"gif");
  if(b.toString("ascii",0,4)==="RIFF" && b.toString("ascii",8,12)==="WEBP" && b.readUInt32LE(4)+8===b.length){
    const kind=b.toString("ascii",12,16);
    if(kind==="VP8X" && b.length>=30) return dims(1+b.readUIntLE(24,3),1+b.readUIntLE(27,3),"webp");
    if(kind==="VP8L" && b.length>=25) return dims(1+(b.readUInt32LE(21)&16383),1+((b.readUInt32LE(21)>>14)&16383),"webp");
    if(kind==="VP8 " && b.length>=30)return dims(b.readUInt16LE(26)&16383,b.readUInt16LE(28)&16383,"webp");
  }
  if(b.readUInt16BE(0)===0xffd8 && b.readUInt16BE(b.length-2)===0xffd9){
    for(let i=2;i+9<b.length && b[i]===255;){
      const marker=b[i+1],len=b.readUInt16BE(i+2);
      if(len<2 || i+2+len>b.length)break;
      if([192,193,194].includes(marker))return dims(b.readUInt16BE(i+7),b.readUInt16BE(i+5),"jpeg");
      i+=2+len;
    }
  }
  return invalid("format");
}

function csv(text:string){
  const rows:string[][]=[];let row:string[]=[],cell="",quoted=false;
  for(let i=0;i<=text.length;i++){
    const c=text[i]??"\n";
    if(c==='"'){
      if(quoted && text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;
    }else if(!quoted && (c==="," || c==="\n")){
      row.push(cell.trim());cell="";
      if(c==="\n"){if(row.some(Boolean))rows.push(row);row=[];}
    }else cell+=c;
  }
  if(quoted)return invalid("csv");
  const header=rows.shift()?.map(x=>x.toLowerCase())??[];
  return rows.map(r=>Object.fromEntries(header.map((h,i)=>[h,r[i]])));
}
const safe=(s:string)=>!!s && s.length<300 && !s.startsWith("/") && !s.includes("\\") &&
 !s.split("/").some(x=>x===".." || x==="." || /[:\x00]/.test(x));
function unpack(data:Buffer){
  let total=0,count=0;
  const names=new Set<string>();
  const files=unzipSync(data,{filter:f=>{
    if(++count>512 || !safe(f.name) || names.has(f.name))return invalid("archive");
    names.add(f.name);
    if(!/\.(png|gif|webp|jpe?g|json|csv)$/i.test(f.name) || f.name.startsWith("__MACOSX/"))return false;
    if(f.originalSize>maxFile || (total+=f.originalSize)>24*1024*1024 ||
      f.originalSize>Math.max(1024,300*f.size))return invalid("size");
    return true;
  }});
  const index=new Map<string,Meta>();
  for(const [name,bytes] of Object.entries(files)){
    if(!/\.(json|csv)$/i.test(name))continue;
    if(bytes.length>512*1024)return invalid("metadata");
    const text=new TextDecoder().decode(bytes);
    const source=/\.csv$/i.test(name)?csv(text):JSON.parse(text);
    const rows=Array.isArray(source)?source:source?.stickers??source?.items??
      (source?.path||source?.file?[source]:[]);
    if(!Array.isArray(rows) || rows.length>512)return invalid("metadata");
    for(const row of rows){
      if(!row || typeof row!=="object")continue;
      const path=row.path??row.file??row.filename??row["文件名"]??row.name;
      if(typeof path!=="string" || !safe(path))continue;
      const label=row.label??row.name??row["名称"]??row.metadata?.cldr??"";
      const meta={label:typeof label==="string"?clean(label).slice(0,40):"",
        tags:tags(row.tags??row["标签"]??row.keywords??row.metadata?.keywords??row.category)};
      index.set(name.slice(0,name.lastIndexOf("/")+1)+path,meta);
    }
  }
  return Object.entries(files).filter(([name])=>/\.(png|gif|webp|jpe?g)$/i.test(name)).map(([path,b])=>({
    name:path,bytes:Buffer.from(b),meta:index.get(path)??index.get(path.replace(/\.[^.]+$/,""))
  }));
}
function decode(input:unknown):Entry[] {
  if(!Array.isArray(input)||!input.length||input.length>100)return invalid("count");
  const out:Entry[]=[];
  let total=0;
  for(const file of input){
    if(typeof file?.name!=="string" || !safe(file.name) || typeof file.data!=="string")return invalid("file");
    const data=Buffer.from(file.data,"base64");
    const archive=/\.zip$/i.test(file.name);
    if(archive && input.length!==1)return invalid("archive");
    const files=archive?unpack(data):[{name:file.name,bytes:data,meta:{label:typeof file.label==="string"?clean(file.label):"",tags:tags(file.tags)}}];
    for(const {name,bytes,meta} of files){
      if(out.length>=100 || (total+=bytes.length)>24*1024*1024)return invalid("size");
      const stem=clean(name.split("/").at(-1)!.replace(/\.[^.]+$/,"").replace(/[_-]+/g," ")).slice(0,40);
      const label=meta?.label||stem||"未命名";
      if(label.length>40)return invalid("label");
      out.push({id:"usr_"+createHash("sha256").update(bytes).digest("hex").slice(0,28),
        label,tags:meta?.tags.length?meta.tags:tags(label.split(/\s+/)),bytes,mime:imageMime(bytes)});
    }
  }
  if(!out.length)return invalid("empty");
  return out;
}

/** Separate local asset catalog. No world facts or save connections. */
export function openStickers(root:string,actors:string[]){
  mkdirSync(root,{recursive:true});
  const db=new DatabaseSync(join(root,"stickers.sqlite"));
  db.exec("CREATE TABLE IF NOT EXISTS stickers (id TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL, meta TEXT NOT NULL)");
  const all=db.prepare("SELECT meta FROM stickers ORDER BY rowid DESC");
  const get=db.prepare("SELECT mime,data FROM stickers WHERE id=?");
  const add=db.prepare("INSERT OR IGNORE INTO stickers VALUES (?,?,?,?)");
  const update=db.prepare("UPDATE stickers SET meta=? WHERE id=?");
  const load=()=>all.all().map(r=>JSON.parse(String(r.meta)) as Item);
  let items=load();
  const result=()=>({actors,items:items.map(i=>({...i,src:"/api/stickers/image/"+i.id}))});
  return {
    result, list:()=>items, image:(id:string)=>get.get(id),
    importFiles(input:unknown){
      let rows:Entry[];
      try{rows=decode(input);}catch(e){if(e instanceof Error && e.message.startsWith("invalid_sticker_"))throw e;return invalid("archive");}
      let imported=0;
      db.exec("BEGIN IMMEDIATE");
      try{
        for(const {id,mime,bytes,label,tags} of rows){
          imported+=Number(add.run(id,mime,bytes,JSON.stringify({id,label,tags,actors:null,active:true,favorite:false})).changes);
        }
        db.exec("COMMIT");
      }catch(e){db.exec("ROLLBACK");throw e;}
      items=load();
      return {...result(),imported,duplicates:rows.length-imported};
    },
    edit(b:Record<string,unknown>){
      const {id,label,active,favorite,actors:allowed}=b;
      if(typeof id!=="string"||!items.some(i=>i.id===id)||typeof label!=="string"||!clean(label)||label.length>40||
        typeof active!=="boolean"||typeof favorite!=="boolean"||!(allowed===null||Array.isArray(allowed)&&
          allowed.length<=actors.length&&allowed.every(a=>actors.includes(a))))return invalid("edit");
      update.run(JSON.stringify({id,label:clean(label),tags:tags(b.tags),actors:allowed,active,favorite}),id);
      items=load();return result();
    },
    close:()=>db.close()
  };
}
