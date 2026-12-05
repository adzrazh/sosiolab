-- Additive media/placement support. No permits, controls, credentials or deliveries are changed.
ALTER TABLE assets DROP CONSTRAINT assets_storage_key_check;
ALTER TABLE assets DROP CONSTRAINT assets_mime_check;
ALTER TABLE assets DROP CONSTRAINT assets_bytes_check;
ALTER TABLE assets ADD COLUMN video jsonb;
ALTER TABLE assets ADD CONSTRAINT assets_storage_key_check CHECK(storage_key=workspace_id::text||'/'||brand_id::text||'/'||id::text||CASE WHEN mime='video/mp4' THEN '.mp4' ELSE '.webp' END);
ALTER TABLE assets ADD CONSTRAINT assets_mime_check CHECK(mime IN('image/webp','video/mp4'));
ALTER TABLE assets ADD CONSTRAINT assets_bytes_check CHECK(bytes BETWEEN 1 AND CASE WHEN mime='video/mp4' THEN 52428800 ELSE 5242880 END);
ALTER TABLE assets ADD CONSTRAINT assets_video_shape CHECK((mime='image/webp' AND video IS NULL) OR (mime='video/mp4' AND video IS NOT NULL AND jsonb_typeof(video)='object' AND video ?& ARRAY['codec','duration','fps','audio'] AND jsonb_typeof(video->'duration')='number' AND jsonb_typeof(video->'fps')='number' AND video->>'codec'='h264' AND (video->>'duration')::numeric BETWEEN 3 AND 900 AND (video->>'fps')::numeric BETWEEN 23 AND 60 AND width<=1920 AND (video->>'audio' IS NULL OR video->>'audio'='aac')));

ALTER TABLE instagram_media_fetches ALTER COLUMN image_id DROP NOT NULL;
ALTER TABLE instagram_media_fetches ADD COLUMN asset_id uuid;
ALTER TABLE instagram_media_fetches ADD FOREIGN KEY(workspace_id,brand_id,asset_id) REFERENCES assets(workspace_id,brand_id,id);
ALTER TABLE instagram_media_fetches ADD CONSTRAINT instagram_fetch_media_shape CHECK((image_id IS NOT NULL)::int+(asset_id IS NOT NULL)::int=1);

CREATE TABLE instagram_carousel_items (
 delivery_id uuid NOT NULL,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,
 position integer NOT NULL CHECK(position BETWEEN 0 AND 9),claim_token uuid NOT NULL,
 container_id text CHECK(container_id ~ '^[1-9][0-9]{0,31}$'),created_at timestamptz NOT NULL,
 PRIMARY KEY(delivery_id,position),
 FOREIGN KEY(workspace_id,brand_id,delivery_id) REFERENCES deliveries(workspace_id,brand_id,id)
);
CREATE UNIQUE INDEX instagram_carousel_container_once ON instagram_carousel_items(workspace_id,container_id) WHERE container_id IS NOT NULL;
CREATE FUNCTION enforce_instagram_carousel_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-'container_id') IS DISTINCT FROM (to_jsonb(OLD)-'container_id') OR OLD.container_id IS NOT NULL AND NEW.container_id IS DISTINCT FROM OLD.container_id
 THEN RAISE EXCEPTION 'Instagram carousel checkpoint is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER instagram_carousel_history BEFORE UPDATE OR DELETE ON instagram_carousel_items FOR EACH ROW EXECUTE FUNCTION enforce_instagram_carousel_checkpoint();

ALTER TABLE instagram_operating_permits ADD COLUMN format_version integer NOT NULL DEFAULT 1 CHECK(format_version IN(1,2));

-- Pilot evidence remains single-image only. New formats require the existing explicit routine permit.
CREATE OR REPLACE FUNCTION instagram_routine_activation_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT instagram_operations_ready(w,checked_time)
 AND EXISTS(SELECT 1 FROM threads_operations_status o WHERE o.workspace_id=w AND o.backup_at=o.offsite_backup_at AND o.backup_sha256=o.offsite_sha256)
 AND EXISTS(SELECT 1 FROM instagram_operating_permits e WHERE e.workspace_id=w
 AND (b IS NULL OR e.brand_id=b) AND (a IS NULL OR e.account_id=a)
 AND e.id=instagram_routine_permit(w,e.brand_id,e.account_id,checked_time)
 AND (p IS NULL OR EXISTS(SELECT 1 FROM approvals r WHERE r.workspace_id=w AND r.brand_id=e.brand_id AND r.account_id=e.account_id AND r.id=p
 AND r.invalidated_at IS NULL AND r.provider='instagram' AND r.binding_version=e.binding_version
 AND r.snapshot->>'is_mock'='false' AND (
 (r.snapshot#>>'{variant,format}'='image' AND r.snapshot#>>'{instagram_image,id}' IS NOT NULL) OR
 ((e.format_version=2 OR (r.snapshot#>>'{instagram_publication,type}'='post' AND jsonb_array_length(r.snapshot#>'{instagram_publication,items}')=1)) AND r.snapshot#>>'{instagram_publication,version}'='1' AND r.snapshot#>>'{instagram_publication,type}' IN('post','reel','story') AND jsonb_typeof(r.snapshot#>'{instagram_publication,items}')='array')))))
$$;
