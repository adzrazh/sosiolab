CREATE TABLE assets (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  brand_id uuid NOT NULL,
  storage_key text NOT NULL UNIQUE CHECK (storage_key ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.webp$'),
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 180),
  mime text NOT NULL CHECK (mime = 'image/webp'),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 5242880),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 8192),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 8192),
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  rights_note text NOT NULL CHECK (length(rights_note) BETWEEN 1 AND 2000),
  state text NOT NULL DEFAULT 'ready' CHECK (state = 'ready'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, brand_id, id),
  FOREIGN KEY (workspace_id, brand_id) REFERENCES brands(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by, workspace_id) REFERENCES memberships(user_id, workspace_id) ON DELETE RESTRICT,
  CHECK (width::bigint * height::bigint <= 16000000)
);
CREATE INDEX assets_brand_time_idx ON assets(workspace_id,brand_id,created_at DESC);

CREATE FUNCTION reject_asset_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'assets are immutable; create a new asset';
END;
$$;
CREATE TRIGGER assets_immutable BEFORE UPDATE OR DELETE ON assets
FOR EACH ROW EXECUTE FUNCTION reject_asset_mutation();
