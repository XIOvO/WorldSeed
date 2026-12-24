import {NPC_NAVIGATION_V1,type NpcNavigationV1} from "../../sdk/services/schedule.ts";
import {describeOpeningFailure,openingReviewTimeoutMs} from "../../adapters/opening-diagnostics.ts";
import {journalFailure} from "../../adapters/debug-journal.ts";
import {validateSettings} from "../../adapters/extra-settings.ts";
import {opportunity} from "../participation.ts";
import {advanceScene} from "../story.ts";
import { calendarBrief,liveKnowledge } from "../../worlds/wsp/live-knowledge.ts";
import { attachLife } from "../../adapters/opening-life.ts";
import { checkedReview, reviewStart } from "../../adapters/scene-review.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { DraftError, openingDraft } from "../../adapters/opening-draft.ts";
import { isLocalJsonRequest, isLocalOrigin, readJsonBody, reply, trimmed } from "../http.ts";
import type { WebRuntime } from "../runtime.ts";

export async function handleSavesAndOpening(
  rt: WebRuntime,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (req.method === "POST" && !isLocalOrigin(req)) {
    return reply(res, 403, { error: "invalid_origin" });
  }

  if (req.method === "GET" && pathname === "/api/saves") {
    return reply(res, 200, rt.savesOverview());
  }

  if (req.method === "POST" && pathname === "/api/saves/checkpoint") {
    const body = await readJsonBody(req);
    const cur = rt.saves.current();
    const curMeta = cur ? rt.meta.get(cur.number) : undefined;
    const defaultLabel = curMeta && curMeta.location
      ? `${curMeta.date ? curMeta.date.slice(5) : ""} ${curMeta.time ? curMeta.time.slice(0, 5) : ""} · ${curMeta.location}`.trim()
      : `书签 #${rt.saves.list().length + 1}`;
    const label = trimmed(body.label) || defaultLabel;
    const saved = await rt.saves.save(label);
    if (cur) rt.meta.copy(cur.number, saved.number);
    return reply(res, 200, { saved, saves: rt.savesOverview() });
  }

  if (req.method === "POST" && (pathname === "/api/saves/load" || pathname === "/api/saves/resume")) {
    const body = await readJsonBody(req);
    const num = Number(body.number);
    if (!Number.isInteger(num) || num <= 0) return reply(res, 400, { error: "invalid_save_number" });
    if (pathname === "/api/saves/load") {
      await rt.saves.load(num, trimmed(body.label) || undefined);
    } else {
      await rt.saves.resume(num);
    }
    rt.resetSession();
    const state = await rt.saves.use(game => rt.projectState(game));
    rt.recordProjectionMeta(state);
    return reply(res, 200, { state, saves: rt.savesOverview() });
  }

  if (req.method === "POST" && pathname === "/api/saves/delete") {
    const body = await readJsonBody(req);
    const num = Number(body.number);
    if (!Number.isInteger(num) || num <= 0) return reply(res, 400, { error: "invalid_save_number" });
    const wasCurrent = rt.saves.current()?.number === num;
    await rt.saves.remove(num);
    rt.meta.remove(num);
    if (wasCurrent || !rt.saves.current()) {
      rt.resetSession();
      await rt.ensureActiveSaveOpen();
    }
    const state = await rt.saves.use(game => rt.projectState(game));
    rt.recordProjectionMeta(state);
    return reply(res, 200, { state, saves: rt.savesOverview() });
  }

  if (req.method === "POST" && pathname === "/api/new-game") {
    await rt.saves.newGame(`世界线 #${rt.saves.list().length + 1}`);
    rt.resetSession();
    const state = await rt.saves.use(game => rt.projectState(game));
    rt.recordProjectionMeta(state);
    return reply(res, 200, state);
  }

  if (req.method === "POST" && (pathname === "/api/opening/draft" || pathname === "/api/opening/commit")) {
    res.setHeader("Cache-Control", "no-store");
    if (!isLocalJsonRequest(req, true)) return reply(res, 403, { error: "invalid_origin" });
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    try {
      const body = await readJsonBody(req, 65536);
      if (pathname === "/api/opening/commit") {
        try {
          return reply(res, 201, { campaign: await rt.campaigns.confirm(body) });
        } catch (err) {
          if (err instanceof DraftError) throw err;
          return reply(res, 422, { error: "campaign_creation_failed" });
        }
      }
      const draft = await openingDraft(
        rt.worldLibrary,
        body,
        rt.modelAccess?.openingDraft,
        AbortSignal.any([abort.signal, AbortSignal.timeout(50000)]),
        rt.modelsStore.createEmbeddingService() ?? undefined,
      );
      return reply(res, 200, { draft, ticket: rt.campaigns.offer(draft) });
    } catch (err) {
      if (abort.signal.aborted) return true;
      const code = err instanceof DraftError ? err.message : "invalid_opening_request";
      const status = code.endsWith("_unavailable") ? 503
        : code.startsWith("opening_model_") ? 502
          : code.endsWith("_missing") ? 404 : 400;
      return reply(res, status, { error: code });
    }
  }

  if (req.method === "GET" && pathname === "/api/wsp/status") {
    return reply(res, 200, {
      loaded: Boolean(rt.wspSummary),
      package: rt.wspSummary,
      starts: rt.loadedWsp?.presets.map(({id,title,at,location})=>({id,title,at,location})) ?? [],
      calendarNodes: rt.openingDates.length,
    });
  }

  if (req.method === "GET" && pathname === "/api/wsp/map" && rt.world.map) {
    const reqDate = url.searchParams.get("date");
    const cutoff = reqDate && /^\d{4}-\d{2}-\d{2}$/.test(reqDate) ? reqDate : rt.world.map.defaultDate;
    return reply(res, 200, rt.world.map.build(rt.loadedWsp, cutoff));
  }

  if (req.method === "POST" && pathname === "/api/opening/previous") {
    if (!isLocalJsonRequest(req,true)) return reply(res,403,{error:"invalid_origin"});
    res.setHeader("Cache-Control","no-store");
    const source=await rt.saves.use(game=>{
      if(!game.opening||game.opening.current())throw Error("opening_already_confirmed");
      return rt.saves.previousForm(game.opening.form().fields.map(f=>f.id));
    });
    return source ? reply(res,200,source) : reply(res,404,{error:"没有找到已填写的旧档案。"});
  }

  if (req.method === "POST" && pathname === "/api/opening/review") {
    res.setHeader("Cache-Control","no-store");
    if (!isLocalJsonRequest(req,true)) return reply(res,403,{error:"invalid_origin"});
    const body = await readJsonBody(req);
    if (!body.answers || typeof body.answers !== "object" || Array.isArray(body.answers))
      return reply(res,400,{error:"opening_answers_invalid"});
    const answers = rt.world.fillOpeningDefaults(body.answers as Record<string,unknown>);
    const start = await rt.saves.use(game => {
      if (!game.opening || game.opening.current()) throw Error("opening_already_confirmed");
      const {location} = game.opening.preview(answers);
      const date = answers["start-date"];
      const node = rt.openingDates.find(n => n.date === date);
      const time = rt.projectState(game).clock?.time ?? node?.time ?? "15:30";
      const fields = game.opening.form().fields
        .filter(f => f.id !== "start-date" && f.id !== "extra-settings" && answers[f.id] && answers[f.id] !== "未填写")
        .map(f => ({label:f.label, value:answers[f.id]}));
      const arc=rt.world.openingArc;
      const plan=opportunity(rt.loadedWsp,arc,date);
      const option=arc&&plan?{label:arc.label,guidance:arc.guidance}:undefined;
      const extra=answers["extra-settings"];
      const life=rt.world.openingLife;
      const navigation=game.host.service<NpcNavigationV1>(NPC_NAVIGATION_V1);
      const options=life && navigation ? {...life,actors:life.actors.map(actor=>({
        ...actor,location:navigation.position(actor.name)??actor.location
      }))}:life;
      return {...(extra && extra!=="未填写"?{extra,cast:rt.knownActors}:{}),opportunity:option,save:rt.saves.current()?.number, date, time, location, fields, options,
        ...(rt.loadedWsp?{timeline:calendarBrief(rt.loadedWsp,date+"T"+time)}:{calendar:node && {title:node.title,summary:node.summary}})};
    });
    const began=performance.now();
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    try {
      const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(openingReviewTimeoutMs)]);
      const pack=rt.loadedWsp;
      const review = await reviewStart(start,body.mode,rt.modelAccess?.reviewDraft,signal,
        pack?async query=>{
          const result=await liveKnowledge(pack,start.date+"T"+start.time,query,rt.modelsStore.createEmbeddingService(),signal);
          return {...result,hits:await rt.decisions.rank(query,result.hits,signal)};
        }:undefined);
      return reply(res,200,{opportunity:start.opportunity,location:start.location,...review,save:start.save,date:start.date,time:start.time,options:start.options});
    } catch (err) {
      if (abort.signal.aborted) return true;
      const {tag,error}=describeOpeningFailure(err,performance.now()-began);
      journalFailure(tag);
      return reply(res,502,{error,code:tag});
    }
  }

  if (req.method === "POST" && pathname === "/api/opening/preview") {
    const body = await readJsonBody(req);
    const answers = rt.world.fillOpeningDefaults((body.answers ?? body) as Record<string, unknown>);
    const preview = await rt.saves.use(game => {
      if (!game.opening) throw Error("opening_not_supported");
      return game.opening.preview(answers);
    });
    const node = rt.openingDates.find(d => d.date === answers["start-date"]);
    return reply(res, 200, {
      preview: { ...preview, date: answers["start-date"], time: node?.time ?? "15:30" },
    });
  }

  if (req.method === "POST" && pathname === "/api/opening/confirm") {
    const body = await readJsonBody(req);
    const rawAnswers = (body.answers ?? body) as Record<string, unknown>;
    const answers = rt.world.fillOpeningDefaults(rawAnswers);
    if(answers["extra-settings"] && answers["extra-settings"]!=="未填写" && !body.review)
      return reply(res,400,{error:"请先核对额外设定。"});
    const state = await rt.saves.use(async game => {
      if (!game.opening) throw Error("opening_not_supported");
      let extras: import("../../adapters/opening.ts").OpeningExtras | undefined;
      if (body.review !== undefined) {
        if (body.save !== rt.saves.current()?.number) throw Error("开局存档已变化，请重新生成档案。");
        const review = checkedReview(body.review);
        const raw=(body.review as {settings?:unknown}).settings;
        if(answers["extra-settings"] && answers["extra-settings"]!=="未填写"){
          const settings=validateSettings(raw,rt.knownActors);
          answers["opening-settings"]=JSON.stringify(settings);
        }
        if(rt.world.openingLife) extras=attachLife(body.review,rt.world.openingLife,answers);
        const arc=rt.world.openingArc;
        if(arc && (body.review as {participate?:boolean})?.participate===true && opportunity(rt.loadedWsp,arc,answers["start-date"]))
          answers["opening-arc"]=arc.first;
        answers["opening-profile"] = review.profile;
        answers["opening-scene"] = review.scene;
      }
      const opened = await game.opening.confirm(answers,undefined,extras);
      rt.recordMaintenance(opened.maintenance);
      await advanceScene(rt,game);
      if (game.phone && !extras) {
        for (const actor of rt.world.initialContacts(rawAnswers, rt.knownActors)) {
          try {
            await game.phone.addContact(actor);
          } catch {
            // Ignore if already added.
          }
        }
      }
      return rt.projectState(game);
    });
    rt.recordProjectionMeta(state);
    return reply(res, 200, state);
  }

  return false;
}
