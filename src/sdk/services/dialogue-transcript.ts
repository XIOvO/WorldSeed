/** Actual committed utterances, never repeated player text for additional respondents. */
export const DIALOGUE_TRANSCRIPT_V1="world.dialogue-transcript.v1";
export const TRANSCRIPT_CONTEXT_V1="world.context-source.transcript.v1";
export interface DialogueUtterance {speaker:string|null;text:string;location:string;audience:readonly string[];}
export interface NonspokenInvitation {actor:string;destination:string;location:string;audience:readonly string[];}
export interface DialogueTranscriptV1 {utterances():readonly DialogueUtterance[];invitations():readonly NonspokenInvitation[];}
