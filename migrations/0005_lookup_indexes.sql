-- Foreign keys without an index make every delete scan the whole child table.
CREATE INDEX messages_by_revision ON messages (revision_id);
CREATE INDEX item_sources_by_item ON item_sources (item_id);
CREATE INDEX item_sources_by_session ON item_sources (session_id);
CREATE INDEX item_sources_by_message ON item_sources (message_id);
CREATE INDEX claim_sources_by_claim ON claim_sources (claim_id);
CREATE INDEX claim_sources_by_session ON claim_sources (session_id);
CREATE INDEX claim_sources_by_message ON claim_sources (message_id);
CREATE INDEX knowledge_records_by_session ON knowledge_records (session_id);
CREATE INDEX knowledge_records_by_message ON knowledge_records (message_id);
CREATE INDEX decisions_by_session ON decisions (session_id);
CREATE INDEX decisions_by_message ON decisions (message_id);
CREATE INDEX rule_runs_by_session ON rule_runs (session_id);
