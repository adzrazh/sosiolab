-- Routine text publishing is owner enabled, account bound, and continuously gated.
-- No existing account is enabled by this migration.
CREATE TABLE threads_operations_status (
 workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE RESTRICT,
 maintenance_at timestamptz,backup_at timestamptz,backup_sha256 text,
 offsite_at timestamptz,offsite_backup_at timestamptz,offsite_sha256 text,alert_tested_at timestamptz,alert_healthy boolean NOT NULL DEFAULT false,
 disk_available_bytes bigint CHECK(disk_available_bytes>=0),
 CHECK(backup_sha256 IS NULL OR backup_sha256 ~ '^[a-f0-9]{64}$'),
 CHECK(offsite_sha256 IS NULL OR offsite_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE threads_account_clearances (
 workspace_id uuid NOT NULL,brand_id uuid NOT NULL,account_id uuid PRIMARY KEY,
 provider_account_id text NOT NULL,binding_version integer NOT NULL CHECK(binding_version>0),
 disposition text NOT NULL CHECK(disposition IN ('none','fenced')),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 checked_at timestamptz NOT NULL,checked_by uuid NOT NULL,proof_sha256 text NOT NULL CHECK(proof_sha256 ~ '^[a-f0-9]{64}$'),
 FOREIGN KEY(workspace_id,brand_id,account_id) REFERENCES social_accounts(workspace_id,brand_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(checked_by,workspace_id) REFERENCES memberships(user_id,workspace_id) ON DELETE RESTRICT
);
CREATE TABLE threads_operating_permits (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,account_id uuid NOT NULL,
 provider_account_id text NOT NULL,binding_version integer NOT NULL CHECK(binding_version>0),
 enabled_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 valid_until timestamptz NOT NULL,revoked_at timestamptz,
 CHECK(valid_until>created_at AND valid_until<=created_at+interval '30 days'),
 FOREIGN KEY(workspace_id,brand_id,account_id) REFERENCES social_accounts(workspace_id,brand_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(enabled_by,workspace_id) REFERENCES memberships(user_id,workspace_id) ON DELETE RESTRICT
);
CREATE TRIGGER operating_permit_history BEFORE UPDATE OR DELETE ON threads_operating_permits FOR EACH ROW EXECUTE FUNCTION enforce_activation_evidence_history();
CREATE TABLE threads_operation_alerts (
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
 code text NOT NULL CHECK(code ~ '^[a-z_]{1,50}$'),resource_id uuid NOT NULL,
 active boolean NOT NULL,revision integer NOT NULL DEFAULT 1,delivered_revision integer NOT NULL DEFAULT 0,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),last_attempt_at timestamptz,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 PRIMARY KEY(workspace_id,code,resource_id)
);
ALTER FUNCTION live_activation_ready(uuid,uuid,uuid,uuid,timestamptz) RENAME TO live_pilot_activation_ready;
CREATE FUNCTION threads_operations_ready(w uuid,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT EXISTS(SELECT 1 FROM threads_operations_status o WHERE o.workspace_id=w
 AND o.maintenance_at BETWEEN checked_time-interval '15 minutes' AND checked_time
 AND o.backup_at BETWEEN checked_time-interval '26 hours' AND checked_time
 AND o.offsite_backup_at BETWEEN checked_time-interval '26 hours' AND checked_time
 AND o.offsite_at BETWEEN o.offsite_backup_at AND checked_time AND o.offsite_sha256 IS NOT NULL
 AND o.alert_tested_at BETWEEN checked_time-interval '30 days' AND checked_time AND o.alert_healthy
 AND o.disk_available_bytes>=1073741824
 AND EXISTS(SELECT 1 FROM worker_heartbeats h WHERE h.workspace_id=w AND NOT h.is_mock AND h.state<>'stopped'
 AND h.last_heartbeat_at BETWEEN checked_time-interval '2 minutes' AND checked_time))
$$;
CREATE FUNCTION live_activation_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT live_pilot_activation_ready(w,b,a,p,checked_time) OR (threads_operations_ready(w,checked_time) AND EXISTS(
 SELECT 1 FROM threads_operating_permits e
 JOIN social_accounts s ON s.workspace_id=e.workspace_id AND s.brand_id=e.brand_id AND s.id=e.account_id
 JOIN brands brand ON brand.workspace_id=s.workspace_id AND brand.id=s.brand_id AND brand.archived_at IS NULL
 JOIN provider_connections c ON c.workspace_id=s.workspace_id AND c.brand_id=s.brand_id AND c.account_id=s.id
 JOIN threads_account_clearances f ON f.workspace_id=s.workspace_id AND f.brand_id=s.brand_id AND f.account_id=s.id
 JOIN users u ON u.id=e.enabled_by AND u.disabled_at IS NULL
 JOIN memberships m ON m.user_id=u.id AND m.workspace_id=e.workspace_id AND m.role='owner'
 WHERE e.workspace_id=w AND (b IS NULL OR e.brand_id=b) AND (a IS NULL OR e.account_id=a)
 AND e.revoked_at IS NULL AND e.created_at<=checked_time AND e.valid_until>checked_time
 AND s.provider='threads' AND NOT s.is_mock AND s.provider_account_id=e.provider_account_id AND s.binding_version=e.binding_version
 AND f.provider_account_id=e.provider_account_id AND f.binding_version=e.binding_version
 AND f.checked_at<=checked_time AND (f.disposition='none' OR f.checked_at>checked_time-interval '15 minutes')
 AND NOT c.is_mock AND c.state='connected' AND c.provider_account_id=e.provider_account_id AND c.token_ciphertext IS NOT NULL
 AND c.token_expires_at>checked_time AND c.granted_scopes @> ARRAY['threads_basic','threads_content_publish']::text[]
 AND (p IS NULL OR EXISTS(SELECT 1 FROM approvals r WHERE r.workspace_id=w AND r.brand_id=e.brand_id
 AND r.id=p AND r.account_id=e.account_id AND r.invalidated_at IS NULL AND r.snapshot->>'is_mock'='false'))))
$$;
