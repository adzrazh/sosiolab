ALTER TABLE asset_uploads DROP CONSTRAINT asset_uploads_mime_type_check;
ALTER TABLE asset_uploads DROP CONSTRAINT asset_uploads_byte_length_check;
ALTER TABLE asset_uploads ADD CHECK (
 (mime_type IN ('image/png','image/jpeg','image/webp') AND byte_length BETWEEN 1 AND 5242880)
 OR (mime_type='video/mp4' AND created_by_type='owner' AND byte_length BETWEEN 1 AND 52428800)
);
ALTER TABLE asset_uploads ADD COLUMN received_bytes integer NOT NULL DEFAULT 0
 CHECK(received_bytes BETWEEN 0 AND byte_length);
ALTER TABLE asset_uploads ADD CHECK (
 mime_type='video/mp4' AND
  (state='expired' OR state='prepared' AND received_bytes<byte_length OR state IN ('received','finalized') AND received_bytes=byte_length)
 OR mime_type<>'video/mp4' AND received_bytes=0
);

CREATE OR REPLACE FUNCTION enforce_upload_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'upload binding is immutable'; END IF;
  IF (to_jsonb(NEW)-ARRAY['state','asset_id','received_at','finalized_at','received_bytes']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','asset_id','received_at','finalized_at','received_bytes']) THEN
    RAISE EXCEPTION 'upload binding is immutable';
  END IF;
  IF OLD.state IN ('finalized','expired') AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'upload result is immutable'; END IF;
  IF OLD.state='prepared' AND NEW.state NOT IN ('prepared','received','expired') THEN RAISE EXCEPTION 'upload must receive bytes before finalization'; END IF;
  IF OLD.state='received' AND NEW.state='prepared' THEN RAISE EXCEPTION 'upload cannot return to prepared'; END IF;
  IF OLD.received_at IS NOT NULL AND NEW.received_at IS DISTINCT FROM OLD.received_at THEN RAISE EXCEPTION 'upload receipt is immutable'; END IF;
  IF NEW.received_bytes<OLD.received_bytes THEN RAISE EXCEPTION 'upload progress cannot move backwards'; END IF;
  RETURN NEW;
END $$;
