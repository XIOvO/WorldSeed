import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,cpSync,writeFileSync,mkdirSync} from "node:fs";
import {join,dirname} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {install,load,readPackage,describe as describePack} from "../src/worlds/wsp/store.ts";
import {searchKnowledge,searchKnowledgeAsync,indexKnowledgeEmbeddings,restoreKnowledgeEmbeddings,formatQueryForEmbedding} from "../src/worlds/wsp/knowledge.ts";
import {openingDraft} from "../src/adapters/opening-draft.ts";
import {openSession} from "../src/worlds/wsp/session.ts";
import {loadUSearch} from "../src/adapters/usearch.ts";
import {graphExpansion} from "../src/adapters/graph-recall.ts";
import {openWebModelsStore} from "../src/adapters/web-models.ts";
import type {EmbeddingV1} from "../src/sdk/services/embedding.ts";

function setup(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"ws-search-")),root=join(dir,"pack"),db=join(dir,"packs.sqlite");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  cpSync("examples/wsp-runtime",root,{recursive:true});
  function write(path:string,rows:object[]){
    const file=join(root,path+".jsonl");
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,rows.map(r=>JSON.stringify({refs:[],origin:"design",...r})).join("\n"));
  }
  const past="2026-05-01T08:00:00",future="2026-05-03T08:00:00";
  const pack=readPackage(root);
  write("canon/events",["past","future","branch","unknown"].map(id=>({id,location:"hall",participants:["yu"],
    public:true,at:id==="future"?future:id==="unknown"?undefined:past,text:"云纹灯 "+id})));
  write("story/hooks",pack.hooks.map(h=>h.id==="plan"?{...h,event:"branch"}:h));
  write("canon/facts",[...pack.facts,{id:"linked",event:"past",public:true,text:"蓝色丝带"},
    {id:"secret",knownBy:["yu"],event:"past",text:"云纹灯藏在北阁"},
    ...["future","branch","unknown"].map(event=>({id:event,event,public:true,text:"云纹灯 "+event}))]);
  write("world/settings",[{id:"fair",text:"云纹灯每年秋季展出",public:true},
    {id:"late",text:"云纹灯未来改名",public:true,availableFrom:future}]);
  write("characters/corpus",[{id:"sample",owner:"yu",context:"云纹灯",text:"且听风吟",availableFrom:past},
    {id:"undated",owner:"yu",context:"云纹灯",text:"未定语料"}]);
  write("relations/relationships",[{id:"pair",from:"yu",to:"lin",text:"同窗旧友"}]);
  install(root,db);
  const read=()=>load(db,"lantern","1.0.0");
  return {read,db,root,write};
}
test("knowledge: filter before graph expansion, including event-dependent facts and voice samples",t=>{
  const {read}=setup(t),pack=read();
  const search=(actor?:string)=>searchKnowledge(pack,"morning","云纹灯",actor);
  const yu=search("yu"),lin=search("lin");
  assert.equal(yu.backend,"exact");
  assert.match(JSON.stringify(yu),/北阁/);
  assert.match(JSON.stringify(yu),/且听风吟/);
  assert.doesNotMatch(JSON.stringify(lin),/北阁|且听风吟|同窗旧友/);
  for(const r of [yu,lin,search()]){
    assert.match(JSON.stringify(r),/秋季展出/);
    assert.doesNotMatch(JSON.stringify(r),/未来改名|未定语料|future|branch|unknown|选择了绘画/);
  }
  let graph=true;
  try{graphExpansion();}catch{graph=false;}
  assert.equal(lin.graph,graph);
  if(graph) assert.equal(lin.hits.find(h=>h.id==="linked")?.link?.seed,"events/past");
  assert.throws(()=>search("bad"));
  assert.equal(searchKnowledge(pack,"morning","同窗旧友").hits[0].id,"pair");
  assert.equal(searchKnowledge(pack,"morning","展演方案").hits.length,0);
  const later=read();
  later.presets[0].at="2026-05-02T08:10:00";
  assert.equal(searchKnowledge(later,"morning","展演方案").hits[0].kind,"hooks");
  assert.equal(searchKnowledge(later,"morning","展演方案","yu").hits.length,0);
});
test("knowledge: real native candidates when installed, exact keyword, legacy DB and reindex",t=>{
  const {root,write}=setup(t),file=join(dirname(root),"big.sqlite");
  write("entities/items",[{id:"lamp",name:"lantern",description:"灯",public:true},
    ...Array.from({length:150},(_,i)=>({id:"i"+i,name:"item"+i,description:"展台道具"+i,public:true}))]);
  install(root,file);
  function check(){
    const result=searchKnowledge(load(file,"lantern","1.0.0"),"morning","item129","yu");
    assert.equal(result.backend,loadUSearch(false)?"usearch":"exact");
    assert.equal(result.hits[0].id,"i129");
    assert.ok(result.hits[0].keywords);
    assert.ok(result.hits[0].cosine);
    const near=searchKnowledge(load(file,"lantern","1.0.0"),"morning","lanterns","yu").hits[0];
    assert.equal(near.id,"lamp");
    assert.equal(near.keywords,0);
    assert.ok(near.cosine);
  }
  check();
  const db=new DatabaseSync(file);
  db.exec("DROP TABLE wsp_search_v1");db.close();
  check();
  assert.equal(install(root,file).installed,false);
  const rebuilt=new DatabaseSync(file);
  assert.ok(Number(rebuilt.prepare("SELECT count(*) AS n FROM wsp_search_v1").get()!.n)>150);
  rebuilt.close();
  check();
  write("world/rules",[{id:"bad",text:"x",public:true,knownBy:["yu"]}]);
  assert.throws(()=>readPackage(root),/visibility conflict/);
});
test("knowledge: GM prompt and actor-specific session prompts",async t=>{
  const {read,db}=setup(t);
  await openingDraft(db,{world:"lantern",version:"1.0.0",fields:{兴趣:"云纹灯"},mode:"model"},async(_,input)=>{
    assert.match(input,/秋季展出/);
    assert.doesNotMatch(input,/未来改名|future|branch|unknown/);
    return {profile:"冬",scene:"早晨",relationships:[],questions:[],preset:"morning"};
  });
  const session=await openSession(read(),"morning"),g=session.game;
  try{
    await g.opening!.confirm({name:"冬"});
    const r=await g.interpret("我想去社团室");
    assert.equal(r.kind,"confirmation");
    await g.confirm(r.preview.id);
    await g.explicit({id:"time.continue",args:{}});
    for(const name of ["小羽","小林"]){
      await g.speak("云纹灯",[name]);
      const prompt=session.snapshot(name).calls[0].input;
      const dynamic=prompt.trim().split("\n").map(line=>JSON.parse(line)).find(row=>row.id==="knowledge");
      assert.equal(dynamic.stability,"dynamic");
      assert.equal(dynamic.audience.actorId,name);
      assert.match(prompt,/秋季展出/);
      assert.equal(prompt.includes("北阁"),name==="小羽");
    }
  }finally{await g.close();}
});

test("knowledge: dynamic-dimension Qwen3 EmbeddingV1, cross-lingual recall, spaceKey isolation, and web-models bridge",async t=>{
  const {root,write}=setup(t),file=join(dirname(root),"semantic.sqlite");
  // Add a Japanese corpus line for actor "yu" with zero lexical overlap against a Chinese query,
  // plus >120 items so USearch ANN runs at a non-512 dimension (e.g., 1024).
  write("characters/corpus",[
    {id:"jp-tea",owner:"yu",context:"午後",text:"紅茶の香りが静かに広がっていた。",availableFrom:"2026-05-01T08:00:00"},
    {id:"jp-future",owner:"yu",context:"未来",text:"紅茶の未来の約束。",availableFrom:"2026-05-03T08:00:00"}
  ]);
  write("entities/items",Array.from({length:130},(_,i)=>({id:"x"+i,name:"prop-"+i,description:"舞台道具"+i,public:true})));
  install(root,file);
  const pack=load(file,"lantern","1.0.0"),digest=describePack(pack).digest;

  const queriesSeen:string[]=[];
  function makeQwenEncoder(dimensions:number):EmbeddingV1{
    return {
      space:{provider:"localhost:11434",model:"Qwen3-Embedding-0.6B",revision:`mrl-${dimensions}`,dimensions},
      async embed(texts){
        return texts.map(text=>{
          if(text.startsWith("Instruct:")) queriesSeen.push(text);
          const v=new Array<number>(dimensions).fill(0);
          // Map both Japanese "紅茶" and Chinese "红茶" into the same semantic axis [0]
          if(/紅茶|红茶/.test(text)){v[0]=0.95;v[1]=0.1;}
          else{
            const code=text.codePointAt(0)??1;
            v[(code%(dimensions-2))+2]=1;
          }
          return v;
        });
      }
    };
  }

  // 1) Index and search at 1024 dims (non-512) with USearch + cross-lingual Chinese -> Japanese hit
  const enc1024=makeQwenEncoder(1024);
  const db=new DatabaseSync(file);
  try{
    const idx1024=await indexKnowledgeEmbeddings(db,digest,pack,enc1024);
    assert.equal(idx1024.dimensions,1024);
    assert.ok(idx1024.indexed>130);

    // Reload fresh pack and restore cached 1024-dim vectors from SQLite
    const fresh=load(file,"lantern","1.0.0");
    assert.equal(restoreKnowledgeEmbeddings(db,digest,fresh,enc1024.space),idx1024.indexed);

    const res=await searchKnowledgeAsync(fresh,"morning","泡一杯红茶",{actor:"yu",encoder:enc1024,db,digest});
    assert.equal(res.semantic,true);
    assert.equal(res.dimensions,1024);
    assert.equal(res.backend,loadUSearch(false)?"usearch":"exact");
    assert.ok(queriesSeen.some(q=>q.includes("泡一杯红茶")),"Qwen3 query should receive Instruct prefix");
    assert.equal(res.hits[0].id,"jp-tea","Chinese query should retrieve Japanese corpus with 0 lexical overlap");
    assert.equal(res.hits[0].keywords,0);
    assert.ok((res.hits[0].cosine??0)>0.9);
    assert.ok(!res.hits.some(h=>h.id==="jp-future"),"Future Japanese corpus must remain hidden");

    // Other actor must not see yu's private Japanese corpus
    const linRes=await searchKnowledgeAsync(fresh,"morning","泡一杯红茶",{actor:"lin",encoder:enc1024,db,digest});
    assert.ok(!linRes.hits.some(h=>h.id==="jp-tea"));

    // 2) Switching dimension to 64 (MRL) isolates spaceKey cleanly without colliding with 1024-dim rows
    const enc64=makeQwenEncoder(64);
    const res64=await searchKnowledgeAsync(fresh,"morning","泡一杯红茶",{actor:"yu",encoder:enc64,db,digest});
    assert.equal(res64.dimensions,64);
    assert.equal(res64.hits[0].id,"jp-tea");
    assert.notEqual(res64.spaceKey,res.spaceKey);
  }finally{db.close();}

  // 3) Verify Qwen3 query formatter & web-models createEmbeddingService (including loopback Ollama without key)
  assert.match(formatQueryForEmbedding("侍奉部",enc1024.space),/^Instruct:/);
  const store=openWebModelsStore(join(dirname(root),"models-data"));
  store.save({
    embedding:{
      enabled:true,
      baseUrl:"http://127.0.0.1:11434/v1",
      model:"Qwen3-Embedding-0.6B",
      dimensions:512,
      requestDimensions:true,
      timeoutMs:10000,
      vectorBackend:"auto",
      graphRecall:true,
    }
  });
  let sentBody:Record<string,unknown>|undefined;
  const svc=store.createEmbeddingService((async (_url:unknown,init?:RequestInit)=>{
    sentBody=JSON.parse(String(init?.body??"{}"));
    return new Response(JSON.stringify({data:[{index:0,embedding:new Array(512).fill(0.1)}]}),{status:200});
  }) as typeof fetch);
  assert.ok(svc,"Loopback Ollama embedding should work without API key");
  assert.equal(svc.space.dimensions,512);
  const out=await svc.embed(["测试"]);
  assert.equal(out[0].length,512);
  assert.equal(sentBody?.dimensions,512);
  assert.equal(sentBody?.model,"Qwen3-Embedding-0.6B");
});
