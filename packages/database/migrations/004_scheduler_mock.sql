CREATE TABLE mock_workspace_controls (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE RESTRICT,
  paused boolean NOT NULL DEFAULT true,
  emergency_stop boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE mock_brand_controls (
  workspace_id uuid NOT NULL, brand_id uuid NOT NULL,
  paused boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,brand_id),
  FOREIGN KEY(workspace_id,brand_id) REFERENCES brands(workspace_id,id) ON DELETE RESTRICT
);
CREATE TABLE mock_account_controls (
  workspace_id uuid NOT NULL, brand_id uuid NOT NULL, account_id uuid PRIMARY KEY,
  paused boolean NOT NULL DEFAULT true,
  cooldown_until timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,brand_id,account_id) REFERENCES social_accounts(workspace_id,brand_id,id) ON DELETE RESTRICT
);
CREATE TABLE deliveries (
  id uuid PRIMARY KEY, workspace_id uuid NOT NULL, brand_id uuid NOT NULL,
  content_id uuid NOT NULL, revision_id uuid NOT NULL, approval_id uuid NOT NULL UNIQUE,
  account_id uuid NOT NULL, provider text NOT NULL CHECK(provider IN ('threads','instagram','facebook')),
  provider_account_id text NOT NULL CHECK(provider_account_id LIKE 'mock:%'),
  binding_version integer NOT NULL CHECK(binding_version>0),
  approval_version integer NOT NULL CHECK(approval_version>0),
  snapshot_hash text NOT NULL CHECK(snapshot_hash ~ '^[0-9a-f]{64}$'),
  snapshot jsonb NOT NULL,
  local_time text NOT NULL, timezone text NOT NULL, scheduled_at timestamptz NOT NULL,
  late_grace_seconds integer NOT NULL DEFAULT 900 CHECK(late_grace_seconds=900),
  is_mock boolean NOT NULL DEFAULT true CHECK(is_mock),
  scenario text NOT NULL DEFAULT 'success' CHECK(scenario IN ('success','prepare_retry_once','prepare_always_fail','prepare_rejected','rate_limit_once','publish_timeout','publish_rejected','permalink_failure')),
  scheduled_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','preparing','retry_wait','publishing','published','blocked','needs_review','failed','cancelled')),
  stage text NOT NULL DEFAULT 'validation' CHECK(stage IN ('validation','upload','processing','ready')),
  preparation_container_id text CHECK(preparation_container_id IS NULL OR preparation_container_id ~ '^mock-container:[0-9a-f-]{36}$'),
  reason text,
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  preparation_failures integer NOT NULL DEFAULT 0 CHECK(preparation_failures BETWEEN 0 AND 5),
  next_attempt_at timestamptz,
  cancel_requested_at timestamptz,
  remote_id text CHECK(remote_id IS NULL OR remote_id ~ '^mock:[0-9a-f-]{36}$'),
  permalink_status text CHECK(permalink_status IN ('not_supported','unavailable')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,brand_id,id),
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,brand_id,content_id,revision_id) REFERENCES content_revisions(workspace_id,brand_id,content_item_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,brand_id,approval_id) REFERENCES approvals(workspace_id,brand_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,brand_id,account_id,provider,binding_version) REFERENCES social_accounts(workspace_id,brand_id,id,provider,binding_version) ON DELETE RESTRICT,
  FOREIGN KEY(scheduled_by,workspace_id) REFERENCES memberships(user_id,workspace_id) ON DELETE RESTRICT,
  CHECK((status='published' AND remote_id IS NOT NULL) OR (status<>'published' AND remote_id IS NULL))
);
CREATE UNIQUE INDEX delivery_active_account_slot ON deliveries(workspace_id,account_id,scheduled_at)
  WHERE status IN ('scheduled','preparing','retry_wait','publishing','blocked','needs_review','published');
CREATE INDEX deliveries_workspace_status ON deliveries(workspace_id,status,scheduled_at);
CREATE TABLE jobs (
  id uuid PRIMARY KEY, workspace_id uuid NOT NULL, brand_id uuid NOT NULL, delivery_id uuid NOT NULL UNIQUE,
  available_at timestamptz NOT NULL, lease_until timestamptz, claim_token uuid, worker_id uuid,
  claim_generation bigint NOT NULL DEFAULT 0 CHECK(claim_generation>=0),
  heartbeat_at timestamptz, done boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,brand_id,delivery_id) REFERENCES deliveries(workspace_id,brand_id,id) ON DELETE RESTRICT,
  CHECK((lease_until IS NULL AND claim_token IS NULL AND worker_id IS NULL) OR (lease_until IS NOT NULL AND claim_token IS NOT NULL AND worker_id IS NOT NULL))
);
CREATE INDEX jobs_eligible ON jobs(available_at) WHERE NOT done;
CREATE TABLE publish_attempts (
  id uuid PRIMARY KEY, workspace_id uuid NOT NULL, brand_id uuid NOT NULL, delivery_id uuid NOT NULL UNIQUE,
  attempt_no integer NOT NULL DEFAULT 1 CHECK(attempt_no=1), claim_token uuid NOT NULL,
  send_started_at timestamptz NOT NULL DEFAULT now(), request_deadline_at timestamptz NOT NULL DEFAULT now()+interval '15 seconds',
  completed_at timestamptz, outcome text CHECK(outcome IN ('published','rejected','ambiguous')), reason text,
  remote_id text CHECK(remote_id IS NULL OR remote_id ~ '^mock:[0-9a-f-]{36}$'),
  UNIQUE(workspace_id,brand_id,delivery_id,id),
  FOREIGN KEY(workspace_id,brand_id,delivery_id) REFERENCES deliveries(workspace_id,brand_id,id) ON DELETE RESTRICT,
  CHECK((completed_at IS NULL AND outcome IS NULL) OR (completed_at IS NOT NULL AND outcome IS NOT NULL))
);
CREATE TABLE mock_receipts (
  id uuid PRIMARY KEY, workspace_id uuid NOT NULL, brand_id uuid NOT NULL, delivery_id uuid NOT NULL, attempt_id uuid NOT NULL,
  account_id uuid NOT NULL, provider_account_id text NOT NULL CHECK(provider_account_id LIKE 'mock:%'), binding_version integer NOT NULL,
  snapshot_hash text NOT NULL CHECK(snapshot_hash ~ '^[0-9a-f]{64}$'),
  remote_id text NOT NULL UNIQUE CHECK(remote_id ~ '^mock:[0-9a-f-]{36}$'), created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,brand_id,delivery_id,attempt_id) REFERENCES publish_attempts(workspace_id,brand_id,delivery_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,brand_id,account_id) REFERENCES social_accounts(workspace_id,brand_id,id) ON DELETE RESTRICT
);
CREATE TABLE delivery_events (
  id uuid PRIMARY KEY, workspace_id uuid NOT NULL, brand_id uuid NOT NULL, delivery_id uuid NOT NULL,
  event text NOT NULL, stage text CHECK(stage IN ('validation','upload','processing','ready')), reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,brand_id,delivery_id) REFERENCES deliveries(workspace_id,brand_id,id) ON DELETE RESTRICT
);
CREATE TABLE worker_heartbeats (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  worker_id uuid NOT NULL, last_heartbeat_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL CHECK(state IN ('idle','working','stopped')), current_delivery_id uuid,
  PRIMARY KEY(workspace_id,worker_id),
  FOREIGN KEY(workspace_id,current_delivery_id) REFERENCES deliveries(workspace_id,id) ON DELETE RESTRICT
);
CREATE FUNCTION enforce_delivery_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR (to_jsonb(NEW)-ARRAY['status','stage','preparation_container_id','reason','version','preparation_failures','next_attempt_at','cancel_requested_at','remote_id','permalink_status','updated_at'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','stage','preparation_container_id','reason','version','preparation_failures','next_attempt_at','cancel_requested_at','remote_id','permalink_status','updated_at'])
  THEN RAISE EXCEPTION 'delivery snapshot is immutable'; END IF;
  IF OLD.status IN ('published','failed','cancelled') AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD)
  THEN RAISE EXCEPTION 'terminal delivery is immutable'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER delivery_immutable BEFORE UPDATE OR DELETE ON deliveries FOR EACH ROW EXECUTE FUNCTION enforce_delivery_immutable();
CREATE TRIGGER receipt_immutable BEFORE UPDATE OR DELETE ON mock_receipts FOR EACH ROW EXECUTE FUNCTION reject_editorial_snapshot_mutation();
CREATE TRIGGER delivery_event_immutable BEFORE UPDATE OR DELETE ON delivery_events FOR EACH ROW EXECUTE FUNCTION reject_editorial_snapshot_mutation();
CREATE FUNCTION enforce_publish_attempt_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR (to_jsonb(NEW)-ARRAY['completed_at','outcome','reason','remote_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['completed_at','outcome','reason','remote_id'])
    OR (OLD.completed_at IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD))
  THEN RAISE EXCEPTION 'publish attempt history is immutable'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER attempt_history BEFORE UPDATE OR DELETE ON publish_attempts FOR EACH ROW EXECUTE FUNCTION enforce_publish_attempt_history();

-- Invalidation revokes pending work immediately, including a stale worker lease.
-- A send already started keeps its result lifecycle; it cannot be declared cancelled.
CREATE FUNCTION invalidate_mock_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.invalidated_at IS NULL AND NEW.invalidated_at IS NOT NULL THEN
    UPDATE deliveries SET status='blocked',reason='approval_invalidated',version=version+1,updated_at=now()
      WHERE workspace_id=NEW.workspace_id AND brand_id=NEW.brand_id AND approval_id=NEW.id
      AND status IN ('scheduled','preparing','retry_wait','blocked');
    UPDATE jobs j SET done=true,lease_until=NULL,claim_token=NULL,worker_id=NULL,heartbeat_at=NULL
      FROM deliveries d WHERE d.id=j.delivery_id AND d.approval_id=NEW.id AND d.status='blocked';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER approval_invalidates_mock_delivery AFTER UPDATE ON approvals FOR EACH ROW EXECUTE FUNCTION invalidate_mock_delivery();
