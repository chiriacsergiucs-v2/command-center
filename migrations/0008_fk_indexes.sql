-- Foreign keys without an index: every delete of the parent scanned the whole child table.
CREATE INDEX item_sources_by_rule_run ON item_sources (rule_run_id) WHERE rule_run_id IS NOT NULL;
CREATE INDEX claims_by_rule_run ON claims (rule_run_id) WHERE rule_run_id IS NOT NULL;
CREATE INDEX knowledge_records_by_rule_run ON knowledge_records (rule_run_id) WHERE rule_run_id IS NOT NULL;
CREATE INDEX jobs_by_parent ON jobs (parent_job_id) WHERE parent_job_id IS NOT NULL;
CREATE INDEX items_by_merged_into ON items (merged_into_id) WHERE merged_into_id IS NOT NULL;
CREATE INDEX decisions_by_claim ON decisions (decided_claim_id) WHERE decided_claim_id IS NOT NULL;
CREATE INDEX contradictions_by_claim_b ON contradictions (claim_b_id);
