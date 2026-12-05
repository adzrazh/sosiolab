-- Instagram connection storage only. No IG publishing activation is permitted here.
ALTER TABLE social_accounts DROP CONSTRAINT account_identity_mode;
ALTER TABLE social_accounts ADD CONSTRAINT account_identity_mode CHECK((is_mock AND provider_account_id LIKE 'mock:%') OR (NOT is_mock AND provider IN('threads','instagram') AND provider_account_id ~ '^[0-9]{1,32}$'));
ALTER TABLE social_accounts ADD CONSTRAINT instagram_account_paused CHECK(provider<>'instagram' OR is_mock OR publishing_paused);
ALTER TABLE social_accounts ADD CONSTRAINT account_provider_mode_unique UNIQUE(workspace_id,brand_id,id,provider,is_mock);
CREATE TABLE instagram_connections (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,
 provider text NOT NULL DEFAULT 'instagram' CHECK(provider='instagram'),is_mock boolean NOT NULL DEFAULT false CHECK(NOT is_mock),
 state text NOT NULL DEFAULT 'authorization_pending' CHECK(state IN('authorization_pending','awaiting_confirmation','limited','connected','disconnected','reconnect_required','failed')),
 account_id uuid UNIQUE,provider_account_id text CHECK(provider_account_id ~ '^[1-9][0-9]{0,31}$'),username text,account_type text CHECK(account_type IN('BUSINESS','MEDIA_CREATOR')),
 granted_scopes text[] NOT NULL DEFAULT '{}',token_ciphertext text,token_expires_at timestamptz,checked_at timestamptz,
 active_attempt_id uuid,last_error text,retry_at timestamptz,version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,brand_id,id),
 FOREIGN KEY(workspace_id,brand_id) REFERENCES brands(workspace_id,id),
 FOREIGN KEY(workspace_id,brand_id,account_id,provider,is_mock) REFERENCES social_accounts(workspace_id,brand_id,id,provider,is_mock),
 FOREIGN KEY(created_by,workspace_id) REFERENCES memberships(user_id,workspace_id),
 CHECK(state<>'connected' OR (account_id IS NOT NULL AND provider_account_id IS NOT NULL AND account_type IS NOT NULL AND token_ciphertext IS NOT NULL AND token_expires_at IS NOT NULL AND granted_scopes @> ARRAY['instagram_business_basic','instagram_business_content_publish']::text[])),
 CHECK(state<>'disconnected' OR token_ciphertext IS NULL),
 CHECK(token_ciphertext IS NULL OR token_ciphertext ~ '^v1\.[A-Za-z0-9_-]{1,60}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$')
);
CREATE TABLE instagram_oauth_attempts (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,connection_id uuid NOT NULL,owner_id uuid NOT NULL,
 session_hash text NOT NULL CHECK(session_hash ~ '^[a-f0-9]{64}$'),state_hash text NOT NULL UNIQUE CHECK(state_hash ~ '^[a-f0-9]{64}$'),
 expires_at timestamptz NOT NULL,consumed_at timestamptz,status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','exchanging','candidate','confirmed','failed','superseded')),
 candidate_identity jsonb,candidate_token_ciphertext text,candidate_expires_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,brand_id,connection_id,id),
 FOREIGN KEY(workspace_id,brand_id,connection_id) REFERENCES instagram_connections(workspace_id,brand_id,id),
 FOREIGN KEY(owner_id,workspace_id) REFERENCES memberships(user_id,workspace_id),
 CHECK(status NOT IN('exchanging','candidate','confirmed','failed') OR consumed_at IS NOT NULL),
 CHECK(status<>'candidate' OR (candidate_identity IS NOT NULL AND jsonb_typeof(candidate_identity)='object' AND candidate_token_ciphertext IS NOT NULL AND candidate_expires_at IS NOT NULL)),
 CHECK(candidate_token_ciphertext IS NULL OR candidate_token_ciphertext ~ '^v1\.[A-Za-z0-9_-]{1,60}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$')
);
ALTER TABLE instagram_connections ADD CONSTRAINT instagram_active_attempt FOREIGN KEY(workspace_id,brand_id,id,active_attempt_id) REFERENCES instagram_oauth_attempts(workspace_id,brand_id,connection_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX instagram_connection_brand ON instagram_connections(workspace_id,brand_id);
CREATE INDEX instagram_pending ON instagram_oauth_attempts(workspace_id,owner_id,expires_at) WHERE status='pending';
CREATE TRIGGER instagram_connection_identity BEFORE UPDATE OR DELETE ON instagram_connections FOR EACH ROW EXECUTE FUNCTION enforce_connection_identity();
CREATE FUNCTION enforce_instagram_attempt_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-ARRAY['status','consumed_at','candidate_identity','candidate_token_ciphertext','candidate_expires_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','consumed_at','candidate_identity','candidate_token_ciphertext','candidate_expires_at'])
 OR (OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at) THEN RAISE EXCEPTION 'Instagram OAuth binding is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER instagram_attempt_binding BEFORE UPDATE OR DELETE ON instagram_oauth_attempts FOR EACH ROW EXECUTE FUNCTION enforce_instagram_attempt_binding();
