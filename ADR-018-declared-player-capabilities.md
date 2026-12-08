# ADR-018: Declared player action capabilities

Status: implemented, subject to the regression gate in DEVELOPMENT_PLAN.md.

## Decision

Keep the locked Kernel, Host, SDK contracts and old profiles unchanged. Add a versioned capability service, a catalog-driven interpreter v2 and a generic application session. Compose their concrete providers explicitly in a new world profile. The standard providers bridge existing dialogue, navigation and time owners rather than introducing a second state engine.

The interpreter first selects one currently available action and whether the entire original input is speech. It then selects bounded parameters for that action only. Literal parsing belongs to the provider and is deterministic. Unknown actions, unknown parameters, insufficient confidence and malformed results do not execute commands. Action descriptions and player-visible context are the only domain information needed by the model; it never receives executable commands. Plain dialogue preserves original text and remains a separate trusted application path.

Confirmation is single-use, revision-bound, expiring and cancelled by newer input. The session revalidates the action before and after asynchronous planning. Providers submit read-only proposals containing domain-owned steps before/after clock calculation, numeric duration and optional activity start. The adapter combines concurrent speech and action durations, applies existing activity constraints and submits the existing prepared/group transaction. Domain owners retain final validation and emit their actual events; L0 may consume those through its existing metadata contract. No model can commit state directly.

## Alternatives and limits

A documentation-only convention cannot enforce runtime compatibility. Hard-coded action branches require interpreter edits each time. Discovery of arbitrary packages or a separate workflow engine would add unnecessary complexity. Explicit Cordis service injection and bounded schemas reuse existing composition and settlement.

The current version resolves one physical action per input, up to 18 available descriptors, six parameters each, and 18 options per choice; unsupported combinations require clarification. The numeric wait parser supports explicit Arabic numerals and a bounded duration. The existing atomic group contract permits one command per namespace; providers must respect that limit. Dynamic catalogs are trusted in-process services, not an untrusted-code sandbox. Confirmation UI and actual model quality are not validated by local fixture tests. The old pinned interpreter and timed adapter remain available.

See [接入指南](PLAYER_ACTION_PLUGIN_GUIDE.md) for extension steps.
