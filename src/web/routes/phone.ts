import type { IncomingMessage, ServerResponse } from "node:http";
import { readJsonBody, reply, stringList, trimmed } from "../http.ts";
import type { PlayerGame, WebRuntime } from "../runtime.ts";

function readPhoneState(rt: WebRuntime, game: PlayerGame) {
  if (!game.phone || (game.opening && !game.opening.current())) {
    return {
      available: Boolean(game.phone),
      locked: true,
      contacts: [],
      availableActors: [],
      inbox: [],
      histories: {} as Record<number, ReturnType<NonNullable<typeof game.phone>["history"]>>,
      calendar: null,
      reminders: [],
      unreadTotal: 0,
    };
  }
  const contacts = game.phone.contacts();
  const inbox = game.phone.inbox();
  const histories: Record<number, ReturnType<typeof game.phone.history>> = {};
  for (const conv of inbox) histories[conv.id] = game.phone.history(conv.id);
  const addedSet = new Set(contacts.map(c => c.actor));
  return {
    available: true,
    timeline: game.phone.timeline(),
    locked: false,
    contacts,
    availableActors: rt.knownActors.filter(a => !addedSet.has(a)),
    inbox,
    histories,
    calendar: game.phone.calendar(),
    reminders: game.phone.reminders(),
    unreadTotal: inbox.reduce((sum, c) => sum + c.unread, 0),
  };
}

export async function handlePhone(
  rt: WebRuntime,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (req.method === "GET" && pathname === "/api/phone") {
    return reply(res, 200, await rt.saves.use(game => readPhoneState(rt, game)));
  }

  if (req.method !== "POST" || !pathname.startsWith("/api/phone/")) return false;

  if (pathname === "/api/phone/contact") {
    const actor = trimmed((await readJsonBody(req)).actor);
    if (!actor) return reply(res, 400, { error: "missing_actor" });
    return reply(res, 200, await rt.saves.use(async game => {
      if (!game.phone) throw Error("phone_not_supported");
      await game.phone.addContact(actor);
      return readPhoneState(rt, game);
    }));
  }

  if (pathname === "/api/phone/group") {
    const body = await readJsonBody(req);
    const title = trimmed(body.title);
    const members = stringList(body.members);
    if (!title || members.length < 2) return reply(res, 400, { error: "invalid_group" });
    return reply(res, 200, await rt.saves.use(async game => {
      if (!game.phone) throw Error("phone_not_supported");
      await game.phone.group(title, members);
      return readPhoneState(rt, game);
    }));
  }

  if (pathname === "/api/phone/send") {
    const body = await readJsonBody(req);
    const threadId = Number(body.threadId);
    const text = trimmed(body.text);
    if (!Number.isInteger(threadId) || threadId <= 0 || !text) {
      return reply(res, 400, { error: "invalid_phone_message" });
    }
    return reply(res, 200, await rt.saves.use(async game => {
      if (!game.phone) throw Error("phone_not_supported");
      await game.phone.send(threadId, text);
      // Let GM advance 1 minute so offline/online phone replies can settle naturally.
      await game.explicit({ id: "time.wait", args: { seconds: "60" } }).catch(() => {});
      return readPhoneState(rt, game);
    }));
  }

  if (pathname === "/api/phone/social") {
    const b = await readJsonBody(req);
    const key = b.requestId;
    if (typeof key !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(key)) {
      return reply(res, 400, { error: "invalid_social_request" });
    }
    return reply(res, 200, await rt.saves.use(async game => {
      const phone = game.phone;
      if (!phone || phone.timeline() === null) throw Error("phone_social_unavailable");
      if (b.kind === "publish" && typeof b.text === "string" && (b.image === null || typeof b.image === "string") &&
        (b.audience === null || (Array.isArray(b.audience) && b.audience.every(x => typeof x === "string")))) {
        await phone.publish(b.text, b.audience, b.image, key);
      } else if (b.kind === "like" && typeof b.post === "number" && typeof b.liked === "boolean") {
        await phone.like(b.post, b.liked, key);
      } else if (b.kind === "comment" && typeof b.post === "number" && typeof b.text === "string") {
        await phone.comment(b.post, b.text, key);
      } else {
        throw Error("phone_social_invalid");
      }
      return readPhoneState(rt, game);
    }));
  }

  if (pathname === "/api/phone/read") {
    const threadId = Number((await readJsonBody(req)).threadId);
    if (!Number.isInteger(threadId) || threadId <= 0) return reply(res, 400, { error: "invalid_thread_id" });
    return reply(res, 200, await rt.saves.use(async game => {
      if (!game.phone) throw Error("phone_not_supported");
      await game.phone.read(threadId);
      return readPhoneState(rt, game);
    }));
  }

  if (pathname === "/api/phone/plan") {
    const body = await readJsonBody(req);
    const date = trimmed(body.date);
    const time = trimmed(body.time);
    const title = trimmed(body.title);
    if (!date || !time || !title) return reply(res, 400, { error: "invalid_plan" });
    return reply(res, 200, await rt.saves.use(async game => {
      if (!game.phone) throw Error("phone_not_supported");
      await game.phone.plan(date, time, title, null);
      return readPhoneState(rt, game);
    }));
  }

  if (pathname === "/api/phone/cancel" || pathname === "/api/phone/dismiss") {
    const id = Number((await readJsonBody(req)).id);
    if (!Number.isInteger(id) || id <= 0) return reply(res, 400, { error: "invalid_plan_id" });
    return reply(res, 200, await rt.saves.use(async game => {
      if (!game.phone) throw Error("phone_not_supported");
      if(pathname==="/api/phone/dismiss") await game.phone.dismiss(id);
      else await game.phone.cancel(id);
      return readPhoneState(rt, game);
    }));
  }

  return false;
}
