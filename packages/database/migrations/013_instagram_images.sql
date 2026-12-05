-- Private, immutable JPEG derivatives only. No publisher, grant or account is enabled.
CREATE TABLE instagram_images (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL, brand_id uuid NOT NULL, source_asset_id uuid NOT NULL,
 source_checksum text NOT NULL CHECK(source_checksum ~ '^[a-f0-9]{64}$'),
 storage_key text NOT NULL UNIQUE, checksum text NOT NULL CHECK(checksum ~ '^[a-f0-9]{64}$'),
 bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 5242880),
 descriptor jsonb NOT NULL CHECK(jsonb_typeof(descriptor)='object'),
 transform_hash text NOT NULL CHECK(transform_hash ~ '^[a-f0-9]{64}$'),
 is_ai_generated boolean NOT NULL,
 created_by_type text NOT NULL CHECK(created_by_type IN('owner','ai')), created_by_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,brand_id,id),
 FOREIGN KEY(workspace_id,brand_id,source_asset_id) REFERENCES assets(workspace_id,brand_id,id) ON DELETE RESTRICT,
 CHECK(descriptor->>'mime'='image/jpeg' AND descriptor->>'checksum'=checksum AND descriptor->>'source_checksum'=source_checksum
   AND (descriptor->>'bytes')::integer=bytes),
 CHECK(storage_key=workspace_id::text||'/'||brand_id::text||'/instagram/'||id::text||'.jpg')
);
CREATE INDEX instagram_image_source ON instagram_images(workspace_id,brand_id,source_asset_id);
CREATE TRIGGER instagram_image_immutable BEFORE UPDATE OR DELETE ON instagram_images FOR EACH ROW EXECUTE FUNCTION reject_editorial_snapshot_mutation();
