-- Disposable adapter for cognition v6, evidence v2 and current campus memory.
INSERT INTO cif_evidence
SELECT r.value ->> 'id', r.value ->> 'sourceSequence', r.value ->> 'sourceType',
       r.value ->> '$.time.second', r.value ->> 'location'
FROM input s, json_each(s.value,'$.records') r WHERE s.namespace='evidence';
INSERT INTO cif_observation
SELECT a.value, r.value ->> 'id'
FROM input s, json_each(s.value,'$.records') r, json_each(r.value,'$.audience') a
WHERE s.namespace='evidence';

CREATE TEMP VIEW memories AS
SELECT a.value ->> 'id' AS actor, d.value ->> 'day' AS day, m.value AS entry
FROM input s, json_each(s.value,'$.actors') a, json_each(a.value,'$.days') d,
     json_each(d.value,'$.entries') m WHERE s.namespace='daily-memory';
INSERT INTO cif_memory
SELECT actor, entry ->> 'id', day, entry ->> 'content', entry ->> 'importance' FROM memories;
INSERT INTO cif_memory_source
SELECT actor, entry ->> 'id', e.value FROM memories, json_each(entry,'$.evidenceIds') e;
DROP VIEW memories;

CREATE TEMP VIEW current_entries AS
SELECT a.value ->> 'actorId' AS actor, e.value AS entry
FROM input s, json_each(s.value,'$.actors') a, json_each(a.value,'$.entries') e
WHERE s.namespace='cognition';
INSERT INTO cif_cognition
SELECT actor, entry ->> 'id', entry ->> 'kind', entry ->> 'section', entry ->> 'targetId'
FROM current_entries;
INSERT INTO cif_revision
SELECT actor, entry ->> 'id', entry ->> 'version', entry ->> 'text',
       entry ->> 'status', entry ->> 'confidence', NULL FROM current_entries;
DROP VIEW current_entries;

CREATE TEMP VIEW tracking AS
SELECT a.value ->> 'actorId' AS actor, t.value ->> 'targetId' AS item, t.value AS ledger
FROM input s, json_each(s.value,'$.actors') a, json_each(a.value,'$.tracking') t
WHERE s.namespace='cognition';
-- v6 preserves prior text, but not prior status or confidence.
INSERT INTO cif_revision
SELECT actor, item, r.value ->> 'version', r.value ->> 'text', NULL, NULL, r.value ->> 'day'
FROM tracking, json_each(ledger,'$.revisions') r;
INSERT INTO cif_impact
SELECT actor, item, i.value ->> 'version', i.value ->> 'evidenceId', i.value ->> 'groupId',
       i.value ->> 'direction', i.value ->> 'effective', i.value ->> 'reason', i.value ->> 'day'
FROM tracking, json_each(ledger,'$.impacts') i;
DROP VIEW tracking;

INSERT INTO cif_condition
SELECT a.value ->> 'actor', i.value ->> 'field', i.value ->> 'text',
       i.value ->> 'phase', i.value ->> 'since', i.value ->> 'until'
FROM input s, json_each(s.value,'$.actors') a, json_each(a.value,'$.items') i
WHERE s.namespace='character-state' AND
  (i.value ->> 'until' IS NULL OR i.value ->> 'until' > (SELECT value ->> 'second' FROM input WHERE namespace='clock'));
DROP TABLE input;
