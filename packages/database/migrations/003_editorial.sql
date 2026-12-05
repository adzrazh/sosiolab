CREATE TABLE brand_profile_revisions (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  brand_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  data jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, brand_id, id),
  UNIQUE (workspace_id, brand_id, version),
  FOREIGN KEY (workspace_id, brand_id) REFERENCES brands(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by, workspace_id) REFERENCES memberships(user_id, workspace_id) ON DELETE RESTRICT
);

CREATE TABLE content_items (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  brand_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, brand_id, id),
  FOREIGN KEY (workspace_id, brand_id) REFERENCES brands(workspace_id, id) ON DELETE RESTRICT
);

CREATE TABLE content_revisions (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  brand_id uuid NOT NULL,
  content_item_id uuid NOT NULL,
  revision_no integer NOT NULL CHECK (revision_no > 0),
  profile_revision_id uuid,
  payload jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, brand_id, id),
  UNIQUE (workspace_id, brand_id, content_item_id, id),
  UNIQUE (workspace_id, brand_id, content_item_id, revision_no),
  FOREIGN KEY (workspace_id, brand_id, content_item_id) REFERENCES content_items(workspace_id, brand_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, brand_id, profile_revision_id) REFERENCES brand_profile_revisions(workspace_id, brand_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by, workspace_id) REFERENCES memberships(user_id, workspace_id) ON DELETE RESTRICT
);
ALTER TABLE content_items ADD CONSTRAINT content_current_revision_fk
  FOREIGN KEY (workspace_id, brand_id, id, version)
  REFERENCES content_revisions(workspace_id, brand_id, content_item_id, revision_no)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE content_revision_assets (
  workspace_id uuid NOT NULL,
  brand_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('threads','instagram','facebook')),
  asset_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 0 AND 9),
  PRIMARY KEY (revision_id, provider, position),
  UNIQUE (revision_id, provider, asset_id),
  FOREIGN KEY (workspace_id, brand_id, revision_id) REFERENCES content_revisions(workspace_id, brand_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, brand_id, asset_id) REFERENCES assets(workspace_id, brand_id, id) ON DELETE RESTRICT
);

CREATE TABLE social_accounts (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  brand_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('threads','instagram','facebook')),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 100),
  provider_account_id text NOT NULL CHECK (provider_account_id LIKE 'mock:%'),
  binding_version integer NOT NULL DEFAULT 1 CHECK (binding_version > 0),
  is_mock boolean NOT NULL DEFAULT true CHECK (is_mock),
  publishing_paused boolean NOT NULL DEFAULT true CHECK (publishing_paused),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, brand_id, id),
  UNIQUE (workspace_id, brand_id, id, provider, binding_version),
  UNIQUE (workspace_id, provider, provider_account_id),
  FOREIGN KEY (workspace_id, brand_id) REFERENCES brands(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by, workspace_id) REFERENCES memberships(user_id, workspace_id) ON DELETE RESTRICT
);

CREATE TABLE approvals (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  brand_id uuid NOT NULL,
  content_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  account_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('threads','instagram','facebook')),
  binding_version integer NOT NULL,
  approval_version integer NOT NULL CHECK (approval_version > 0),
  local_time text NOT NULL,
  timezone text NOT NULL,
  scheduled_at timestamptz NOT NULL,
  snapshot_hash text NOT NULL CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
  snapshot jsonb NOT NULL,
  approval_mode text NOT NULL DEFAULT 'assisted' CHECK (approval_mode='assisted'),
  approved_by_type text NOT NULL DEFAULT 'operator' CHECK (approved_by_type='operator'),
  approved_by uuid NOT NULL,
  invalidated_at timestamptz,
  invalidation_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, brand_id, id),
  UNIQUE (workspace_id, brand_id, snapshot_hash),
  UNIQUE (workspace_id, brand_id, content_id, provider, approval_version),
  CHECK ((invalidated_at IS NULL AND invalidation_reason IS NULL) OR (invalidated_at IS NOT NULL AND invalidation_reason IS NOT NULL AND length(invalidation_reason)>0)),
  FOREIGN KEY (workspace_id, brand_id, content_id) REFERENCES content_items(workspace_id, brand_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, brand_id, content_id, revision_id) REFERENCES content_revisions(workspace_id, brand_id, content_item_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, brand_id, account_id, provider, binding_version) REFERENCES social_accounts(workspace_id, brand_id, id, provider, binding_version) ON DELETE RESTRICT,
  FOREIGN KEY (approved_by, workspace_id) REFERENCES memberships(user_id, workspace_id) ON DELETE RESTRICT
);
CREATE INDEX content_items_workspace_brand_idx ON content_items(workspace_id, brand_id, updated_at DESC);
CREATE INDEX approvals_workspace_calendar_idx ON approvals(workspace_id, scheduled_at);

CREATE FUNCTION reject_editorial_snapshot_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'editorial snapshot is immutable';
END;
$$;
CREATE TRIGGER profile_revision_immutable BEFORE UPDATE OR DELETE ON brand_profile_revisions
  FOR EACH ROW EXECUTE FUNCTION reject_editorial_snapshot_mutation();
CREATE TRIGGER content_revision_immutable BEFORE UPDATE OR DELETE ON content_revisions
  FOR EACH ROW EXECUTE FUNCTION reject_editorial_snapshot_mutation();
CREATE TRIGGER content_revision_assets_immutable BEFORE UPDATE OR DELETE ON content_revision_assets
  FOR EACH ROW EXECUTE FUNCTION reject_editorial_snapshot_mutation();
CREATE TRIGGER mock_account_binding_immutable BEFORE UPDATE OR DELETE ON social_accounts
  FOR EACH ROW EXECUTE FUNCTION reject_editorial_snapshot_mutation();

CREATE FUNCTION enforce_approval_snapshot_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'approval snapshot is immutable'; END IF;
  IF (to_jsonb(NEW)-'invalidated_at'-'invalidation_reason') IS DISTINCT FROM (to_jsonb(OLD)-'invalidated_at'-'invalidation_reason')
    OR (OLD.invalidated_at IS NOT NULL AND (NEW.invalidated_at IS DISTINCT FROM OLD.invalidated_at OR NEW.invalidation_reason IS DISTINCT FROM OLD.invalidation_reason))
    OR (NEW.invalidated_at IS NULL AND OLD.invalidated_at IS NOT NULL)
  THEN RAISE EXCEPTION 'approval snapshot is immutable'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER approval_snapshot_immutable BEFORE UPDATE OR DELETE ON approvals
  FOR EACH ROW EXECUTE FUNCTION enforce_approval_snapshot_immutable();
