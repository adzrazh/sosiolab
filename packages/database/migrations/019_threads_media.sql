-- No existing text permit gains media permission. No account/control/schedule is changed.
ALTER TABLE threads_operating_permits ADD COLUMN media_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE threads_media_fetches (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,delivery_id uuid NOT NULL,asset_id uuid NOT NULL,
 token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),job_id uuid NOT NULL REFERENCES jobs(id),
 claim_token uuid NOT NULL,worker_id uuid NOT NULL,snapshot_hash text NOT NULL,
 created_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,revoked_at timestamptz,fetch_count integer NOT NULL DEFAULT 0 CHECK(fetch_count BETWEEN 0 AND 64),
 CHECK(expires_at>created_at AND expires_at<=created_at+interval '10 minutes'),
 FOREIGN KEY(workspace_id,brand_id,delivery_id) REFERENCES deliveries(workspace_id,brand_id,id),
 FOREIGN KEY(workspace_id,brand_id,asset_id) REFERENCES assets(workspace_id,brand_id,id)
);
CREATE TABLE threads_media_preparations (
 delivery_id uuid NOT NULL REFERENCES deliveries(id),position integer NOT NULL CHECK(position BETWEEN -1 AND 9),
 workspace_id uuid NOT NULL,brand_id uuid NOT NULL,claim_token uuid NOT NULL,created_at timestamptz NOT NULL,
 container_id text CHECK(container_id ~ '^[1-9][0-9]{0,39}$'),
 PRIMARY KEY(delivery_id,position),
 FOREIGN KEY(workspace_id,brand_id,delivery_id) REFERENCES deliveries(workspace_id,brand_id,id)
);
CREATE FUNCTION enforce_threads_media_preparation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-'container_id') IS DISTINCT FROM (to_jsonb(OLD)-'container_id')
 OR OLD.container_id IS NOT NULL AND NEW.container_id IS DISTINCT FROM OLD.container_id
 OR NEW.container_id IS NULL THEN RAISE EXCEPTION 'media preparation is immutable';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER threads_media_preparation_history BEFORE UPDATE OR DELETE ON threads_media_preparations FOR EACH ROW EXECUTE FUNCTION enforce_threads_media_preparation();
