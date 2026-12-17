-- Companion for editors only. The engine loads the native .cif.sqlite separately.
CREATE TABLE edition(
  world TEXT PRIMARY KEY, canon_digest TEXT NOT NULL, route TEXT NOT NULL,
  original TEXT NOT NULL, translation TEXT NOT NULL,
  native_language TEXT NOT NULL, reference_language TEXT NOT NULL
) STRICT;
CREATE TABLE alignment(
  id TEXT PRIMARY KEY, review TEXT NOT NULL CHECK(review IN ('raw','verified'))
) STRICT;
CREATE TABLE alignment_part(
  group_id TEXT REFERENCES alignment, source TEXT NOT NULL, position INTEGER NOT NULL,
  locator TEXT NOT NULL, ordinal INTEGER NOT NULL,
  PRIMARY KEY(group_id,source,position), UNIQUE(source,locator)
) STRICT;
CREATE TABLE glossary(
  id TEXT PRIMARY KEY, entity TEXT, original TEXT NOT NULL, reading TEXT,
  preferred TEXT NOT NULL, attested TEXT NOT NULL, group_id TEXT NOT NULL REFERENCES alignment
) STRICT;
CREATE TABLE snapshot(
  scenario TEXT PRIMARY KEY, actor TEXT NOT NULL, stage TEXT NOT NULL, revision INTEGER NOT NULL,
  version INTEGER NOT NULL, pin TEXT NOT NULL, through_locator TEXT NOT NULL
) STRICT;
CREATE TABLE evidence(
  scenario TEXT REFERENCES snapshot, source_id TEXT NOT NULL, kind TEXT NOT NULL,
  ref TEXT NOT NULL, locator TEXT NOT NULL, group_id TEXT NOT NULL REFERENCES alignment,
  PRIMARY KEY(scenario,source_id,locator)
) STRICT;
CREATE TABLE item_translation(
  scenario TEXT REFERENCES snapshot, collection TEXT NOT NULL, item_id TEXT NOT NULL,
  language TEXT NOT NULL, native_digest TEXT NOT NULL, translated_digest TEXT,
  translation TEXT, revision INTEGER, review TEXT NOT NULL CHECK(review IN ('missing','stale','draft','verified')),
  PRIMARY KEY(scenario,collection,item_id,language)
) STRICT;
