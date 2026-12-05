-- Additive IG single-image worker foundations. No account/control/evidence is enabled or seeded.
ALTER TABLE social_accounts DROP CONSTRAINT instagram_account_paused;
ALTER TABLE deliveries DROP CONSTRAINT delivery_mode_shape;
ALTER TABLE deliveries ADD CONSTRAINT delivery_mode_shape CHECK(
 (is_mock AND provider_account_id LIKE 'mock:%' AND (preparation_container_id IS NULL OR preparation_container_id ~ '^mock-container:[0-9a-f-]{36}$') AND (remote_id IS NULL OR remote_id ~ '^mock:[0-9a-f-]{36}$')) OR
 (NOT is_mock AND provider IN('threads','instagram') AND scenario='success' AND provider_account_id ~ '^[1-9][0-9]{0,39}$' AND snapshot->>'is_mock'='false'
 AND (preparation_container_id IS NULL OR preparation_container_id ~ '^[1-9][0-9]{0,39}$') AND (remote_id IS NULL OR remote_id ~ '^[1-9][0-9]{0,39}$')));
ALTER TABLE instagram_connections ADD COLUMN quota_checked_at timestamptz;
ALTER TABLE instagram_connections ADD COLUMN quota_usage integer CHECK(quota_usage>=0);
ALTER TABLE instagram_connections ADD COLUMN quota_total integer CHECK(quota_total>0);
ALTER TABLE instagram_connections ADD COLUMN quota_duration integer CHECK(quota_duration BETWEEN 1 AND 31536000);
ALTER TABLE worker_heartbeats ADD COLUMN provider text NOT NULL DEFAULT 'threads' CHECK(provider IN('threads','instagram'));

CREATE TABLE instagram_publish_checks (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,account_id uuid NOT NULL,
 binding_version integer NOT NULL CHECK(binding_version>0),provider_account_id text NOT NULL CHECK(provider_account_id ~ '^[1-9][0-9]{0,31}$'),
 subject_id text NOT NULL CHECK(subject_id ~ '^[1-9][0-9]{0,31}$'),path_user_id text NOT NULL CHECK(path_user_id ~ '^[1-9][0-9]{0,31}$'),
 app_id text NOT NULL CHECK(app_id ~ '^[1-9][0-9]{0,31}$'),proof_sha256 text NOT NULL CHECK(proof_sha256 ~ '^[a-f0-9]{64}$'),
 checked_by uuid NOT NULL,checked_at timestamptz NOT NULL,valid_until timestamptz NOT NULL,revoked_at timestamptz,
 CHECK(path_user_id IN(provider_account_id,subject_id)),
 CHECK(valid_until>checked_at AND valid_until<=checked_at+interval '24 hours'),
 FOREIGN KEY(workspace_id,brand_id,account_id) REFERENCES social_accounts(workspace_id,brand_id,id),
 FOREIGN KEY(checked_by,workspace_id) REFERENCES memberships(user_id,workspace_id)
);
CREATE INDEX instagram_check_account ON instagram_publish_checks(workspace_id,account_id,checked_at);
CREATE TRIGGER instagram_check_history BEFORE UPDATE OR DELETE ON instagram_publish_checks
 FOR EACH ROW EXECUTE FUNCTION enforce_activation_evidence_history();

CREATE TABLE instagram_preparations (
 delivery_id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,
 claim_token uuid NOT NULL,created_at timestamptz NOT NULL,
 container_id text CHECK(container_id ~ '^[1-9][0-9]{0,31}$'),
 FOREIGN KEY(workspace_id,brand_id,delivery_id) REFERENCES deliveries(workspace_id,brand_id,id)
);
CREATE UNIQUE INDEX instagram_container_once ON instagram_preparations(workspace_id,container_id) WHERE container_id IS NOT NULL;
CREATE TABLE instagram_publish_results (
 attempt_id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,delivery_id uuid NOT NULL UNIQUE,
 remote_id text NOT NULL CHECK(remote_id ~ '^[1-9][0-9]{0,31}$'),reported_at timestamptz NOT NULL,
 proof jsonb,verified_at timestamptz,
 CHECK((proof IS NULL AND verified_at IS NULL) OR (jsonb_typeof(proof)='object' AND verified_at IS NOT NULL)),
 FOREIGN KEY(workspace_id,brand_id,delivery_id,attempt_id) REFERENCES publish_attempts(workspace_id,brand_id,delivery_id,id)
);
CREATE UNIQUE INDEX instagram_remote_once ON instagram_publish_results(workspace_id,remote_id);
CREATE FUNCTION enforce_instagram_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE permitted text[];
BEGIN
 permitted:=CASE WHEN TG_TABLE_NAME='instagram_preparations' THEN ARRAY['container_id'] ELSE ARRAY['proof','verified_at'] END;
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-permitted) IS DISTINCT FROM (to_jsonb(OLD)-permitted)
 THEN RAISE EXCEPTION 'Instagram checkpoint is immutable'; END IF;
 IF TG_TABLE_NAME='instagram_preparations' THEN
  IF OLD.container_id IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN RAISE EXCEPTION 'Instagram checkpoint is immutable'; END IF;
 ELSE
  IF OLD.proof IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN RAISE EXCEPTION 'Instagram proof is immutable'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER instagram_preparation_history BEFORE UPDATE OR DELETE ON instagram_preparations FOR EACH ROW EXECUTE FUNCTION enforce_instagram_checkpoint();
CREATE TRIGGER instagram_result_history BEFORE UPDATE OR DELETE ON instagram_publish_results FOR EACH ROW EXECUTE FUNCTION enforce_instagram_checkpoint();

-- Keep the existing Threads gate intact and require separate IG proof/evidence plus shared operations.
ALTER FUNCTION live_activation_ready(uuid,uuid,uuid,uuid,timestamptz) RENAME TO threads_activation_ready;
CREATE FUNCTION instagram_operations_ready(w uuid,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT EXISTS(SELECT 1 FROM threads_operations_status o WHERE o.workspace_id=w
 AND o.maintenance_at BETWEEN checked_time-interval '15 minutes' AND checked_time
 AND o.backup_at BETWEEN checked_time-interval '26 hours' AND checked_time
 AND o.offsite_backup_at BETWEEN checked_time-interval '26 hours' AND checked_time
 AND o.offsite_at BETWEEN o.offsite_backup_at AND checked_time AND o.offsite_sha256 IS NOT NULL
 AND o.alert_tested_at BETWEEN checked_time-interval '30 days' AND checked_time AND o.alert_healthy
 AND o.disk_available_bytes>=1073741824
 AND EXISTS(SELECT 1 FROM worker_heartbeats h WHERE h.workspace_id=w AND NOT h.is_mock AND h.provider='instagram' AND h.state<>'stopped'
 AND h.last_heartbeat_at BETWEEN checked_time-interval '2 minutes' AND checked_time))
$$;
CREATE FUNCTION instagram_activation_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT instagram_operations_ready(w,checked_time) AND EXISTS(
 SELECT 1 FROM live_activation_evidence e
 JOIN approvals r ON r.workspace_id=e.workspace_id AND r.brand_id=e.brand_id AND r.id=e.approval_id AND r.account_id=e.account_id
 JOIN social_accounts s ON s.workspace_id=e.workspace_id AND s.brand_id=e.brand_id AND s.id=e.account_id
 JOIN instagram_connections c ON c.workspace_id=s.workspace_id AND c.brand_id=s.brand_id AND c.account_id=s.id
 JOIN instagram_publish_checks k ON k.workspace_id=s.workspace_id AND k.brand_id=s.brand_id AND k.account_id=s.id
 JOIN users u ON u.id=e.checked_by AND u.disabled_at IS NULL
 JOIN memberships m ON m.user_id=u.id AND m.workspace_id=e.workspace_id AND m.role='owner'
 JOIN users ku ON ku.id=k.checked_by AND ku.disabled_at IS NULL
 JOIN memberships km ON km.user_id=ku.id AND km.workspace_id=k.workspace_id AND km.role='owner'
 JOIN brands brand ON brand.id=s.brand_id AND brand.workspace_id=s.workspace_id AND brand.archived_at IS NULL
 WHERE e.workspace_id=w AND (b IS NULL OR e.brand_id=b) AND (a IS NULL OR e.account_id=a) AND (p IS NULL OR e.approval_id=p)
 AND e.revoked_at IS NULL AND e.created_at<=checked_time AND e.valid_until>checked_time
 AND EXISTS(SELECT 1 FROM owner_mfa f WHERE f.user_id=e.checked_by AND f.workspace_id=w)
 AND r.invalidated_at IS NULL AND r.snapshot_hash=e.snapshot_hash AND r.snapshot->>'is_mock'='false'
 AND r.provider='instagram' AND r.snapshot#>>'{variant,format}'='image' AND r.snapshot#>>'{instagram_image,id}' IS NOT NULL
 AND s.provider='instagram' AND NOT s.is_mock AND s.provider_account_id=e.provider_account_id AND s.binding_version=e.binding_version
 AND c.state='connected' AND c.provider_account_id=e.provider_account_id AND c.token_ciphertext IS NOT NULL
 AND c.token_expires_at>checked_time AND c.granted_scopes @> ARRAY['instagram_business_basic','instagram_business_content_publish']::text[]
 AND k.provider_account_id=s.provider_account_id AND k.binding_version=s.binding_version
 AND k.revoked_at IS NULL AND k.checked_at<=checked_time AND k.valid_until>checked_time)
$$;
CREATE FUNCTION live_activation_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT threads_activation_ready(w,b,a,p,checked_time) OR instagram_activation_ready(w,b,a,p,checked_time)
$$;

-- A heartbeat from IG must not hide a stopped Threads worker.
CREATE OR REPLACE FUNCTION threads_operations_ready(w uuid,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT EXISTS(SELECT 1 FROM threads_operations_status o WHERE o.workspace_id=w
 AND o.maintenance_at BETWEEN checked_time-interval '15 minutes' AND checked_time
 AND o.backup_at BETWEEN checked_time-interval '26 hours' AND checked_time
 AND o.offsite_backup_at BETWEEN checked_time-interval '26 hours' AND checked_time
 AND o.offsite_at BETWEEN o.offsite_backup_at AND checked_time AND o.offsite_sha256 IS NOT NULL
 AND o.alert_tested_at BETWEEN checked_time-interval '30 days' AND checked_time AND o.alert_healthy
 AND o.disk_available_bytes>=1073741824
 AND EXISTS(SELECT 1 FROM worker_heartbeats h WHERE h.workspace_id=w AND NOT h.is_mock AND h.provider='threads' AND h.state<>'stopped'
 AND h.last_heartbeat_at BETWEEN checked_time-interval '2 minutes' AND checked_time))
$$;
