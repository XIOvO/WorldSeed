export const WORLD_CLOCK_V1 = "world.clock.v1";
export const SPEECH_DURATION_V1 = "world.speech-duration.v1";
export interface ActivityBoundary { id: string; label: string; endSecond: number; }
export interface ClockView { second: number; day: number; date: string; time: string; weekday: number; activity: ActivityBoundary | null; }
export interface WorldClockV1 { view(): ClockView; }
/** Pure estimated duration of utterances, not narration or model execution time. */
export interface SpeechDurationV1 { seconds(utterances: readonly string[]): number; }
