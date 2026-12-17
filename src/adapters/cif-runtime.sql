-- One timeline per database. No dependency on the legacy state envelope.
PRAGMA user_version = 1;

-- L0 points back to committed events. A participant is not necessarily an observer.
CREATE TABLE cif_evidence (
  evidence_id TEXT PRIMARY KEY,
  event_sequence INTEGER NOT NULL UNIQUE CHECK(event_sequence > 0),
  event_type TEXT NOT NULL,
  game_second INTEGER,
  location TEXT
) STRICT;
CREATE TABLE cif_observation (
  actor_id TEXT NOT NULL,
  evidence_id TEXT NOT NULL REFERENCES cif_evidence,
  PRIMARY KEY(actor_id, evidence_id)
) STRICT, WITHOUT ROWID;

-- L1: several interpretations may refer to the same observation.
CREATE TABLE cif_memory (
  actor_id TEXT NOT NULL,
  memory_id TEXT NOT NULL,
  day INTEGER NOT NULL CHECK(day > 0),
  content TEXT NOT NULL,
  importance REAL NOT NULL CHECK(importance BETWEEN 0 AND 1),
  PRIMARY KEY(actor_id, memory_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX cif_memory_day ON cif_memory(actor_id, day, importance DESC);
CREATE TABLE cif_memory_source (
  actor_id TEXT NOT NULL,
  memory_id TEXT NOT NULL,
  evidence_id TEXT NOT NULL,
  PRIMARY KEY(actor_id, memory_id, evidence_id),
  FOREIGN KEY(actor_id, memory_id) REFERENCES cif_memory,
  FOREIGN KEY(actor_id, evidence_id) REFERENCES cif_observation
) STRICT, WITHOUT ROWID;
CREATE INDEX cif_memory_by_observation ON cif_memory_source(actor_id, evidence_id);

-- One stable entry can have many revisions. A social target can also be the player.
CREATE TABLE cif_cognition (
  actor_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  section TEXT,
  target_id TEXT,
  PRIMARY KEY(actor_id, item_id),
  CHECK((kind = 'social') = (target_id IS NOT NULL)),
  CHECK((kind = 'identity') = (section IS NOT NULL))
) STRICT, WITHOUT ROWID;
CREATE INDEX cif_cognition_target ON cif_cognition(actor_id, target_id) WHERE target_id IS NOT NULL;

CREATE TABLE cif_revision (
  actor_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version >= 1),
  content TEXT NOT NULL,
  status TEXT,
  confidence REAL CHECK(confidence BETWEEN 0 AND 1),
  retired_day INTEGER CHECK(retired_day > 0),
  PRIMARY KEY(actor_id, item_id, version),
  FOREIGN KEY(actor_id, item_id) REFERENCES cif_cognition
) STRICT, WITHOUT ROWID;
CREATE UNIQUE INDEX cif_one_current ON cif_revision(actor_id, item_id) WHERE retired_day IS NULL;
CREATE VIEW cif_current AS
SELECT actor_id, item_id, kind, section, target_id, version, content, status, confidence
FROM cif_cognition JOIN cif_revision USING(actor_id, item_id) WHERE retired_day IS NULL;

-- Impacts evaluate the version in force at the time, even when it was never revised.
CREATE TABLE cif_impact (
  actor_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  evidence_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('support','oppose')),
  effective REAL NOT NULL CHECK(effective >= 0),
  reason TEXT NOT NULL,
  day INTEGER NOT NULL CHECK(day > 0),
  PRIMARY KEY(actor_id, item_id, version, evidence_id, group_id),
  FOREIGN KEY(actor_id, item_id, version) REFERENCES cif_revision,
  FOREIGN KEY(actor_id, evidence_id) REFERENCES cif_observation
) STRICT, WITHOUT ROWID;
CREATE INDEX cif_impact_by_observation ON cif_impact(actor_id, evidence_id);

-- No fixed list of world-specific state fields.
CREATE TABLE cif_condition (
  actor_id TEXT NOT NULL,
  field TEXT NOT NULL,
  content TEXT NOT NULL,
  phase TEXT,
  since_second INTEGER NOT NULL,
  until_second INTEGER,
  PRIMARY KEY(actor_id, field),
  CHECK(until_second IS NULL OR until_second > since_second)
) STRICT, WITHOUT ROWID;
