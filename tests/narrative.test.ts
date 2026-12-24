import test from "node:test";
import assert from "node:assert/strict";
import { simpleGesture, scheduledFollow, doorIntent, isNarrative, reviewNarrative } from "../src/web/narrative.ts";

const scene = { actors: ["甲", "乙"], exits: ["走廊"], location: "教室", clock: null };
test("private narration cannot become a public utterance or teleport", async () => {
  const input = "我正打算收拾书本回家，我和他一起走了出去，一边想着，比企谷什么？";
  assert.ok(isNarrative(input));
  const r = await reviewNarrative(input, scene, async (_, data) => {
    assert.equal(JSON.parse(data).location, "教室");
    return {
      action: "收拾书本",
      thought: "比企谷什么？",
      speech: "比企谷什么？",
      actor: "甲",
      destination: "办公室",
      seconds: 123,
    };
  });
  assert.equal(r.speech, "");
  assert.equal(r.actor, "");
  assert.equal(r.action, "收拾书本");
  assert.equal(r.thought, "比企谷什么？");
  assert.equal(r.destination, "走廊");
  assert.equal(r.seconds, 0);
});
test("review only offers verbatim public dialogue and adjacent movement", async () => {
  const input = "我走出教室，对甲说道：“一起走吗？”心想：怎么回事？";
  const r = await reviewNarrative(input, scene, async () => ({
    speech: "一起走吗？",
    actor: "甲",
    destination: "走廊",
    thought: "怎么回事？",
  }));
  assert.equal(r.speech, "一起走吗？");
  assert.equal(r.actor, "甲");
  assert.equal(r.destination, "走廊");
  assert.equal((await reviewNarrative(input, scene, async () => ({ speech: "虚构内容" }))).speech, "");
  assert.equal(
    (await reviewNarrative("我心想：“一起走吗？”", scene, async () => ({ speech: "一起走吗？" }))).speech,
    "",
  );
});
test("GM failure falls back to review without sending", async () => {
  assert.equal(isNarrative("今天过得怎么样？"), false);
  assert.equal(isNarrative("见她也在看我，大致收拾了下东西，起身跟着老师走去"), true);
  const r = await reviewNarrative("我跟着他", scene, async () => {
    throw Error("offline");
  });
  assert.equal(r.kind, "narrative");
  assert.equal(r.speech, "");
  assert.equal(r.destination, "走廊");
});

test("unknown final destination still gives the player an adjacent step", async () => {
  const input =
    "我正打算收拾书本回家，这时候老师把我们一名同学叫了出去，没什么印象，我和他一起走了出去，一边想着，比企谷什么？";
  const r = await reviewNarrative(input, scene, async () => ({
    assessment: "等待老师说明",
    destination: "",
  }));
  assert.equal(r.destination, "走廊");
  assert.match(r.routeReason, /唯一出口/);
  assert.ok(!r.assessment.includes("等待老师"));
  assert.equal(r.speech, "");
  assert.equal((await reviewNarrative(input, { ...scene, exits: [] })).destination, "");
});
test("GM route is preferred to default exit and receives recent local context", async () => {
  const place = {
    ...scene,
    exits: ["前门", "侧门"],
    transcript: [
      { index: 0, speaker: "甲", text: "从侧门走", location: "教室" },
      { index: 1, speaker: "乙", text: "另一场景", location: "楼上" },
    ],
  };
  const r = await reviewNarrative("我跟上老师", place, async (_, data) => {
    assert.deepEqual(JSON.parse(data).recent, [{ speaker: "甲", text: "从侧门走" }]);
    return { destination: "侧门", routeReason: "刚才提到了侧门。", assessment: "先到侧门。" };
  });
  assert.equal(r.destination, "侧门");
  assert.equal(r.routeReason, "刚才提到了侧门。");
});
test("no fallback departure for private thoughts, refusal or quoted movement", async () => {
  for (const input of [
    "我心想，我跟上他会怎样",
    "我不想跟着老师出去",
    "我说：“我跟着他走了出去。”",
    "我站在原地",
  ]) {
    assert.equal((await reviewNarrative(input, scene)).destination, "");
  }
});

test("knocking only authorizes explicit entrance",()=>{
  for(const input of ["我在门外敲门，准备进入职员室","我敲了敲门，走进办公室"]){
    assert.ok(isNarrative(input));
    assert.ok(doorIntent(input));
  }
  for(const input of ["我敲门等待回应","我没有敲门进入办公室","“敲门进入办公室”","我心想敲门进入办公室","听见有人敲门进入办公室"])assert.equal(doorIntent(input),false);
});

test("simple gestures exclude reported or private actions",()=>{
  assert.equal(simpleGesture("我默默点了点头。"),"点了点头");
  for(const input of ["心想我点头","他说我坐下","“敲门”","我不想坐下"])assert.equal(simpleGesture(input),undefined);
});

test("only an explicit scheduled follow bypasses the route picker",()=>{
  assert.ok(scheduledFollow("我默默跟在老师身后，一边想着今天的事","林静"));
  assert.ok(scheduledFollow("我跟随林老师出去","林静"));
  for(const s of ["我没有跟着老师","我跟着张老师","我跟随老师，转身离开","我心想跟着老师","我跟着老师去另一个地方"])
    assert.equal(scheduledFollow(s,"林静"),false);
});
