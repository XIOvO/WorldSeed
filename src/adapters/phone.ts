import { randomUUID } from "node:crypto";
import type { Json, Receipt } from "../sdk/index.ts";
import type { PhoneV1 } from "../sdk/services/phone.ts";

/** Trusted UI/GM actions. Contact exchange is a confirmed world action, never a model-supplied address. */
export function phoneSession<M>(view: PhoneV1, check: () => void,
  commit: (type:string,payload:Json,requestId:string,actor?:string) => Promise<{receipt:Receipt;maintenance:M}>) {
  const write = (type:string,payload:Json,id?:string,actor?:string) =>
    commit("phone."+type,payload,"phone:"+(id ?? randomUUID()),actor);
  return {
    contacts() { check(); return view.contacts(); },
    inbox() { check(); return view.inbox(); },
    history(thread:number) { check(); return view.history(thread); },
    calendar(date?:string) { check(); return view.calendar(date); },
    reminders() { check(); return view.reminders(); },
    addContact: (actor:string) => write("contact",{actor},"contact:"+actor,actor),
    group: (title:string,members:string[]) => write("group",{title,members:[...members]}),
    send: (id:number,body:string,requestId?:string) => write("send",{id,body},requestId === undefined ? undefined : "send:"+requestId),
    read: (id:number) => write("read",{id}),
    plan: (date:string,time:string,title:string,messageId:number|null=null) => write("plan",{date,time,title,messageId}),
    cancel: (id:number) => write("cancel",{id}),
    dismiss: (id:number) => write("dismiss",{id}),
  };
}
