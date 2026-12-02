CREATE TABLE IF NOT EXISTS accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text NOT NULL UNIQUE,
 password_hash text NOT NULL,
 role text NOT NULL CHECK (role IN ('viewer','editor','operations','support','admin'))
);
CREATE TABLE IF NOT EXISTS devices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL REFERENCES accounts,
 created_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz,
 UNIQUE (account_id,id)
);
CREATE TABLE IF NOT EXISTS auth_sessions (
 token_hash text PRIMARY KEY,
 account_id uuid NOT NULL,
 device_id uuid NOT NULL,
 expires_at timestamptz NOT NULL,
 FOREIGN KEY (account_id, device_id) REFERENCES devices(account_id,id)
);
CREATE TABLE IF NOT EXISTS subscriptions (
 account_id uuid PRIMARY KEY REFERENCES accounts,
 expires_at timestamptz NOT NULL,
 state text NOT NULL CHECK (state IN ('active','canceled','expired'))
);
CREATE TABLE IF NOT EXISTS entitlements (
 account_id uuid PRIMARY KEY REFERENCES subscriptions(account_id),
 enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS content (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 slug text NOT NULL UNIQUE,
 title text NOT NULL,
 description text NOT NULL,
 category text NOT NULL,
 theme text NOT NULL DEFAULT 'ocean',
 published boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS catalog_idx ON content(published,category,created_at DESC);
CREATE TABLE IF NOT EXISTS assets (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 content_id uuid NOT NULL REFERENCES content,
 source_key text NOT NULL UNIQUE,
 checksum text NOT NULL,
 UNIQUE(content_id,checksum)
);
CREATE TABLE IF NOT EXISTS jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 asset_id uuid NOT NULL UNIQUE REFERENCES assets,
 state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','retry','failed','ready')),
 attempts integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL DEFAULT now(),
 lease_until timestamptz,
 claim uuid,
 error text
);
CREATE INDEX IF NOT EXISTS job_claim_idx ON jobs(state,available_at);
CREATE TABLE IF NOT EXISTS renditions (
 asset_id uuid PRIMARY KEY REFERENCES assets,
 media_key text NOT NULL UNIQUE,
 thumbnail_key text NOT NULL,
 duration real NOT NULL CHECK (duration > 0),
 metadata jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS playback_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL,
 device_id uuid NOT NULL,
 content_id uuid NOT NULL REFERENCES content,
 asset_id uuid NOT NULL REFERENCES renditions(asset_id),
 expires_at timestamptz NOT NULL,
 FOREIGN KEY (account_id,device_id) REFERENCES devices(account_id,id)
);
CREATE INDEX IF NOT EXISTS playback_account_idx ON playback_sessions(account_id,expires_at);
CREATE TABLE IF NOT EXISTS progress (
 account_id uuid REFERENCES accounts,
 content_id uuid REFERENCES content,
 seconds real NOT NULL CHECK (seconds >= 0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (account_id,content_id)
);
CREATE TABLE IF NOT EXISTS playlists (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL REFERENCES accounts,
 name text NOT NULL,
 UNIQUE (account_id,name)
);
CREATE TABLE IF NOT EXISTS playlist_items (
 playlist_id uuid REFERENCES playlists ON DELETE CASCADE,
 content_id uuid REFERENCES content,
 PRIMARY KEY (playlist_id,content_id)
);
CREATE TABLE IF NOT EXISTS audit_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor_id uuid REFERENCES accounts,
 action text NOT NULL,
 target_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
