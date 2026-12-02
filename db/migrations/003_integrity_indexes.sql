-- Tighten formerly nullable relationship columns before relying on composite
-- keys during progress and playlist writes. Existing data must be clean.
ALTER TABLE progress ALTER COLUMN account_id SET NOT NULL;
ALTER TABLE progress ALTER COLUMN content_id SET NOT NULL;
ALTER TABLE playlist_items ALTER COLUMN playlist_id SET NOT NULL;
ALTER TABLE playlist_items ALTER COLUMN content_id SET NOT NULL;

DO $$ BEGIN
  ALTER TABLE progress ADD CONSTRAINT progress_seconds_bound CHECK (seconds BETWEEN 0 AND 86400);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE playlists ADD CONSTRAINT playlist_name_nonempty CHECK (length(btrim(name)) BETWEEN 1 AND 80);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE renditions ADD CONSTRAINT rendition_metadata_object CHECK (jsonb_typeof(metadata) = 'object');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS progress_content_updated_idx ON progress(content_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS playlist_items_content_idx ON playlist_items(content_id,playlist_id);
CREATE INDEX IF NOT EXISTS playback_device_expiry_idx ON playback_sessions(account_id,device_id,expires_at);
CREATE INDEX IF NOT EXISTS audit_actor_created_idx ON audit_events(actor_id,created_at DESC);
CREATE INDEX IF NOT EXISTS jobs_lease_idx ON jobs(lease_until) WHERE state='running';
CREATE INDEX IF NOT EXISTS jobs_retry_ready_idx ON jobs(available_at,id) WHERE state IN ('queued','retry');
