-- Offline, approved initial profiles only. No session tables or runtime writes.
CREATE TABLE cif_release (
  release_id INTEGER PRIMARY KEY,
  world_id TEXT NOT NULL,
  scenario_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  start_at TEXT,
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  CHECK ((scenario_id = '') = (start_at IS NULL)),
  UNIQUE (world_id, scenario_id, version),
  UNIQUE (release_id, world_id)
) STRICT;

-- Immutable character snapshots. Empty stage is reserved for whole-world publications.
CREATE TABLE cif_actor (
  actor_key INTEGER PRIMARY KEY,
  world_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  stage_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  UNIQUE (world_id, actor_id, stage_id, revision),
  UNIQUE (actor_key, world_id, actor_id)
) STRICT;

CREATE TABLE cif_release_actor (
  release_id INTEGER NOT NULL,
  world_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_key INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  profile_position INTEGER CHECK (profile_position >= 0),
  PRIMARY KEY (release_id, actor_id),
  UNIQUE (release_id, position),
  UNIQUE (release_id, profile_position),
  FOREIGN KEY (release_id, world_id) REFERENCES cif_release(release_id, world_id),
  FOREIGN KEY (actor_key, world_id, actor_id) REFERENCES cif_actor(actor_key, world_id, actor_id)
) STRICT, WITHOUT ROWID;

CREATE VIEW cif_scenario_profiles AS
SELECT r.world_id, r.scenario_id, r.version, r.start_at, a.actor_id, a.stage_id, a.revision, a.digest
FROM cif_release r JOIN cif_release_actor b USING(release_id) JOIN cif_actor a USING(actor_key);

CREATE TABLE cif_source (
  actor_key INTEGER NOT NULL REFERENCES cif_actor,
  source_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('authored-baseline','prior-setting')),
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (actor_key, source_id),
  UNIQUE (actor_key, position)
) STRICT, WITHOUT ROWID;

-- Authoring IDs are scoped to one actor and collection. References are never L1 experiences.
CREATE TABLE cif_item (
  actor_key INTEGER NOT NULL REFERENCES cif_actor,
  collection TEXT NOT NULL CHECK (collection IN ('entry','reference')),
  item_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  kind TEXT NOT NULL,
  content TEXT NOT NULL CHECK (length(trim(content)) > 0),
  entry_version INTEGER CHECK (entry_version > 0),
  section TEXT,
  status TEXT,
  confidence REAL CHECK (confidence BETWEEN 0 AND 1),
  target_id TEXT,
  social_position INTEGER CHECK (social_position >= 0),
  facet TEXT CHECK (facet IN ('portrait','interpretation','relationship','perspective','expectation')),
  recognition TEXT CHECK (recognition IN ('known','topic-only')),
  basis TEXT CHECK (basis IN ('authored','inferred')),
  PRIMARY KEY (actor_key, collection, item_id),
  UNIQUE (actor_key, collection, position),
  UNIQUE (actor_key, social_position),
  CHECK ((collection = 'entry' AND entry_version IS NOT NULL AND basis IS NULL
          AND kind IN ('identity','epistemic','belief','social'))
      OR (collection = 'reference' AND entry_version IS NULL AND basis IS NOT NULL
          AND kind IN ('preferences','knowledge','competence','expressive-style','event-response'))),
  CHECK ((kind = 'identity') = (section IS NOT NULL)),
  CHECK ((kind = 'epistemic') = (status IS NOT NULL) AND (status IS NULL) = (confidence IS NULL)),
  CHECK ((kind = 'social') = (target_id IS NOT NULL)),
  CHECK ((social_position IS NULL OR kind = 'social') AND (social_position IS NULL) = (facet IS NULL)
         AND (facet IS NULL) = (recognition IS NULL))
) STRICT, WITHOUT ROWID;
CREATE INDEX cif_target ON cif_item(actor_key, target_id, facet) WHERE kind = 'social';

CREATE TABLE cif_item_source (
  actor_key INTEGER NOT NULL,
  collection TEXT NOT NULL,
  item_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role = 'support' OR (role = 'oppose' AND collection = 'entry')),
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (actor_key, collection, item_id, role, position),
  UNIQUE (actor_key, collection, item_id, role, source_id),
  FOREIGN KEY (actor_key, collection, item_id) REFERENCES cif_item,
  FOREIGN KEY (actor_key, source_id) REFERENCES cif_source
) STRICT, WITHOUT ROWID;

CREATE TABLE cif_cue (
  actor_key INTEGER NOT NULL,
  collection TEXT NOT NULL,
  item_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  cue TEXT NOT NULL,
  PRIMARY KEY (actor_key, collection, item_id, position),
  FOREIGN KEY (actor_key, collection, item_id) REFERENCES cif_item
) STRICT, WITHOUT ROWID;
CREATE INDEX cif_cue_lookup ON cif_cue(actor_key, cue);

CREATE VIEW cif_social AS
SELECT r.world_id, r.scenario_id, r.version, a.actor_id AS observer, i.target_id, i.item_id,
       i.facet, i.recognition, i.content
FROM cif_release AS r JOIN cif_release_actor AS a USING (release_id)
JOIN cif_item AS i USING (actor_key) WHERE i.kind = 'social';
