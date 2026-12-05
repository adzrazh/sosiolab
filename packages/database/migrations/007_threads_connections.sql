CREATE TABLE provider_connections (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL, brand_id uuid NOT NULL,
 provider text NOT NULL DEFAULT 'threads' CHECK(provider='threads'), is_mock boolean NOT NULL DEFAULT true CHECK(is_mock),
 state text NOT NULL DEFAULT 'authorization_pending' CHECK(state IN ('authorization_pending','awaiting_confirmation','limited','connected','disconnected','reconnect_required','failed')),
 account_id uuid, provider_account_id text CHECK(provider_account_id LIKE 'mock:%'), display_name text, username text,
 granted_scopes text[] NOT NULL DEFAULT '{}', token_ciphertext text, token_expires_at timestamptz, checked_at timestamptz,
 active_attempt_id uuid, last_error text, version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,brand_id,id), UNIQUE(account_id),
 FOREIGN KEY(workspace_id,brand_id) REFERENCES brands(workspace_id,id),
 FOREIGN KEY(workspace_id,brand_id,account_id) REFERENCES social_accounts(workspace_id,brand_id,id),
 FOREIGN KEY(created_by,workspace_id) REFERENCES memberships(user_id,workspace_id),
 CHECK(state<>'connected' OR (account_id IS NOT NULL AND provider_account_id IS NOT NULL AND token_ciphertext IS NOT NULL AND token_expires_at IS NOT NULL AND granted_scopes @> ARRAY['threads_basic','threads_content_publish']::text[])),
 CHECK(state<>'disconnected' OR token_ciphertext IS NULL),
 CHECK(token_ciphertext IS NULL OR token_ciphertext ~ '^v1\.[A-Za-z0-9_-]{1,60}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$')
);
CREATE TABLE oauth_attempts (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL, brand_id uuid NOT NULL, connection_id uuid NOT NULL,
 owner_id uuid NOT NULL, session_hash text NOT NULL CHECK(session_hash ~ '^[a-f0-9]{64}$'), state_hash text NOT NULL UNIQUE CHECK(state_hash ~ '^[a-f0-9]{64}$'),
 expires_at timestamptz NOT NULL, consumed_at timestamptz,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','exchanging','candidate','confirmed','failed','superseded')),
 candidate_provider_id text CHECK(candidate_provider_id LIKE 'mock:%'), candidate_name text, candidate_username text, candidate_scopes text[] NOT NULL DEFAULT '{}',
 candidate_token_ciphertext text, candidate_expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,brand_id,connection_id,id),
 FOREIGN KEY(workspace_id,brand_id,connection_id) REFERENCES provider_connections(workspace_id,brand_id,id),
 FOREIGN KEY(owner_id,workspace_id) REFERENCES memberships(user_id,workspace_id),
 CHECK(status NOT IN('exchanging','candidate','confirmed','failed') OR consumed_at IS NOT NULL),
 CHECK(status<>'candidate' OR (candidate_provider_id IS NOT NULL AND candidate_token_ciphertext IS NOT NULL AND candidate_expires_at IS NOT NULL)),
 CHECK(candidate_token_ciphertext IS NULL OR candidate_token_ciphertext ~ '^v1\.[A-Za-z0-9_-]{1,60}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$')
);
ALTER TABLE provider_connections ADD CONSTRAINT connection_active_attempt_fk FOREIGN KEY(workspace_id,brand_id,id,active_attempt_id) REFERENCES oauth_attempts(workspace_id,brand_id,connection_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX connection_brand ON provider_connections(workspace_id,brand_id);
CREATE INDEX oauth_pending ON oauth_attempts(owner_id,expires_at) WHERE status='pending';
CREATE FUNCTION enforce_connection_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'connection history cannot be deleted'; END IF;
 IF (NEW.id,NEW.workspace_id,NEW.brand_id,NEW.provider,NEW.is_mock,NEW.created_by,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.workspace_id,OLD.brand_id,OLD.provider,OLD.is_mock,OLD.created_by,OLD.created_at)
 OR (OLD.account_id IS NOT NULL AND (NEW.account_id,NEW.provider_account_id) IS DISTINCT FROM (OLD.account_id,OLD.provider_account_id)) THEN RAISE EXCEPTION 'connection binding is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER connection_identity BEFORE UPDATE OR DELETE ON provider_connections FOR EACH ROW EXECUTE FUNCTION enforce_connection_identity();
CREATE FUNCTION enforce_oauth_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-ARRAY['status','consumed_at','candidate_provider_id','candidate_name','candidate_username','candidate_scopes','candidate_token_ciphertext','candidate_expires_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','consumed_at','candidate_provider_id','candidate_name','candidate_username','candidate_scopes','candidate_token_ciphertext','candidate_expires_at'])
 OR (OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at) THEN RAISE EXCEPTION 'OAuth binding is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER oauth_binding BEFORE UPDATE OR DELETE ON oauth_attempts FOR EACH ROW EXECUTE FUNCTION enforce_oauth_binding();
