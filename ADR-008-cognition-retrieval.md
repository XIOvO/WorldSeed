# ADR-008 — Bounded cognition retrieval (R3.6.1)

Status: locally verified, 2026-12-06. User approved R3.6.1 after the R3.6 pressure diagnostic.

## Decision

Recall selects L1 memories and authorized pending Evidence; it never reads raw L0 history. Cognition retrieval selects current L2 entries, while all existing L3 Identity entries remain mandatory under the established gate. Cognition Check, revisions, confidence, the ledger, source attribution and persistence are unchanged. A retrieved claim is not confirmed objective knowledge.

Add `world.cognition-retrieval.v1`: a pure synchronous ranker receives the current actor query and a scoped corpus of optional current cognition (ID, kind, text, optional relationship target). Return only IDs and scores in [0,1]. No database, other actor corpus, historical versions or write capability. The default plugin uses NFKC, Han bigrams, word matching with inverse document frequency, weaker scene matches and background preference for beliefs/social models (especially player and present targets). No match is not proof of irrelevance. No remote request or embedding. It is separate from memory retrieval because scoring semantics differ; a later alternative may implement the same port.

The opt-in v5 owner preserves every Identity entry (authored initial cap 64), selects at most 32 optional entries and validates result count, unique IDs, membership and finite bounded scores. It reconstructs text and ownership from the committed actor snapshot, then maps score to optional priority. The unchanged context builder enforces row and character budgets and rejects mandatory overflow. Thus source returns at most 96 fragments, below its 128 cap. No entries deleted during retrieval. Empty queries (e.g. daily-memory context) use background/scene matches. Selection is a current snapshot, not a historical appraisal.

## Compatibility, limits and tests

`boundedCognitionCampus` explicitly selects the v5 owner and the ranker; v1–v4 remain unchanged, same cognition-check v3 and context-source v1 contracts. The exact profile pin still rejects a different composition for existing saves; no migration promised. Ranker failure fails closed through the original context builder; no new writes. Old v4 pressure diagnostic intentionally remains reproducible. Existing 256 stored-entry cap remains; additional claims are retained in original evidence/memory where applicable, not necessarily indexed in L2. Identity character overflow remains an explicit error; no silent omission of mandatory personality. Lexical relevance is approximate; context character limits are not token limits. No global retrieval index, semantic/vector/graph service, prompt protocol, or real-model quality claim.

Tests use real temporary SQLite plus actual Pi faux: eight days of 32 independently attributed claims, retrieval of a first-day claim, identity continuity, scoped corpus and actor isolation, successful actual turn and restart; replacement ranker and invalid/foreign ID rejection, missing dependency. Full original regression preserved.
