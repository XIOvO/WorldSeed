import { DOMAIN_REGISTRY, domainRegistry, object, string, type Json, type PluginModule } from "../../sdk/index.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../../sdk/services/dialogue.ts";

/** Deterministic no-model placeholder; later Agent providers use the same domain interface. */
export const dialogue: PluginModule = {
  id: "dialogue", version: "1.0.0", inject: [DOMAIN_REGISTRY, LOCATION_V1], provides: [DIALOGUE_V1],
  apply(ctx, config) {
    const location = ctx.get(LOCATION_V1) as LocationV1;
    const characters = object(object(config).characters);
    for (const value of Object.values(characters)) { const character = object(value); string(character.location); string(character.reply); }
    const available = () => Object.keys(characters).filter(id => object(characters[id]).location === location.current()).sort();
    const domain = domainRegistry(ctx).register({ namespace: "talk", initial: { turns: [] },
      commands: { "talk.say": (_state, payload) => {
        const character = string(object(payload).character);
        const player = string(object(payload).text);
        if (!available().includes(character)) throw new Error("character_unavailable");
        return [{ type: "talk.spoke", payload: { character, player, reply: string(object(characters[character]).reply) } }];
      } },
      reducers: { "talk.spoke": (state, payload) => ({ turns: [...(object(state).turns as Json[]), payload] }) },
    });
    ctx.effect(() => domain.dispose);
    const service: DialogueV1 = { available, history: () => (object(domain.read()).turns as Json[]).map(value => {
      const turn = object(value); return { character: string(turn.character), player: string(turn.player), reply: string(turn.reply) };
    }) };
    ctx.provide(DIALOGUE_V1, service);
  },
};
