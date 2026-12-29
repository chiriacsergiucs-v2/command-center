-- Publishing API: required-field definitions, the fields published with a session, and the per-token item permission.
ALTER TABLE api_tokens ADD COLUMN can_write_items INTEGER NOT NULL DEFAULT 0 CHECK (can_write_items IN (0,1));

CREATE TABLE publish_fields (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('text','list','url','number','boolean')),
  required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0,1)),
  description TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL
);
INSERT INTO publish_fields (key, label, type, required, description, position) VALUES
  ('summary', 'Summary', 'text', 1, 'What the session was about and what was done.', 0),
  ('decisions', 'Decisions', 'list', 1, 'Decisions made, one per entry. Empty list if none.', 1),
  ('open_tasks', 'Open tasks', 'list', 1, 'Work still to do, one per entry. Empty list if none.', 2),
  ('links', 'Links', 'list', 0, 'Related URLs: pull requests, issues, pages.', 3);

-- One row per session, replaced on each publish. The cascade removes it with the session.
CREATE TABLE session_published (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  fields_version TEXT NOT NULL,
  fields_json TEXT NOT NULL,       -- [{key,label,type,value}] as published
  published_at TEXT NOT NULL
);
