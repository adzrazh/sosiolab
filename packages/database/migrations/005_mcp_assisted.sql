-- Additive assisted delegation. Existing owner snapshots keep their attribution.
ALTER TABLE ai_principals ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK(version>0);
ALTER TABLE ai_principals ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE internal_access_grants ADD CONSTRAINT grant_capabilities_allowlist CHECK(capabilities <@ ARRAY[
  'brand:read','content:read','content:write','media:read','media:write','calendar:read',
  'account:read','schedule:approved','delivery:read','delivery:cancel']::text[]);
ALTER TABLE internal_access_grants ADD CONSTRAINT grant_scoped_identity UNIQUE(workspace_id,brand_id,principal_id,id);
ALTER TABLE internal_access_grants ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE social_accounts ADD CONSTRAINT account_full_binding_identity UNIQUE(workspace_id,brand_id,id,provider,provider_account_id,binding_version);

CREATE TABLE internal_access_grant_accounts (
  workspace_id uuid NOT NULL, brand_id uuid NOT NULL, principal_id uuid NOT NULL, grant_id uuid NOT NULL,
  account_id uuid NOT NULL, provider text NOT NULL, provider_account_id text NOT NULL,
  binding_version integer NOT NULL CHECK(binding_version>0),
  PRIMARY KEY(grant_id,account_id),
  FOREIGN KEY(workspace_id,brand_id,principal_id,grant_id) REFERENCES internal_access_grants(workspace_id,brand_id,principal_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,brand_id,account_id,provider,provider_account_id,binding_version) REFERENCES social_accounts(workspace_id,brand_id,id,provider,provider_account_id,binding_version) ON DELETE RESTRICT
);

CREATE TABLE ai_credentials (
  id uuid PRIMARY KEY, workspace_id uuid NOT NULL, principal_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[0-9a-f]{64}$'),
  audiences text[] NOT NULL CHECK(cardinality(audiences)>0 AND audiences <@ ARRAY['sosiolab:local-mcp','sosiolab:local-upload']::text[]),
  expires_at timestamptz NOT NULL, revoked_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,principal_id,id),
  FOREIGN KEY(workspace_id,principal_id) REFERENCES ai_principals(workspace_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(created_by,workspace_id) REFERENCES memberships(user_id,workspace_id) ON DELETE RESTRICT
);

ALTER TABLE assets ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE assets ADD COLUMN created_by_type text NOT NULL DEFAULT 'owner' CHECK(created_by_type IN ('owner','ai'));
ALTER TABLE assets ADD COLUMN created_by_principal_id uuid;
ALTER TABLE assets ADD CONSTRAINT asset_ai_actor FOREIGN KEY(workspace_id,created_by_principal_id) REFERENCES ai_principals(workspace_id,id) ON DELETE RESTRICT;
ALTER TABLE assets ADD CONSTRAINT asset_actor CHECK(
  (created_by_type='owner' AND created_by IS NOT NULL AND created_by_principal_id IS NULL) OR
  (created_by_type='ai' AND created_by IS NULL AND created_by_principal_id IS NOT NULL));

ALTER TABLE content_revisions ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE content_revisions ADD COLUMN created_by_type text NOT NULL DEFAULT 'owner' CHECK(created_by_type IN ('owner','ai'));
ALTER TABLE content_revisions ADD COLUMN created_by_principal_id uuid;
ALTER TABLE content_revisions ADD CONSTRAINT revision_ai_actor FOREIGN KEY(workspace_id,created_by_principal_id) REFERENCES ai_principals(workspace_id,id) ON DELETE RESTRICT;
ALTER TABLE content_revisions ADD CONSTRAINT revision_actor CHECK(
  (created_by_type='owner' AND created_by IS NOT NULL AND created_by_principal_id IS NULL) OR
  (created_by_type='ai' AND created_by IS NULL AND created_by_principal_id IS NOT NULL));

ALTER TABLE deliveries ALTER COLUMN scheduled_by DROP NOT NULL;
ALTER TABLE deliveries ADD COLUMN scheduled_by_type text NOT NULL DEFAULT 'owner' CHECK(scheduled_by_type IN ('owner','ai'));
ALTER TABLE deliveries ADD COLUMN scheduled_by_principal_id uuid;
ALTER TABLE deliveries ADD COLUMN access_grant_id uuid;
ALTER TABLE deliveries ADD COLUMN access_grant_version integer CHECK(access_grant_version>0);
ALTER TABLE deliveries ADD COLUMN credential_id uuid;
ALTER TABLE deliveries ADD CONSTRAINT delivery_ai_actor FOREIGN KEY(workspace_id,scheduled_by_principal_id) REFERENCES ai_principals(workspace_id,id) ON DELETE RESTRICT;
ALTER TABLE deliveries ADD CONSTRAINT delivery_ai_grant FOREIGN KEY(workspace_id,brand_id,scheduled_by_principal_id,access_grant_id) REFERENCES internal_access_grants(workspace_id,brand_id,principal_id,id) ON DELETE RESTRICT;
ALTER TABLE deliveries ADD CONSTRAINT delivery_ai_credential FOREIGN KEY(workspace_id,scheduled_by_principal_id,credential_id) REFERENCES ai_credentials(workspace_id,principal_id,id) ON DELETE RESTRICT;
ALTER TABLE deliveries ADD CONSTRAINT delivery_actor CHECK(
  (scheduled_by_type='owner' AND scheduled_by IS NOT NULL AND scheduled_by_principal_id IS NULL AND access_grant_id IS NULL AND access_grant_version IS NULL AND credential_id IS NULL) OR
  (scheduled_by_type='ai' AND scheduled_by IS NULL AND scheduled_by_principal_id IS NOT NULL AND access_grant_id IS NOT NULL AND access_grant_version IS NOT NULL));
CREATE INDEX deliveries_ai_grant ON deliveries(access_grant_id) WHERE scheduled_by_type='ai';
CREATE INDEX deliveries_ai_credential ON deliveries(credential_id) WHERE scheduled_by_type='ai';

-- Control changes fence pending leases in the same transaction. A send already
-- started retains its lifecycle and evidence; it must never be blindly retried.
CREATE FUNCTION fence_ai_deliveries() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE principal_match uuid; grant_match uuid; credential_match uuid; cause text;
BEGIN
  IF TG_TABLE_NAME='ai_principals' THEN
    IF NEW.state IS NOT DISTINCT FROM OLD.state AND NEW.disabled_at IS NOT DISTINCT FROM OLD.disabled_at THEN RETURN NEW; END IF;
    principal_match:=NEW.id; cause:='delegation_principal_changed';
  ELSIF TG_TABLE_NAME='internal_access_grants' THEN
    IF to_jsonb(NEW)-ARRAY['updated_at'] IS NOT DISTINCT FROM to_jsonb(OLD)-ARRAY['updated_at'] THEN RETURN NEW; END IF;
    grant_match:=NEW.id; cause:='delegation_grant_changed';
  ELSE
    IF NEW.revoked_at IS NOT DISTINCT FROM OLD.revoked_at AND NEW.expires_at IS NOT DISTINCT FROM OLD.expires_at THEN RETURN NEW; END IF;
    credential_match:=NEW.id; cause:='delegation_credential_changed';
  END IF;
  WITH affected AS (
    UPDATE deliveries SET status='blocked',reason=cause,version=version+1,updated_at=now()
      WHERE workspace_id=NEW.workspace_id AND scheduled_by_type='ai'
      AND (principal_match IS NULL OR scheduled_by_principal_id=principal_match)
      AND (grant_match IS NULL OR access_grant_id=grant_match)
      AND (credential_match IS NULL OR credential_id=credential_match)
      AND status IN ('scheduled','preparing','retry_wait','blocked') RETURNING id
  )
  UPDATE jobs SET done=true,lease_until=NULL,claim_token=NULL,worker_id=NULL,heartbeat_at=NULL,
    claim_generation=claim_generation+1 WHERE delivery_id IN (SELECT id FROM affected);
  RETURN NEW;
END;
$$;
CREATE TRIGGER principal_fences_pending AFTER UPDATE ON ai_principals FOR EACH ROW EXECUTE FUNCTION fence_ai_deliveries();
CREATE TRIGGER grant_fences_pending AFTER UPDATE ON internal_access_grants FOR EACH ROW EXECUTE FUNCTION fence_ai_deliveries();
CREATE TRIGGER credential_fences_pending AFTER UPDATE ON ai_credentials FOR EACH ROW EXECUTE FUNCTION fence_ai_deliveries();
