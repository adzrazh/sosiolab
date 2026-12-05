-- Short-lived download capabilities. Only hashes, never bearer URLs, are persisted.
CREATE TABLE instagram_media_fetches (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL, brand_id uuid NOT NULL,
 delivery_id uuid NOT NULL, image_id uuid NOT NULL,
 token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
 claim_token uuid NOT NULL, worker_id uuid NOT NULL,
 snapshot_hash text NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 revoked_at timestamptz, fetch_count integer NOT NULL DEFAULT 0 CHECK(fetch_count BETWEEN 0 AND 16),
 FOREIGN KEY(workspace_id,brand_id,delivery_id) REFERENCES deliveries(workspace_id,brand_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(workspace_id,brand_id,image_id) REFERENCES instagram_images(workspace_id,brand_id,id) ON DELETE RESTRICT,
 CHECK(expires_at>created_at AND expires_at<=created_at+interval '5 minutes')
);
CREATE INDEX instagram_fetch_delivery ON instagram_media_fetches(workspace_id,delivery_id);
CREATE FUNCTION enforce_instagram_fetch_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-ARRAY['revoked_at','fetch_count']) IS DISTINCT FROM
   (to_jsonb(OLD)-ARRAY['revoked_at','fetch_count']) OR NEW.fetch_count<OLD.fetch_count
   OR OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
 THEN RAISE EXCEPTION 'media fetch binding is immutable'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER instagram_fetch_binding BEFORE UPDATE OR DELETE ON instagram_media_fetches
 FOR EACH ROW EXECUTE FUNCTION enforce_instagram_fetch_binding();
