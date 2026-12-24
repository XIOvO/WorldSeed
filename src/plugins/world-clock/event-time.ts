import {object,type PluginModule} from "../../sdk/index.ts";
import {EVENT_TIME_V1,type EventTime,type EventTimeV1} from "../../sdk/services/evidence-events.ts";
import {WORLD_CLOCK_V1,type WorldClockV1} from "../../sdk/services/world-clock.ts";

/** Clock-domain replay, independent of the archive and all other game domains. */
export const eventTime:PluginModule={id:"event-time",version:"1.0.0",inject:[WORLD_CLOCK_V1],provides:[EVENT_TIME_V1],apply(ctx,config){
  const c=object(config),date=c.date,start=c.secondOfDay,baseEpoch=typeof date==="string"?Date.parse(date+"T00:00:00Z"):NaN;
  if(!Number.isFinite(baseEpoch)||new Date(baseEpoch).toISOString().slice(0,10)!==date||typeof start!=="number"||!Number.isSafeInteger(start)||start<0||start>=86400)throw Error("event_time_config_invalid");
  const clock=ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
  const service:EventTimeV1={timeline(events){
    let epoch=baseEpoch,second=start,prior=0;const rows=new Map<number,EventTime>();
    const stamp=():EventTime=>{const iso=new Date(epoch+second*1000).toISOString();return {second,day:Math.floor(second/86400)+1,date:iso.slice(0,10),time:iso.slice(11,19)};};
    for(const event of events){if(!Number.isSafeInteger(event.sequence)||event.sequence<=prior)throw Error("event_time_history_invalid");prior=event.sequence;
      if(event.type==="clock.date-chosen"){
        const origin=object(event.payload).origin;
        if(typeof origin!=="number"||!Number.isSafeInteger(origin))throw Error("event_time_history_invalid");
        epoch=origin;
      }
      if(event.type==="clock.day-ended"){if(object(event.payload).day!==Math.floor(second/86400)+1)throw Error("event_time_history_invalid");second=(Math.floor(second/86400)+1)*86400;}
      else if(event.type==="clock.advanced"){const p=object(event.payload);if(p.from!==second||typeof p.to!=="number"||!Number.isSafeInteger(p.to)||p.to<=second||Math.floor(p.to/86400)!==Math.floor(second/86400))throw Error("event_time_history_invalid");second=p.to;}
      rows.set(event.sequence,stamp());
    }
    const final=stamp(),actual=clock.view();if(final.second!==actual.second||final.date!==actual.date||final.time!==actual.time)throw Error("event_time_history_invalid");return rows;
  }};ctx.provide(EVENT_TIME_V1,service);
}};
