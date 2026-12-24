import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {zipSync,strToU8} from "fflate";
import {startWebServer} from "../src/web-server.ts";
import {openStickers} from "../src/adapters/stickers.ts";
import {withSocialPhone} from "../src/worlds/phone.ts";
import {demoPhone} from "../src/phone-demo.ts";
import {openPlayerWorld} from "../src/adapters/player-world.ts";
import {shortlist} from "../src/plugins/phone/catalog.ts";

const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
const raw={name:"冒泡_路过.png",data:png.toString("base64")};
const pack=(entries:Record<string,Uint8Array>)=>[{name:"pack.zip",data:Buffer.from(zipSync(entries)).toString("base64")}];

test("ZIP names, JSON and CSV, invalid imports atomic, no file paths from metadata",t=>{
  const dir=mkdtempSync(join(tmpdir(),"stickers-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const lib=openStickers(dir,[]);
  try{
    assert.throws(()=>lib.importFiles([raw,{name:"bad.png",data:"AA=="}]));
    assert.throws(()=>lib.importFiles(pack({"../bad.png":png})));
    assert.equal(lib.list().length,0);
    const result=lib.importFiles(pack({"icons/a.png":png,"stickers.json":strToU8(JSON.stringify({stickers:[
      {path:"icons/a.png",label:"冒泡",tags:["路过","调皮"]}]}))}));
    assert.equal(result.imported,1);
    assert.equal(result.items[0].label,"冒泡");
    assert.deepEqual(result.items[0].tags,["路过","调皮"]);
    assert.equal(lib.importFiles([raw]).duplicates,1);
    assert.equal(lib.list()[0].label,"冒泡");
  }finally{lib.close()}
  const csv=openStickers(join(dir,"csv"),[]);
  try{
    const result=csv.importFiles(pack({"dir/a.png":png,"dir/index.csv":strToU8('file,label,tags\na.png,你好,"问候,早安"')}));
    assert.deepEqual(result.items[0].tags,["问候","早安"]);
  }finally{csv.close()}
});

test("CIF decision input only gets authorized labels, not source blobs, paths or other actors' stickers",async()=>{
  const prompts=new Map<string,string>();
  const items=[{id:"usr_123",label:"专用标签",tags:["特别开心"],actors:["同桌"],active:true,favorite:false}];
  const game=await openPlayerWorld(withSocialPhone(demoPhone((actor,p)=>prompts.set(actor,p)),()=>items));
  try{
    await game.opening!.confirm({name:"新生",relationship:"new-student","private-note":"无"});
    const p=game.phone!;
    await p.addContact("同桌");await p.addContact("班长");await p.group("群聊",["同桌","班长"]);
    await p.send(3,"今天特别开心");
    assert.match(prompts.get("同桌")!,/专用标签/);
    assert.doesNotMatch(prompts.get("班长")!,/专用标签|usr_123/);
    assert.doesNotMatch(prompts.get("同桌")!,/image\/|base64|api\/stickers/);
    assert.equal(shortlist(()=>items,"同桌","")[0].id,"usr_123");
  }finally{await game.close()}
});

test("HTTP upload, actor selection, edit and disable, SQLite restart and historical image",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"stickers-http-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const open=()=>startWebServer({port:0,dataDir:dir});
  let server=await open();
  const api=async(path:string,data?:unknown,expected=200)=>{
    const res=await fetch(server.url+"/api/"+path,data?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)}:{});
    const result=await res.text();assert.equal(res.status,expected,result);
    return JSON.parse(result);
  };
  try{
    await api("opening/confirm",{answers:{name:"测试",relation:"member"}});
    const {items,actors}=await api("stickers/import",{files:[raw]});
    const item=items[0], token="[sticker:"+item.id+"]";
    assert.deepEqual(item.tags,["冒泡","路过"]);
    const updated={...item,label:"害羞",tags:["害羞"],actors:[actors[0]],favorite:true};
    await api("stickers/edit",updated);
    const chat=await api("phone/send",{threadId:1,text:"好害羞"});
    assert.equal(chat.histories[1].at(-1).text,token);
    assert.equal(chat.histories[1].at(-1).stickerLabel,"害羞");
    const other=await api("phone/send",{threadId:2,text:"好害羞"});
    assert.notEqual(other.histories[2].at(-1).text,token);
    await api("stickers/edit",{...updated,active:false,label:"改名"});
    await api("phone/send",{threadId:1,text:token},400);
    await server.close();server=await open();
    const list=await api("stickers/list");
    assert.equal(list.items[0].active,false);assert.equal(list.items[0].favorite,true);
    assert.equal((await api("phone")).histories[1].at(-1).stickerLabel,"害羞");
    const r=await fetch(server.url+item.src);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),png);
  }finally{await server.close()}
});
