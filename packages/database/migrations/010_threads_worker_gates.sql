-- Local preparation only. Existing rows/controls stay paused; no activation evidence is seeded.
CREATE TABLE live_workspace_controls (LIKE mock_workspace_controls INCLUDING ALL);
ALTER TABLE live_workspace_controls ADD FOREIGN KEY(workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT;
CREATE TABLE live_brand_controls (LIKE mock_brand_controls INCLUDING ALL);
ALTER TABLE live_brand_controls ADD FOREIGN KEY(workspace_id,brand_id) REFERENCES brands(workspace_id,id) ON DELETE RESTRICT;
CREATE TABLE live_account_controls (LIKE mock_account_controls INCLUDING ALL);
ALTER TABLE live_account_controls ADD FOREIGN KEY(workspace_id,brand_id,account_id) REFERENCES social_accounts(workspace_id,brand_id,id) ON DELETE RESTRICT;
CREATE TABLE live_activation_evidence (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,account_id uuid NOT NULL,approval_id uuid NOT NULL,
 provider_account_id text NOT NULL CHECK(provider_account_id ~ '^[1-9][0-9]{0,39}$'),binding_version integer NOT NULL CHECK(binding_version>0),
 snapshot_hash text NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'),
 backup_sha256 text NOT NULL CHECK(backup_sha256 ~ '^[a-f0-9]{64}$'),fence_sha256 text NOT NULL CHECK(fence_sha256 ~ '^[a-f0-9]{64}$'),
 checked_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),valid_until timestamptz NOT NULL,revoked_at timestamptz,
 CHECK(valid_until>created_at AND valid_until<=created_at+interval '24 hours'),
 FOREIGN KEY(workspace_id,brand_id,account_id) REFERENCES social_accounts(workspace_id,brand_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(workspace_id,brand_id,approval_id) REFERENCES approvals(workspace_id,brand_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(checked_by,workspace_id) REFERENCES memberships(user_id,workspace_id) ON DELETE RESTRICT
);
CREATE FUNCTION live_activation_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT EXISTS(SELECT 1 FROM live_activation_evidence e
 JOIN approvals r ON r.workspace_id=e.workspace_id AND r.brand_id=e.brand_id AND r.id=e.approval_id AND r.account_id=e.account_id
 JOIN social_accounts s ON s.workspace_id=e.workspace_id AND s.brand_id=e.brand_id AND s.id=e.account_id
 JOIN provider_connections c ON c.workspace_id=e.workspace_id AND c.brand_id=e.brand_id AND c.account_id=e.account_id
 JOIN users u ON u.id=e.checked_by AND u.disabled_at IS NULL
 WHERE e.workspace_id=w AND (b IS NULL OR e.brand_id=b) AND (a IS NULL OR e.account_id=a) AND (p IS NULL OR e.approval_id=p)
 AND e.revoked_at IS NULL AND e.created_at<=checked_time AND e.valid_until>checked_time
 AND r.invalidated_at IS NULL AND r.snapshot_hash=e.snapshot_hash AND s.binding_version=e.binding_version
 AND s.provider_account_id=e.provider_account_id AND s.provider='threads' AND NOT s.is_mock
 AND NOT c.is_mock AND c.state='connected' AND c.provider_account_id=e.provider_account_id AND c.token_ciphertext IS NOT NULL
 AND c.token_expires_at>checked_time AND c.granted_scopes @> ARRAY['threads_basic','threads_content_publish']::text[]
 AND r.snapshot->>'is_mock'='false')
$$;
CREATE FUNCTION enforce_activation_evidence_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-'revoked_at') IS DISTINCT FROM (to_jsonb(OLD)-'revoked_at')
 OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
 THEN RAISE EXCEPTION 'activation evidence is immutable';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER activation_evidence_history BEFORE UPDATE OR DELETE ON live_activation_evidence FOR EACH ROW EXECUTE FUNCTION enforce_activation_evidence_history();
ALTER TABLE workspaces DROP CONSTRAINT workspaces_publishing_paused_check;
ALTER TABLE brands DROP CONSTRAINT brands_publishing_paused_check;
ALTER TABLE social_accounts DROP CONSTRAINT social_accounts_publishing_paused_check;
CREATE FUNCTION enforce_live_unpause() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ready boolean;
BEGIN
 IF NOT NEW.publishing_paused THEN
  IF TG_TABLE_NAME='workspaces' THEN ready=live_activation_ready(NEW.id);
  ELSIF TG_TABLE_NAME='brands' THEN ready=live_activation_ready(NEW.workspace_id,NEW.id);
  ELSE ready=NOT NEW.is_mock AND live_activation_ready(NEW.workspace_id,NEW.brand_id,NEW.id); END IF;
  IF NOT COALESCE(ready,false) THEN RAISE EXCEPTION 'live activation evidence required' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER workspace_live_unpause BEFORE INSERT OR UPDATE OF publishing_paused ON workspaces FOR EACH ROW EXECUTE FUNCTION enforce_live_unpause();
CREATE TRIGGER brand_live_unpause BEFORE INSERT OR UPDATE OF publishing_paused ON brands FOR EACH ROW EXECUTE FUNCTION enforce_live_unpause();
DROP TRIGGER mock_account_binding_immutable ON social_accounts;
CREATE FUNCTION enforce_account_binding_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-'publishing_paused') IS DISTINCT FROM (to_jsonb(OLD)-'publishing_paused') THEN RAISE EXCEPTION 'account binding is immutable';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER account_binding_immutable BEFORE UPDATE OR DELETE ON social_accounts FOR EACH ROW EXECUTE FUNCTION enforce_account_binding_immutable();
CREATE TRIGGER account_live_unpause BEFORE INSERT OR UPDATE OF publishing_paused ON social_accounts FOR EACH ROW EXECUTE FUNCTION enforce_live_unpause();
ALTER TABLE deliveries DROP CONSTRAINT deliveries_is_mock_check;
ALTER TABLE deliveries DROP CONSTRAINT deliveries_provider_account_id_check;
ALTER TABLE deliveries DROP CONSTRAINT deliveries_preparation_container_id_check;
ALTER TABLE deliveries DROP CONSTRAINT deliveries_remote_id_check;
ALTER TABLE deliveries ADD CONSTRAINT delivery_mode_shape CHECK(
 (is_mock AND provider_account_id LIKE 'mock:%' AND (preparation_container_id IS NULL OR preparation_container_id ~ '^mock-container:[0-9a-f-]{36}$') AND (remote_id IS NULL OR remote_id ~ '^mock:[0-9a-f-]{36}$')) OR
 (NOT is_mock AND provider='threads' AND scenario='success' AND provider_account_id ~ '^[1-9][0-9]{0,39}$' AND snapshot->>'is_mock'='false'
 AND (preparation_container_id IS NULL OR preparation_container_id ~ '^[1-9][0-9]{0,39}$') AND (remote_id IS NULL OR remote_id ~ '^[1-9][0-9]{0,39}$')));
ALTER TABLE deliveries ADD CONSTRAINT delivery_account_mode FOREIGN KEY(workspace_id,brand_id,account_id,is_mock) REFERENCES social_accounts(workspace_id,brand_id,id,is_mock);
ALTER TABLE deliveries ADD UNIQUE(workspace_id,brand_id,id,is_mock);
ALTER TABLE publish_attempts ADD COLUMN is_mock boolean NOT NULL DEFAULT true;
ALTER TABLE publish_attempts DROP CONSTRAINT publish_attempts_remote_id_check;
ALTER TABLE publish_attempts ADD CONSTRAINT attempt_remote_mode CHECK(remote_id IS NULL OR (is_mock AND remote_id ~ '^mock:[0-9a-f-]{36}$') OR (NOT is_mock AND remote_id ~ '^[1-9][0-9]{0,39}$'));
ALTER TABLE publish_attempts ADD FOREIGN KEY(workspace_id,brand_id,delivery_id,is_mock) REFERENCES deliveries(workspace_id,brand_id,id,is_mock);
ALTER TABLE worker_heartbeats ADD COLUMN is_mock boolean NOT NULL DEFAULT true;
ALTER TABLE worker_heartbeats DROP CONSTRAINT worker_heartbeats_pkey;
ALTER TABLE worker_heartbeats ADD PRIMARY KEY(workspace_id,worker_id,is_mock);
ALTER TABLE provider_connections ADD COLUMN quota_checked_at timestamptz;
ALTER TABLE provider_connections ADD COLUMN quota_usage integer CHECK(quota_usage>=0);
ALTER TABLE provider_connections ADD COLUMN quota_total integer CHECK(quota_total>0);
ALTER TABLE provider_connections ADD COLUMN quota_duration integer CHECK(quota_duration BETWEEN 1 AND 31536000);
