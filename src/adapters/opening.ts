import { OPENING_CONFIRM, OPENING_PLACE, OPENING_V1, type OpeningV1 } from "../sdk/services/opening.ts";
import type { AtomicGroupPort } from "../sdk/services/atomic-group.ts";

export type OpeningExtras = {contacts:string[];item?:string;date?:string};
type OpeningHost = AtomicGroupPort & { service<T>(name: string): T | undefined };

export function createOpeningSession(host: OpeningHost) {
  const opening = host.service<OpeningV1>(OPENING_V1);
  if (!opening) return undefined;
  return {
    form: () => opening.form(),
    preview: (answers: unknown) => opening.preview(answers),
    current: () => opening.current(),
    confirm(answers: unknown, signal?: AbortSignal, extras?:OpeningExtras) {
      const preview = opening.preview(answers);
      const steps: import("../sdk/services/atomic-group.ts").GroupStep[] = [
        { type: OPENING_PLACE, mode: "prepared", payload: { location: preview.location } },
        { type: OPENING_CONFIRM, mode: "prepared", payload: preview.answers },
      ];
      if(extras?.date)steps.unshift({type:"clock.opening-date",mode:"sync",payload:{date:extras.date}});
      if(extras?.contacts.length)steps.push({type:"phone.initial-contacts",mode:"sync",payload:{actors:extras.contacts}});
      if(extras?.item)steps.push({type:"items.discover",mode:"prepared",payload:{id:"opening-item",location:preview.location}});
      const request = host.prepareGroup({id:"opening:confirm",steps},signal);
      if (request.kind === "committed") return request.receipt;
      try { return host.executeGroup(request.ticket, steps.map(s=>s.type==="items.discover"?{name:extras!.item!}:null)); }
      finally { host.cancelGroup(request.ticket); }
    },
  };
}
