-- Separate IG owner authority. No seed, unpause or change to Threads routines.
CREATE TABLE instagram_account_clearances (
 workspace_id uuid NOT NULL,brand_id uuid NOT NULL,account_id uuid PRIMARY KEY,
 provider_account_id text NOT NULL,binding_version integer NOT NULL CHECK(binding_version>0),
 app_id text NOT NULL CHECK(app_id ~ '^[1-9][0-9]{0,31}$'),version integer NOT NULL CHECK(version>0),
 checked_by uuid NOT NULL,checked_at timestamptz NOT NULL,
 FOREIGN KEY(workspace_id,brand_id,account_id) REFERENCES social_accounts(workspace_id,brand_id,id),
 FOREIGN KEY(checked_by,workspace_id) REFERENCES memberships(user_id,workspace_id)
);
CREATE TABLE instagram_operating_permits (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,account_id uuid NOT NULL,
 provider_account_id text NOT NULL,binding_version integer NOT NULL CHECK(binding_version>0),app_id text NOT NULL,
 operation_version integer NOT NULL CHECK(operation_version>0),enabled_by uuid NOT NULL,
 created_at timestamptz NOT NULL,valid_until timestamptz NOT NULL,revoked_at timestamptz,
 CHECK(valid_until>created_at AND valid_until<=created_at+interval '30 days'),
 FOREIGN KEY(workspace_id,brand_id,account_id) REFERENCES social_accounts(workspace_id,brand_id,id),
 FOREIGN KEY(enabled_by,workspace_id) REFERENCES memberships(user_id,workspace_id)
);
CREATE UNIQUE INDEX instagram_one_active_permit ON instagram_operating_permits(account_id) WHERE revoked_at IS NULL;
CREATE TRIGGER instagram_permit_history BEFORE UPDATE OR DELETE ON instagram_operating_permits
 FOR EACH ROW EXECUTE FUNCTION enforce_activation_evidence_history();
CREATE TABLE instagram_send_authorizations (
 attempt_id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,delivery_id uuid NOT NULL,
 permit_id uuid NOT NULL REFERENCES instagram_operating_permits(id),check_id uuid NOT NULL REFERENCES instagram_publish_checks(id),
 approval_id uuid NOT NULL,snapshot_hash text NOT NULL,
 FOREIGN KEY(workspace_id,brand_id,delivery_id,attempt_id) REFERENCES publish_attempts(workspace_id,brand_id,delivery_id,id)
);
CREATE FUNCTION immutable_instagram_authorization() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'Instagram send authorization is immutable'; END $$;
CREATE TRIGGER instagram_send_authorization_history BEFORE UPDATE OR DELETE ON instagram_send_authorizations
 FOR EACH ROW EXECUTE FUNCTION immutable_instagram_authorization();

ALTER FUNCTION instagram_activation_ready(uuid,uuid,uuid,uuid,timestamptz) RENAME TO instagram_pilot_activation_ready;
CREATE FUNCTION instagram_routine_permit(w uuid,b uuid,a uuid,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS uuid LANGUAGE sql AS $$
 SELECT e.id FROM instagram_operating_permits e
 JOIN instagram_account_clearances f ON f.workspace_id=e.workspace_id AND f.brand_id=e.brand_id AND f.account_id=e.account_id
 JOIN social_accounts s ON s.workspace_id=e.workspace_id AND s.brand_id=e.brand_id AND s.id=e.account_id
 JOIN brands brand ON brand.workspace_id=s.workspace_id AND brand.id=s.brand_id AND brand.archived_at IS NULL
 JOIN instagram_connections c ON c.workspace_id=s.workspace_id AND c.brand_id=s.brand_id AND c.account_id=s.id
 JOIN users u ON u.id=e.enabled_by AND u.disabled_at IS NULL
 JOIN memberships m ON m.workspace_id=e.workspace_id AND m.user_id=u.id AND m.role='owner'
 WHERE e.workspace_id=w AND e.brand_id=b AND e.account_id=a AND s.provider='instagram' AND NOT s.is_mock
 AND e.created_at<=checked_time AND e.valid_until>checked_time AND e.revoked_at IS NULL
 AND EXISTS(SELECT 1 FROM owner_mfa x WHERE x.workspace_id=w AND x.user_id=e.enabled_by)
 AND s.provider_account_id=e.provider_account_id AND s.binding_version=e.binding_version
 AND f.provider_account_id=e.provider_account_id AND f.binding_version=e.binding_version AND f.app_id=e.app_id
 AND f.version=e.operation_version AND f.checked_by=e.enabled_by AND f.checked_at<=checked_time
 AND c.state='connected' AND c.provider_account_id=e.provider_account_id AND c.token_ciphertext IS NOT NULL AND c.token_expires_at>checked_time
 AND c.granted_scopes @> ARRAY['instagram_business_basic','instagram_business_content_publish']::text[]
 AND EXISTS(SELECT 1 FROM instagram_publish_checks k WHERE k.workspace_id=w AND k.brand_id=b AND k.account_id=a
 AND k.provider_account_id=e.provider_account_id AND k.binding_version=e.binding_version AND k.app_id=e.app_id AND k.checked_by=e.enabled_by
 AND k.checked_at<=checked_time AND k.valid_until>checked_time AND k.revoked_at IS NULL)
 ORDER BY e.created_at DESC LIMIT 1
$$;
CREATE FUNCTION instagram_routine_activation_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT instagram_operations_ready(w,checked_time)
 AND EXISTS(SELECT 1 FROM threads_operations_status o WHERE o.workspace_id=w AND o.backup_at=o.offsite_backup_at AND o.backup_sha256=o.offsite_sha256)
 AND EXISTS(SELECT 1 FROM instagram_operating_permits e WHERE e.workspace_id=w
 AND (b IS NULL OR e.brand_id=b) AND (a IS NULL OR e.account_id=a)
 AND e.id=instagram_routine_permit(w,e.brand_id,e.account_id,checked_time)
 AND (p IS NULL OR EXISTS(SELECT 1 FROM approvals r WHERE r.workspace_id=w AND r.brand_id=e.brand_id AND r.account_id=e.account_id AND r.id=p
 AND r.invalidated_at IS NULL AND r.provider='instagram' AND r.binding_version=e.binding_version
 AND r.snapshot->>'is_mock'='false' AND r.snapshot#>>'{variant,format}'='image' AND r.snapshot#>>'{instagram_image,id}' IS NOT NULL)))
$$;
CREATE FUNCTION instagram_activation_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT instagram_pilot_activation_ready(w,b,a,p,checked_time) OR instagram_routine_activation_ready(w,b,a,p,checked_time)
$$;
-- SQL function dependencies retain the renamed pilot OID: explicitly rebind dispatcher.
CREATE OR REPLACE FUNCTION live_activation_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT threads_activation_ready(w,b,a,p,checked_time) OR instagram_activation_ready(w,b,a,p,checked_time)
$$;
