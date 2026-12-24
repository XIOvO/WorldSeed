import type { CalendarDay } from "./calendar.ts";

export const PHONE_V1 = "world.phone.v1";
export const PHONE_OPPORTUNITY = "world.opportunity.phone.v1";
export type PhoneContact = {
  actor: string; name: string;
  outreach?: { hour: number; reason: string };
};
export type PhoneMessage = {
  id: number; thread: number; actor: string | null; text: string;
  date: string; time: string; audience: string[];
};
export type Appointment = {
  id: number; date: string; time: string; title: string; messageId: number | null; dismissed: boolean;
  actor?: string; place?: string;
};
export type Conversation = {
  id: number; title: string; members: string[]; unread: number; latest: PhoneMessage | null;
};

/** A player-only projection. NPCs receive a bounded excerpt of their own conversation. */
export interface PhoneV1 {
  contacts(): { actor: string; name: string; thread: number }[];
  inbox(): Conversation[];
  history(thread: number): PhoneMessage[];
  calendar(date?: string): CalendarDay & { personal: Appointment[] };
  reminders(): Appointment[];
}
