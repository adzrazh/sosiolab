CREATE TABLE asset_uploads (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  brand_id uuid NOT NULL,
  created_by_type text NOT NULL CHECK (created_by_type IN ('owner','ai')),
  created_by uuid,
  created_by_principal_id uuid,
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 180),
  mime_type text NOT NULL CHECK (mime_type IN ('image/png','image/jpeg','image/webp')),
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 5242880),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  rights_note text NOT NULL CHECK (length(rights_note) BETWEEN 1 AND 2000),
  storage_key text NOT NULL UNIQUE CHECK (storage_key ~ '^[a-f0-9-]{36}/[a-f0-9-]{36}/[a-f0-9-]{36}\.bin$'),
  state text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared','received','finalized','expired')),
  expires_at timestamptz NOT NULL,
  asset_id uuid,
  received_at timestamptz,
  finalized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,brand_id,id),
  FOREIGN KEY (workspace_id,brand_id) REFERENCES brands(workspace_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by,workspace_id) REFERENCES memberships(user_id,workspace_id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id,created_by_principal_id) REFERENCES ai_principals(workspace_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id,brand_id,asset_id) REFERENCES assets(workspace_id,brand_id,id) ON DELETE RESTRICT,
  CHECK ((created_by_type='owner' AND created_by IS NOT NULL AND created_by_principal_id IS NULL) OR (created_by_type='ai' AND created_by IS NULL AND created_by_principal_id IS NOT NULL)),
  CHECK ((state='finalized' AND asset_id IS NOT NULL AND finalized_at IS NOT NULL AND received_at IS NOT NULL) OR (state<>'finalized' AND asset_id IS NULL AND finalized_at IS NULL)),
  CHECK (state<>'prepared' OR received_at IS NULL),
  CHECK (state<>'received' OR received_at IS NOT NULL)
);
CREATE INDEX asset_uploads_actor ON asset_uploads(workspace_id,created_by_type,created_by_principal_id,created_by);

CREATE FUNCTION enforce_upload_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'upload binding is immutable'; END IF;
  IF (to_jsonb(NEW)-ARRAY['state','asset_id','received_at','finalized_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','asset_id','received_at','finalized_at']) THEN
    RAISE EXCEPTION 'upload binding is immutable';
  END IF;
  IF OLD.state IN ('finalized','expired') AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'upload result is immutable'; END IF;
  IF OLD.state='prepared' AND NEW.state NOT IN ('prepared','received','expired') THEN RAISE EXCEPTION 'upload must receive bytes before finalization'; END IF;
  IF OLD.state='received' AND NEW.state='prepared' THEN RAISE EXCEPTION 'upload cannot return to prepared'; END IF;
  IF OLD.received_at IS NOT NULL AND NEW.received_at IS DISTINCT FROM OLD.received_at THEN RAISE EXCEPTION 'upload receipt is immutable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asset_uploads_binding BEFORE UPDATE OR DELETE ON asset_uploads FOR EACH ROW EXECUTE FUNCTION enforce_upload_binding();
