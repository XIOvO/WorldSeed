import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { boot } from "../src/host/boot.ts";
import { bilingualCognitionRetrieval } from "../src/plugins/cognition-retrieval/index.ts";
import { COGNITION_RETRIEVAL_V1, type CognitionRetrievalV1 } from "../src/sdk/services/cognition-retrieval.ts";
import { rehearsal } from "../src/bilingual-demo.ts";
import { openPiSubtitles } from "../src/plugins/decision-pi/subtitles.ts";
import { openSubtitledWorld, type Translator } from "../src/adapters/canon/subtitles.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../src/sdk/services/evidence-events.ts";

type Game = Awaited<ReturnType<typeof openSubtitledWorld>>;

test("bilingual cues match embedded school labels only within supplied cognition", async () => {
  const module = bilingualCognitionRetrieval;
  const host = await boot({id:"cue",plugins:[{module,config:[["二年Ｆ組","二年级F班"]]}]});
  try {
    const ranker = host.service<CognitionRetrievalV1>(COGNITION_RETRIEVAL_V1)!;
    const docs = [{id:"seen",kind:"epistemic" as const,text:"彼は二年Ｆ組の生徒。"}];
    for (const playerText of ["他说自己是二年Ｆ組吗？","他说自己是二年级f班吗？"]) {
      const query = {actorId:"a",location:"hall",visibleCharacterIds:["a"],playerText};
      assert.deepEqual(ranker.rank(query,docs,1).map(x=>x.id),["seen"]);
      assert.deepEqual(ranker.rank(query,[],1),[]);
      assert.equal(query.playerText,playerText);
    }
  } finally { await host.close(); }
  await assert.rejects(boot({id:"bad",plugins:[{module,config:[["二年Ｆ組"],["二年f組"]]}]}),/cognition_alias_invalid/);
});
async function start(game: Game) {
  await game.opening!.confirm({ name:"甲", relationship:"new-student", "private-note":"私密备注" });
}
function files(t: TestContext, current: () => Game | undefined) {
  const dir = mkdtempSync(join(tmpdir(),"captions-"));
  t.after(async () => { await current()?.close(); rmSync(dir,{force:true,recursive:true}); });
  return { save:join(dir,"game.sqlite"),directory:join(dir,"translations") };
}

test("Pi receives the original and scoped CIF, anonymous captions follow only committed dialogue", async t => {
  const calls: {system:string;prompt:string}[] = [];
  const {profile,binding,config,lines} = rehearsal((system,prompt)=>calls.push({system,prompt}));
  const provider = await openPiSubtitles(binding,config);
  t.after(()=>provider.close());
  const g = await openSubtitledWorld(profile,":memory:",{branch:"a",version:"1",translate:provider.translate});
  await start(g);
  t.after(()=>g.close());
  const screen = g.subtitles;
  const original = "  请讲个双关，布団？  ";
  await g.speak(original,["同桌","班长"]);
  assert.equal(calls.length,2);
  for (const {system,prompt} of calls) {
    assert.match(system,/natural Japanese.*Chinese.*another language/);
    assert.equal(JSON.parse(prompt.trimEnd().split("\n").at(-1)!).observation.playerText,original);
  }
  assert.match(calls[0].prompt,/cif04.voice/);
  const rows = screen.read();
  assert.deepEqual(rows.map(r=>r.original),[original,lines.pun,lines.pun]);
  assert.notEqual(rows[1].id,rows[2].id);
  assert.notEqual(rows[1].speaker,rows[2].speaker);
  const before = g.host.history();
  const id = rows[1].id;
  assert.equal(await screen.request(rows[0].id),false);
  assert.equal(await screen.request("fake"),false);
  assert.deepEqual(await Promise.all([screen.request(id),screen.request(id,true)]),[true,true]);
  assert.equal(calls.length,3);
  assert.deepEqual(JSON.parse(calls[2].prompt),{original:lines.pun,terms:[]});
  assert.equal(screen.read()[1].main,"被子飞走啦！");
  assert.equal(screen.read()[1].secondary,lines.pun);
  assert.equal(screen.read()[1].note,undefined);
  assert.match(screen.read(undefined,"zh",true)[1].note!,/futon/);
  assert.equal(screen.read(undefined,"zh")[1].secondary,undefined);
  assert.equal(screen.read(undefined,"original-first")[1].secondary,"被子飞走啦！");
  assert.equal(screen.read(undefined,"original",true)[1].note,undefined);
  assert.equal(screen.read()[2].status,"missing");
  assert.deepEqual(g.host.history(),before);
  await g.speak("用中文打招呼",["同桌"]);
  const greeting = screen.read().at(-1)!;
  assert.equal(greeting.original,lines.greet);
  assert.equal(await screen.request(greeting.id),true);
  assert.equal(screen.read().at(-1)!.secondary,undefined);
  assert.doesNotMatch(calls[3].prompt,/被子飞走|futtonda/);
  await assert.rejects(g.speak("拒绝",["同桌","同桌"]));
  assert.equal(screen.read().length,5);
});

test("phone uses one group original, per-speaker captions and silent choices, with no extra evidence or read marks", async t => {
  let g: Game;
  const {save,directory} = files(t,()=>g);
  const prompts: string[] = [];
  const {profile,binding,config,lines} = rehearsal((_,prompt)=>prompts.push(prompt));
  const provider = await openPiSubtitles(binding,config);
  t.after(()=>provider.close());
  const open = (branch="a",version="one") => openSubtitledWorld(profile,save,{branch,version,directory,
    translate:provider.translate,publicTerms:[["図書館","图书馆"],["明日","明天"]]});
  g = await open();
  await start(g);
  const phone = g.phone!;
  for (const actor of ["同桌","班长"]) await phone.addContact(actor);
  await phone.group("小组",["同桌","班长"]);
  await phone.send(2,"稍后回复");
  assert.equal(g.subtitles.read(2).length,1);
  await phone.send(1,"私下说，不用回复");
  assert.equal(g.subtitles.read(1).length,1);
  await phone.send(1,"私下说，放学见");
  assert.equal(g.subtitles.read(1).at(-1)!.original,lines.casual);
  const original = "  図書館で？去图书馆吗  ";
  await phone.send(3,original,"once");
  await phone.send(3,original,"once");
  const group = g.subtitles.read(3);
  assert.deepEqual(group.map(r=>r.original),[original,lines.book,lines.formal]);
  assert.equal(prompts.length,5);
  for (const body of prompts.slice(-2)) {
    const obs = JSON.parse(body.trimEnd().split("\n").at(-1)!).observation;
    assert.equal(JSON.parse(obs.playerText).messages[0][3],original);
    assert.doesNotMatch(obs.playerText,/私下说/);
  }
  const before = g.host.history();
  const archive = g.host.service<EventEvidenceV2>(EVIDENCE_V2)!;
  const facts = archive.read("同桌");
  const unread = phone.inbox();
  assert.deepEqual(await Promise.all(group.map(m=>g.subtitles.request(m.id))),[false,true,true]);
  assert.deepEqual(prompts.slice(-2).map(s=>JSON.parse(s)).sort((a,b)=>b.terms.length-a.terms.length),[
    {original:lines.book,terms:[["図書館","图书馆"]]},{original:lines.formal,terms:[]},
  ]);
  assert.equal(g.subtitles.read(3)[2].main,"让您久等了，请往这边走。");
  assert.deepEqual(phone.inbox(),unread);
  assert.deepEqual(archive.read("同桌"),facts);
  assert.deepEqual(g.host.history(),before);
  await g.close();
  g = await open();
  assert.deepEqual(g.subtitles.read(3).map(r=>r.original),[original,lines.book,lines.formal]);
  assert.equal(g.subtitles.read(3)[1].status,"ready");
  assert.equal(await g.subtitles.request(group[1].id),true);
  assert.equal(prompts.length,7);
  assert.deepEqual(g.host.history(),before);
  await g.explicit({id:"time.wait",args:{seconds:"301"}});
  assert.deepEqual(g.subtitles.read(2).map(r=>r.original),["稍后回复",lines.formal]);
  for (const [branch,version] of [["b","one"],["a","two"]]) {
    await g.close();
    g = await open(branch,version);
    assert.equal(g.subtitles.read(3)[1].status,"missing");
  }
});

test("retry, invalid notes, replacement, cache damage and omission leave the original intact", async t => {
  let g: Game;
  const {save,directory} = files(t,()=>g);
  const {profile,lines} = rehearsal();
  const open = (translate?: Translator) => openSubtitledWorld(profile,save,{branch:"a",version:"1",directory,translate});
  let attempts = 0;
  g = await open(async () => {
    if (++attempts === 1) throw Error("private internal error");
    if (attempts === 2) return {text:"坏译文",note:{quote:"不在原句",explanation:"无依据"}};
    if (attempts === 3) return {text:"译文"};
    return {text:"覆盖",identity:"secret"};
  });
  await start(g);
  await g.speak("こんにちは",["同桌"]);
  const before = g.host.history();
  const id = g.subtitles.read()[1].id;
  for (let i=0;i<2;i++) {
    assert.equal(await g.subtitles.request(id),false);
    assert.equal(g.subtitles.read(undefined,"zh")[1].main,lines.casual);
    assert.equal(g.subtitles.read()[1].status,"failed");
  }
  assert.equal(await g.subtitles.request(id),true);
  assert.equal(await g.subtitles.request(id,true),false);
  assert.equal(g.subtitles.read()[1].main,"译文");
  assert.deepEqual(g.host.history(),before);
  await g.close();
  writeFileSync(join(directory,readdirSync(directory)[0]),"bad json");
  g = await open();
  assert.equal(g.subtitles.read()[1].status,"disabled");
  assert.equal(await g.subtitles.request(id),false);
  await g.close();
  g = await open(async()=>({text:"新译文"}));
  assert.equal(g.subtitles.read()[1].status,"missing");
  assert.equal(await g.subtitles.request(id),true);
  assert.equal(g.subtitles.read()[1].main,"新译文");
  assert.deepEqual(g.host.history(),before);
});

test("a late result from a closed world cannot publish into the reopened cache", async t => {
  let g: Game;
  const {save,directory} = files(t,()=>g);
  const {profile} = rehearsal();
  let resolve!: (v:unknown)=>void;
  const delay = new Promise<unknown>(done=>{resolve=done;});
  let signal: AbortSignal | undefined;
  const open = () => openSubtitledWorld(profile,save,{branch:"a",version:"1",directory,
    translate:async (_,s)=>{signal=s;return delay;}});
  g = await open();
  await start(g);
  await g.speak("你好",["同桌"]);
  const id = g.subtitles.read()[1].id;
  const late = g.subtitles.request(id);
  await Promise.resolve();
  assert.equal(g.subtitles.read()[1].status,"pending");
  await g.close();
  assert.equal(signal?.aborted,true);
  resolve({text:"过期"});
  assert.equal(await late,false);
  g = await open();
  assert.equal(g.subtitles.read()[1].status,"missing");
});
