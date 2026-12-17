CREATE TABLE knowledge_source(
  source TEXT PRIMARY KEY REFERENCES source_document(id), route TEXT NOT NULL
) STRICT;
CREATE TABLE legacy_line(
  source TEXT REFERENCES knowledge_source(source), line INTEGER NOT NULL, locator TEXT NOT NULL,
  PRIMARY KEY(source,line), UNIQUE(source,locator),
  FOREIGN KEY(source,locator) REFERENCES segment(source,locator)
) STRICT;
CREATE TABLE fact(
  source TEXT REFERENCES knowledge_source(source), id TEXT NOT NULL,
  subject TEXT NOT NULL REFERENCES entity(id), predicate TEXT NOT NULL, object TEXT REFERENCES entity(id),
  kind TEXT NOT NULL, scope TEXT NOT NULL, attributed_to TEXT REFERENCES entity(id), summary TEXT NOT NULL,
  review TEXT NOT NULL CHECK(review IN ('raw','auto','verified')),
  PRIMARY KEY(source,id),
  CHECK((kind='setting' AND scope='public' AND attributed_to IS NULL)
     OR (kind IN ('claim','observation','perspective') AND scope IN ('private','scene') AND attributed_to IS NOT NULL))
) STRICT;
CREATE TABLE fact_evidence(
  source TEXT NOT NULL, fact_id TEXT NOT NULL, locator TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('support','report','contradiction')),
  PRIMARY KEY(source,fact_id,locator),
  FOREIGN KEY(source,fact_id) REFERENCES fact(source,id),
  FOREIGN KEY(source,locator) REFERENCES segment(source,locator)
) STRICT;
-- Only IDs of deferred records and missing references, never an unreleased summary.
CREATE TABLE pending_fact(
  source TEXT REFERENCES knowledge_source(source), fact_id TEXT NOT NULL, line INTEGER NOT NULL,
  PRIMARY KEY(source,fact_id,line)
) STRICT;
CREATE TABLE canon_event(
  source TEXT REFERENCES knowledge_source(source), id TEXT NOT NULL, title TEXT NOT NULL,
  location TEXT REFERENCES entity(id), relation TEXT NOT NULL, anchor TEXT, days INTEGER,
  PRIMARY KEY(source,id), FOREIGN KEY(source,anchor) REFERENCES canon_event(source,id),
  CHECK((relation='origin' AND anchor IS NULL AND days IS NULL)
     OR (relation='later' AND anchor IS NOT NULL AND days IS NULL)
     OR (relation='same_scene_day' AND anchor IS NOT NULL AND days IS 0)
     OR (relation='next_day' AND anchor IS NOT NULL AND days IS 1))
) STRICT;
CREATE TABLE event_participant(
  source TEXT NOT NULL, event_id TEXT NOT NULL, actor TEXT REFERENCES entity(id),
  PRIMARY KEY(source,event_id,actor), FOREIGN KEY(source,event_id) REFERENCES canon_event(source,id)
) STRICT;
CREATE TABLE event_evidence(
  source TEXT NOT NULL, event_id TEXT NOT NULL, locator TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('body','time','recap')),
  PRIMARY KEY(source,event_id,locator,role),
  FOREIGN KEY(source,event_id) REFERENCES canon_event(source,id),
  FOREIGN KEY(source,locator) REFERENCES segment(source,locator)
) STRICT;
CREATE TABLE corpus_sample(
  source TEXT NOT NULL, id TEXT NOT NULL, event_id TEXT NOT NULL, locator TEXT NOT NULL,
  actor TEXT NOT NULL, target TEXT, mode TEXT NOT NULL CHECK(mode IN ('speech','mind','action')),
  style TEXT NOT NULL, intent TEXT, review TEXT NOT NULL CHECK(review IN ('raw','auto','verified')),
  PRIMARY KEY(source,id), UNIQUE(source,event_id,locator,actor),
  FOREIGN KEY(source,locator) REFERENCES segment(source,locator),
  FOREIGN KEY(source,event_id,actor) REFERENCES event_participant(source,event_id,actor),
  FOREIGN KEY(source,event_id,target) REFERENCES event_participant(source,event_id,actor)
) STRICT;
