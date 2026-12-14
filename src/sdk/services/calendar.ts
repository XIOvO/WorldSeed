export const WORLD_CALENDAR_V1 = "world.calendar.v1";
export const CALENDAR_CONTEXT_V1 = "world.context-source.calendar.v1";

/** UTC game date, Sunday = 0. Activities are public plans, never evidence of attendance. */
export type CalendarDay = {
  date: string;
  weekday: number;
  template: string;
  label: string;
  flags: Record<string, boolean>;
  activities: { id: string; time: string; title: string }[];
};

export interface WorldCalendarV1 {
  today(): CalendarDay;
  on(date: string): CalendarDay;
}
