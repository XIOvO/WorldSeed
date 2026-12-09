/** Agent V1 is a candidate-only service. It owns no world truth or persistence. */
export const AGENT_V1 = "world.agent.v1";
export interface AgentObservation {
  self: { id: string; profile: string };
  scene: { location: string; visibleCharacterIds: readonly string[] };
  playerText: string;
  recentPublicDialogue: readonly { character: string; player: string; reply: string }[];
  /** Earlier candidates in this exchange only. These have not been committed. */
  provisionalDialogue?: readonly { speaker: string; text: string }[];
}
export interface AgentCandidate { kind: "speak"; text: string; }
export interface AgentV1 {
  decide(observation: Readonly<AgentObservation>, signal?: AbortSignal): Promise<AgentCandidate>;
}

/** Shape and budget guard only. The future observation owner must establish visibility before calling it. */
export function normalizeAgentObservation(input: Readonly<AgentObservation>): AgentObservation {
  const text = (value: unknown, max: number, allowEmpty = false): string => {
    if (typeof value !== "string" || value.length > max || (!allowEmpty && !value.trim())) throw new Error("agent_observation_invalid");
    return value;
  };
  if (!input?.self || !input.scene || !Array.isArray(input.scene.visibleCharacterIds) || input.scene.visibleCharacterIds.length > 32
    || !Array.isArray(input.recentPublicDialogue) || input.recentPublicDialogue.length > 12) throw new Error("agent_observation_invalid");
  const self = { id: text(input.self.id, 160), profile: text(input.self.profile, 4000, true) };
  const visibleCharacterIds = input.scene.visibleCharacterIds.map(id => text(id, 160));
  if (!visibleCharacterIds.includes(self.id)) throw new Error("agent_observation_invalid");
  const draft = input.provisionalDialogue;
  if (draft !== undefined && (!Array.isArray(draft) || draft.length > 7)) throw new Error("agent_observation_invalid");
  const provisionalDialogue = draft?.map(line => ({ speaker: text(line?.speaker, 160), text: text(line?.text, 2000) }));
  if (provisionalDialogue && (new Set(provisionalDialogue.map(line => line.speaker)).size !== provisionalDialogue.length ||
      provisionalDialogue.some(line => line.speaker === self.id || !visibleCharacterIds.includes(line.speaker)))) {
    throw new Error("agent_observation_invalid");
  }
  return { self, scene: { location: text(input.scene.location, 160), visibleCharacterIds }, playerText: text(input.playerText, 4000),
    recentPublicDialogue: input.recentPublicDialogue.map(turn => ({ character: text(turn?.character, 160), player: text(turn?.player, 4000), reply: text(turn?.reply, 2000) })),
    ...(provisionalDialogue?.length ? { provisionalDialogue } : {}) };
}

export function normalizeAgentCandidate(input: unknown): AgentCandidate {
  const candidate = input as Partial<AgentCandidate> | null;
  if (candidate?.kind !== "speak" || typeof candidate.text !== "string" || !candidate.text.trim() || candidate.text.length > 2000) throw new Error("agent_candidate_invalid");
  return { kind: "speak", text: candidate.text };
}
