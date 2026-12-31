-- secure_delete on the database does not reach the full-text index: it keeps deleted words in its segments
-- unless its own option is set. 'optimize' rewrites the index once, dropping what is already there.
INSERT INTO search_fts(search_fts, rank) VALUES('secure-delete', 1);
INSERT INTO search_fts(search_fts) VALUES('optimize');
