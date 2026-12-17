-- Complete the query schema with information required for lossless resumption.
ALTER TABLE cif_evidence ADD COLUMN detail TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail));
ALTER TABLE cif_observation ADD COLUMN pos INTEGER NOT NULL DEFAULT 0;
CREATE INDEX cif_audience ON cif_observation(evidence_id,pos);
CREATE TABLE cif_day (
  actor_id TEXT NOT NULL, day INTEGER NOT NULL CHECK(day>0), summary TEXT NOT NULL,
  PRIMARY KEY(actor_id,day)
) STRICT, WITHOUT ROWID;
ALTER TABLE cif_memory ADD COLUMN pos INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cif_memory ADD COLUMN detail TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail));
ALTER TABLE cif_memory_source ADD COLUMN pos INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cif_cognition ADD COLUMN pos INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cif_revision ADD COLUMN detail TEXT CHECK(json_valid(detail));
ALTER TABLE cif_revision ADD COLUMN audit_detail TEXT CHECK(json_valid(audit_detail));
ALTER TABLE cif_impact ADD COLUMN pos INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cif_impact ADD COLUMN detail TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail));
ALTER TABLE cif_condition ADD COLUMN pos INTEGER NOT NULL DEFAULT 0;
