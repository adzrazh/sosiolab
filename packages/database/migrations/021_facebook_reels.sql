ALTER TABLE worker_heartbeats DROP CONSTRAINT worker_heartbeats_provider_check;
ALTER TABLE worker_heartbeats ADD CONSTRAINT worker_heartbeats_provider_check
 CHECK(provider IN ('threads','instagram','facebook'));
ALTER TABLE social_accounts DROP CONSTRAINT facebook_account_paused;
ALTER TABLE deliveries DROP CONSTRAINT delivery_mode_shape;
ALTER TABLE deliveries ADD CONSTRAINT delivery_mode_shape CHECK (
 (is_mock AND provider_account_id LIKE 'mock:%' AND (preparation_container_id IS NULL OR preparation_container_id ~ '^mock-container:[0-9a-f-]{36}$') AND (remote_id IS NULL OR remote_id ~ '^mock:[0-9a-f-]{36}$')) OR
 (NOT is_mock AND provider IN ('threads','instagram','facebook') AND scenario='success' AND provider_account_id ~ '^[1-9][0-9]{0,39}$' AND snapshot->>'is_mock'='false'
  AND (preparation_container_id IS NULL OR preparation_container_id ~ '^[1-9][0-9]{0,39}$') AND (remote_id IS NULL OR remote_id ~ '^[1-9][0-9]{0,39}$'))
);

CREATE FUNCTION facebook_scheduled_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT EXISTS(
  SELECT 1 FROM deliveries d
  JOIN approvals r ON (r.workspace_id,r.brand_id,r.id)=(d.workspace_id,d.brand_id,d.approval_id)
  JOIN content_items item ON (item.workspace_id,item.brand_id,item.id)=(d.workspace_id,d.brand_id,d.content_id)
  JOIN brands brand ON (brand.workspace_id,brand.id)=(d.workspace_id,d.brand_id) AND brand.archived_at IS NULL
  JOIN social_accounts s ON (s.workspace_id,s.brand_id,s.id)=(d.workspace_id,d.brand_id,d.account_id)
  JOIN facebook_connections c ON (c.workspace_id,c.brand_id,c.account_id,c.provider_account_id)=(d.workspace_id,d.brand_id,d.account_id,d.provider_account_id)
  JOIN users author ON author.id=d.scheduled_by AND author.disabled_at IS NULL
  JOIN memberships member ON member.user_id=author.id AND member.workspace_id=w AND member.role='owner'
  JOIN owner_mfa mfa ON mfa.workspace_id=w AND mfa.user_id=author.id
  WHERE d.workspace_id=w AND (b IS NULL OR d.brand_id=b) AND (a IS NULL OR d.account_id=a) AND (p IS NULL OR d.approval_id=p)
   AND NOT d.is_mock AND d.provider='facebook' AND d.scheduled_by_type='owner' AND r.approved_by=d.scheduled_by
   AND d.cancel_requested_at IS NULL AND d.status IN ('scheduled','preparing','retry_wait','publishing')
   AND d.created_at<=checked_time AND d.scheduled_at>=checked_time-interval '15 minutes'
   AND d.snapshot #>> '{facebook_publication,type}'='reel'
   AND r.invalidated_at IS NULL AND item.archived_at IS NULL AND item.version=(r.snapshot->>'revision_no')::int
   AND (r.account_id,r.revision_id,r.scheduled_at,r.approval_version,r.binding_version,r.snapshot_hash,r.provider)=(d.account_id,d.revision_id,d.scheduled_at,d.approval_version,d.binding_version,d.snapshot_hash,d.provider)
   AND r.snapshot=d.snapshot AND NOT s.is_mock AND s.provider=d.provider
   AND s.provider_account_id=d.provider_account_id AND s.binding_version=d.binding_version
   AND c.state='connected' AND c.token_ciphertext IS NOT NULL AND c.access_valid_until>checked_time
   AND c.granted_scopes @> ARRAY['pages_show_list','pages_read_engagement','pages_manage_posts']::text[]
   AND c.tasks @> ARRAY['CREATE_CONTENT']::text[]
 );
$$;

CREATE OR REPLACE FUNCTION live_activation_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT threads_activation_ready(w,b,a,p,checked_time) OR instagram_activation_ready(w,b,a,p,checked_time)
 OR owner_scheduled_ready(w,b,a,p,checked_time) OR facebook_scheduled_ready(w,b,a,p,checked_time)
$$;

CREATE FUNCTION enforce_facebook_reel_send() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT NEW.is_mock AND EXISTS(SELECT 1 FROM deliveries d WHERE d.id=NEW.delivery_id AND d.provider='facebook') AND NOT EXISTS(
  SELECT 1 FROM deliveries d
  WHERE d.id=NEW.delivery_id AND d.workspace_id=NEW.workspace_id AND d.brand_id=NEW.brand_id
   AND d.preparation_container_id IS NOT NULL AND d.scheduled_at<=NEW.send_started_at
   AND facebook_scheduled_ready(d.workspace_id,d.brand_id,d.account_id,d.approval_id,NEW.send_started_at)
 ) THEN RAISE EXCEPTION 'Facebook Reel send authorization required'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER facebook_reel_send BEFORE INSERT ON publish_attempts FOR EACH ROW EXECUTE FUNCTION enforce_facebook_reel_send();
