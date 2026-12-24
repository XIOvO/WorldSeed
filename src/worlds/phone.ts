import { object, type WorldProfile } from "../sdk/index.ts";
import { PHONE_OPPORTUNITY, type PhoneContact } from "../sdk/services/phone.ts";
import { WORLD_CALENDAR_V1 } from "../sdk/services/calendar.ts";
import { PERCEPTION_V1 } from "../sdk/services/perception.ts";
import type { ContextSourceBinding } from "../sdk/services/context.ts";
import type { EventMetadataBinding } from "../sdk/services/evidence-events.ts";
import type { EvidenceProjectorBinding } from "../sdk/services/evidence.ts";
import { eventEvidenceStore } from "../plugins/evidence/events.ts";
import { evidenceQuotes } from "../plugins/evidence/quotes.ts";
import { gmPlugin } from "../plugins/gm/index.ts";
import type {Catalog} from "../plugins/phone/catalog.ts";
import { phone,phoneWithCatalog } from "../plugins/phone/index.ts";
import { phoneEvidence, PHONE_META, PHONE_QUOTES } from "../plugins/phone/evidence.ts";
import { calendar, type CalendarConfig } from "../plugins/calendar/index.ts";
import { calendarContext } from "../plugins/calendar-context/index.ts";
import { CALENDAR_CONTEXT_V1 } from "../sdk/services/calendar.ts";
import { contextBuilder } from "../plugins/context-builder/index.ts";

/** Final optional composition. Reuse a mounted calendar or supply one explicitly. */
export function withPhone<T extends WorldProfile>(base: T, contacts: PhoneContact[], schedule?: CalendarConfig):
    Omit<T, keyof WorldProfile> & WorldProfile {
  const find = (id: string) => base.plugins.find(p => p.module.id === id);
  const clock = find("day-clock"), archive = find("evidence"), quotes = find("evidence-quotes"), gm = find("gm");
  const hasCalendar = base.plugins.some(p => p.module.provides.includes(WORLD_CALENDAR_V1));
  if (!clock || !archive || archive.module.version !== "2.0.0" || !quotes || find("phone") ||
      hasCalendar === !!schedule || !find("context-builder")) throw Error("phone_profile_invalid");
  const cif = find("character-cif");
  if (!cif) throw Error("phone_cif_required");
  const roster = object(cif.config).actors as {actorId:string}[];
  if (contacts.some(c => !roster.some(a => a.actorId === c.actor))) throw Error("phone_actor_unknown");
  const plugins: WorldProfile["plugins"][number][] = [];
  for (const p of base.plugins) {
    if (p === gm) continue;
    if (p === archive || p === quotes) {
      const bindings = object(p.config).sources as unknown as EventMetadataBinding[];
      const sources = [...bindings,{eventType:"phone.posted",service:p === archive ? PHONE_META : PHONE_QUOTES}];
      if (!plugins.some(entry => entry.module === phoneEvidence)) plugins.push({module:phoneEvidence,config:null});
      plugins.push({ module:p === archive ? eventEvidenceStore(sources) : evidenceQuotes(sources as EvidenceProjectorBinding[]),
        config:{sources:sources.map(x=>({...x}))} });
    } else if (schedule && p.module.id === "context-builder") {
      const settings = object(p.config);
      const sources = [...settings.sources as unknown as ContextSourceBinding[], {service:CALENDAR_CONTEXT_V1,scope:"public" as const}];
      plugins.push({module:calendar,config:schedule},{module:calendarContext,config:null},
        {module:contextBuilder(sources,p.module.inject.includes(PERCEPTION_V1)),config:{...settings,sources:sources.map(x=>({...x}))}});
    } else plugins.push(p);
  }
  const providers = [...(gm ? object(gm.config).providers as string[] : []), PHONE_OPPORTUNITY];
  plugins.push({module:phone,config:{contacts:structuredClone(contacts)}},
    {module:gmPlugin(providers),config:{providers,initialSecond:object(clock.config).secondOfDay}});
  return {...base,id:base.id+"-phone",plugins};
}

/** Cold opt-in only. Existing phone saves keep the original identity. */
export function withSocialPhone<T extends WorldProfile>(base:T,catalog?:Catalog): Omit<T,keyof WorldProfile> & WorldProfile {
  const plugins: WorldProfile["plugins"][number][]=[];
  if (!base.plugins.some(p=>p.module.id==="phone") || !base.plugins.some(p=>p.module.id==="gm"))
    throw Error("social_phone_dependencies_missing");
  for (const p of base.plugins) {
    if (p.module.id==="phone") {
      plugins.push({module:catalog ? phoneWithCatalog(catalog) : p.module,config:{...object(p.config),social:true}});
    } else if (p.module.id==="evidence" && p.module.version==="2.0.0") {
      if (!plugins.some(x=>x.module.id==="phone-evidence")) plugins.push({module:phoneEvidence,config:null});
      const sources=[...object(p.config).sources as unknown as EventMetadataBinding[]];
      for(const eventType of ["phone.posted","phone.published","phone.commented","phone.liked"]) {
        if(!sources.some(s=>s.eventType===eventType)) sources.push({eventType,service:PHONE_META});
      }
      plugins.push({module:eventEvidenceStore(sources),config:{sources:sources.map(s=>({...s}))}});
    } else plugins.push(p);
  }
  return {...base,id:base.id+"-social",plugins};
}
