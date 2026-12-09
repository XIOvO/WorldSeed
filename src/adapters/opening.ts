import { OPENING_CONFIRM, OPENING_PLACE, OPENING_V1, type OpeningV1 } from "../sdk/services/opening.ts";
import type { AtomicGroupPort } from "../sdk/services/atomic-group.ts";

type OpeningHost = AtomicGroupPort & { service<T>(name: string): T | undefined };

export function createOpeningSession(host: OpeningHost) {
  const opening = host.service<OpeningV1>(OPENING_V1);
  if (!opening) return undefined;
  return {
    form: () => opening.form(),
    preview: (answers: unknown) => opening.preview(answers),
    current: () => opening.current(),
    confirm(answers: unknown, signal?: AbortSignal) {
      const preview = opening.preview(answers);
      const request = host.prepareGroup({ id: "opening:confirm", steps: [
        { type: OPENING_PLACE, mode: "prepared", payload: { location: preview.location } },
        { type: OPENING_CONFIRM, mode: "prepared", payload: preview.answers },
      ] }, signal);
      if (request.kind === "committed") return request.receipt;
      try { return host.executeGroup(request.ticket, [null, null]); }
      finally { host.cancelGroup(request.ticket); }
    },
  };
}
