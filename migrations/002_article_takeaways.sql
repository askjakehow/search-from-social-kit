-- Engine-only article data shared by JSON renderers.
ALTER TABLE articles ADD COLUMN takeaways_json TEXT NOT NULL DEFAULT '[]';
