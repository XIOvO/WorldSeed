import { DOMAIN_REGISTRY, domainRegistry, object, string, type Json, type PluginModule } from "../../sdk/index.ts";
import { PLACES_V1, PASSAGES_V1, type PlacesV1, type PassagesV1, type Passage } from "../../sdk/services/places.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import { TRAVEL_V1, type TravelRoute, type TravelV1 } from "../../sdk/services/timed-action.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import {ACTIVITY_CLOCK_V1,type ActivityClockV1,type ActivityCompletionV1} from "../../sdk/services/activity-clock.ts";
import {TRAVEL_ACTIVITY_V1,type TravelActivityV1} from "../../sdk/services/travel-activity.ts";
import { NPC_NAVIGATION_V1, type NpcNavigationV1, type NpcTrip } from "../../sdk/services/schedule.ts";
import { OPENING_NAVIGATION_V1 } from "../../sdk/services/opening.ts";
import { PASSAGE_REVIEW_V1, REVIEWED_DEPARTURE, NAVIGATION_COMPLETION_V1 } from "../../sdk/services/passage-review.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { mountOpeningPlacement, openingPlacementEvent } from "./opening.ts";
export { NAVIGATION_COMPLETION_V1 };

/** Separate cold owner: no instantaneous move.go or duplicate location state. */
function makeTimedNavigation({ generic = false, independent = false, opening = false, gated = false, review = false } = {}): PluginModule {
  return {
  id:"navigation",version: review ? "3.3.0" : gated ? "3.2.0" : opening ? (independent ? "4.1.0" : "3.1.0") : independent?"4.0.0":generic?"3.0.0":"2.0.0",
  inject:[DOMAIN_REGISTRY,WORLD_CLOCK_V1,...(gated?[PLACES_V1]:[]),...(generic?[ACTIVITY_CLOCK_V1]:[]), ...(opening || review ? [PREPARED_REGISTRY] : []), ...(review ? [PASSAGE_REVIEW_V1] : [])],
  provides:[LOCATION_V1,TRAVEL_V1,...(gated?[PASSAGES_V1]:[]),...(generic?[NAVIGATION_COMPLETION_V1,TRAVEL_ACTIVITY_V1]:[]),...(independent?[NPC_NAVIGATION_V1]:[]), ...(opening?[OPENING_NAVIGATION_V1]:[])],apply(ctx,config){
  const c=object(config),graph=object(c.locations),times=object(c.durations),initial=string(c.start),positions=object(c.positions);
  const clock=ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
  const places = gated ? ctx.get(PLACES_V1) as PlacesV1 : undefined;
  const activityClock=generic?ctx.get(ACTIVITY_CLOCK_V1) as ActivityClockV1:undefined;
  if(!Object.hasOwn(graph,initial))throw Error("travel_config_invalid");
  for(const [from,exits] of Object.entries(graph)){
    if(!from.trim()||from.length>48||from.startsWith("travel:")||!Array.isArray(exits)||new Set(exits).size!==exits.length||exits.some(to=>typeof to!=="string"||!Object.hasOwn(graph,to)))throw Error("travel_config_invalid");
    const exit = places?.exitOf(from);
    if (exit && !exits.includes(exit)) throw Error("place_exit_unreachable");
    const row=object(times[from]);
    if(exits.some(to=>{const n=row[String(to)];return typeof n!=="number"||!Number.isSafeInteger(n)||n<1||n>86400;}))throw Error("travel_config_invalid");
  }
  if(Object.values(positions).some(p=>typeof p!=="string"||!Object.hasOwn(graph,p)))throw Error("travel_config_invalid");
  const route=(s:Json)=>object(s).route as unknown as TravelRoute|null;
  const at=(s:Json)=>string(object(s).location);
  const trips=(s:Json)=>independent?object(object(s).npcTrips):{};
  const visible=(s:Json)=>{const r=route(s);return r?(r.companion?[r.companion]:[]):Object.keys(object(object(s).positions)).filter(a=>object(object(s).positions)[a]===at(s)&&!Object.hasOwn(trips(s),a)).sort();};
  const edgeDuration=(from:string,to:string)=>{const exits=graph[from];if(!Array.isArray(exits)||!exits.includes(to))throw Error("destination_unreachable");return Number(object(times[from])[to]);};
  function passage(from: string, to: string, catalog: PlacesV1): Passage {
    const seconds = edgeDuration(from, to);
    const { status, hours, date, time } = catalog.at(to, seconds);
    return { destination: to, seconds, arrival: { date, time, status, hours },
      allowed: status === "open" || catalog.exitOf(from) === to };
  }
  function paths(s: Json, catalog: PlacesV1) {
    if (route(s)) return [];
    const from = at(s);
    return (graph[from] as string[]).map(to => passage(from, to, catalog));
  }
  function duration(s: Json, to: string) {
    if (route(s)) throw Error("destination_unreachable");
    if (!places) return edgeDuration(at(s), to);
    // The departure command rechecks this after earlier steps (e.g. speech) in the same transaction.
    const path = passage(at(s), to, places);
    if (!path.allowed) throw Error("place_closed");
    return path.seconds;
  }
  function npcBoundary(s: Json, p: Json) {
    const request = object(p), trip = object(request.trip), actor = string(trip.actor), id = string(trip.id);
    const from = string(trip.from), to = string(trip.to), start = trip.start, end = trip.end;
    if (!Object.hasOwn(positions,actor) || typeof start !== "number" || typeof end !== "number" || !Number.isSafeInteger(start)
      || !Number.isSafeInteger(end) || start < 0 || end !== start + edgeDuration(from, to)) throw Error("npc_trip_invalid");
    const routes = trips(s), active = Object.hasOwn(routes, actor) ? routes[actor] : null;
    const payload = { id, actor, from, to, start, end } satisfies NpcTrip;
    if (request.kind === "departure" && clock.view().second >= start) {
      if (active || route(s)?.companion === actor || object(object(s).positions)[actor] !== from) {
        return [{ type: "move.npc-skipped", payload: { ...payload, at: start } }];
      }
      return [{ type: "move.npc-departed", payload: { ...payload, at: start } }];
    }
    if (request.kind !== "arrival" || clock.view().second < end) throw Error("npc_trip_not_due");
    if (!active || object(active).id !== id) return [{ type: "move.npc-skipped", payload: { ...payload, at: end } }];
    const saved = object(active);
    if (saved.start !== start || saved.end !== end || saved.from !== from || saved.to !== to) throw Error("npc_trip_mismatch");
    return [{ type: "move.npc-arrived", payload: { ...payload, at: end } }];
  }
  function departure(s: Json, to: string, id: string, companion: Json, seconds: number) {
    const now = clock.view();
    if (now.activity?.id !== id || now.activity.endSecond !== now.second + seconds) throw Error("travel_clock_mismatch");
    if (activityClock && activityClock.view().activity?.completionService !== NAVIGATION_COMPLETION_V1) throw Error("travel_clock_mismatch");
    return [{ type: "move.departed", payload: { id, from: at(s), to, companion, endSecond: now.activity.endSecond } }];
  }
  const domain=domainRegistry(ctx).register({namespace:"move",initial:{location:initial,positions,route:null,...(independent?{npcTrips:{}}:{}),...(opening?{openingPlaced:false}:{})},commands:{
    "move.depart":(s,p)=>{const x=object(p),to=string(x.destination),id=string(x.id),companion=x.companion;
      if (object(s).openingPlaced === false) throw Error("opening_required");
      if(companion!==null&&(typeof companion!=="string"||!visible(s).includes(companion)))throw Error("companion_unavailable");
      return departure(s, to, id, companion, duration(s, to));},
    "move.finish":(s,p)=>{const r=route(s),now=clock.view();if(!r||object(p).id!==r.id||now.activity||now.second!==r.endSecond)throw Error("travel_clock_mismatch");return [{type:"move.arrived",payload:{from:r.from,to:r.to,companion:r.companion,id:r.id}}];},
    ...(independent ? { "move.npc-boundary": npcBoundary } : {}),
  },reducers:{
    ...(opening ? { "move.opening-placed": openingPlacementEvent } : {}),
    "move.departed":(s,p)=>({...object(s),route:p}),
    "move.arrived":(s,p)=>{const r=route(s);if(!r||object(p).id!==r.id)throw Error("travel_route_invalid");const next={...object(object(s).positions)};if(r.companion)next[r.companion]=r.to;return {...object(s),location:r.to,positions:next,route:null};},
    ...(independent ? {
      "move.npc-departed": (s: Json, p: Json) => ({ ...object(s), npcTrips: { ...trips(s), [string(object(p).actor)]: p } }),
      "move.npc-arrived": (s: Json, p: Json) => {
        const actor = string(object(p).actor), active = { ...trips(s) };
        delete active[actor];
        return { ...object(s), npcTrips: active, positions: { ...object(object(s).positions), [actor]: object(p).to } };
      },
      "move.npc-skipped": (s: Json) => s,
    } : {}),
  }});
  ctx.effect(()=>domain.dispose);
  if (review && places) {
    // Only a prepared travel group may use an exception. Recheck the exact edge and arrival inside the transaction.
    const release = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(REVIEWED_DEPARTURE, (s, input, candidate) => {
      const req = object(input);
      if (candidate !== "allow" || route(s) || at(s) !== req.origin || object(s).openingPlaced === false)
        throw Error("passage_review_invalid");
      const path = passage(at(s), string(req.destination), places);
      if (path.allowed || path.seconds !== req.seconds || path.arrival.date !== req.date || path.arrival.time !== req.time
        || path.arrival.status !== req.status) throw Error("passage_review_stale");
      return departure(s, path.destination, string(req.id), null, path.seconds);
    });
    ctx.effect(() => release);
  }
  if (opening) mountOpeningPlacement(ctx, graph, domain.read);
  const current=()=>{const s=domain.read(),r=route(s);return r?`travel:${r.from}→${r.to} (${r.id})`:at(s);};
  if (places) ctx.provide(PASSAGES_V1, {
    current() { const s = domain.read(); return route(s) ? null : places.at(at(s)); },
    paths: () => paths(domain.read(), places),
  } satisfies PassagesV1);
  ctx.provide(LOCATION_V1, { current, view() {
    const s = domain.read();
    const exits = places ? paths(s, places).filter(p => p.allowed).map(p => p.destination)
      : route(s) ? [] : [...(graph[at(s)] as string[])];
    return { location: current(), exits };
  } } satisfies LocationV1);
  ctx.provide(TRAVEL_V1,{route:()=>route(domain.read()),visible:()=>visible(domain.read()),duration:to=>duration(domain.read(),to)} satisfies TravelV1);
  if (independent) ctx.provide(NPC_NAVIGATION_V1, { duration: edgeDuration, position(actor) {
    const s = domain.read(), map = object(object(s).positions);
    if (!Object.hasOwn(map, actor)) return null;
    const r = route(s), routes = trips(s), trip = Object.hasOwn(routes, actor) ? routes[actor] : null;
    if (trip) { const t = object(trip); return `travel:${t.from}→${t.to} (${t.id})`; }
    if (r?.companion === actor) return `travel:${r.from}→${r.to} (${r.id})`;
    return String(map[actor]);
  } } satisfies NpcNavigationV1);
  if(generic){ctx.provide(NAVIGATION_COMPLETION_V1,{namespace:"move",finish(a){const r=route(domain.read());if(!r||r.id!==a.id||r.endSecond!==a.endSecond||a.completionService!==NAVIGATION_COMPLETION_V1)throw Error("travel_clock_mismatch");return {type:"move.finish",payload:{id:r.id}};}} satisfies ActivityCompletionV1);
  ctx.provide(TRAVEL_ACTIVITY_V1,{start(id,to){return {id,label:`Travel to ${to}`,seconds:duration(domain.read(),to),completionService:NAVIGATION_COMPLETION_V1};}} satisfies TravelActivityV1);}
}};}
export const timedNavigation=makeTimedNavigation();
export const activityNavigation=makeTimedNavigation({ generic: true });
export const reviewedNavigation = makeTimedNavigation({ generic: true, gated: true, review: true });
export const placeNavigation = makeTimedNavigation({ generic: true, gated: true });
export const independentActivityNavigation=makeTimedNavigation({ generic: true, independent: true });
export const openingActivityNavigation = makeTimedNavigation({ generic: true, opening: true });
export const openingIndependentActivityNavigation = makeTimedNavigation({ generic: true, independent: true, opening: true });
