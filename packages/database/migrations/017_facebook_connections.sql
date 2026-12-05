-- Facebook Page connections only. Real Facebook accounts cannot be unpaused yet.
ALTER TABLE social_accounts DROP CONSTRAINT account_identity_mode;
ALTER TABLE social_accounts ADD CONSTRAINT account_identity_mode CHECK((is_mock AND provider_account_id LIKE 'mock:%') OR (NOT is_mock AND provider IN('threads','instagram','facebook') AND provider_account_id ~ '^[0-9]{1,32}$'));
ALTER TABLE social_accounts ADD CONSTRAINT facebook_account_paused CHECK(provider<>'facebook' OR is_mock OR publishing_paused);
CREATE TABLE facebook_connections (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,
 provider text NOT NULL DEFAULT 'facebook' CHECK(provider='facebook'),is_mock boolean NOT NULL DEFAULT false CHECK(NOT is_mock),
 state text NOT NULL DEFAULT 'authorization_pending' CHECK(state IN('authorization_pending','awaiting_confirmation','connected','disconnected','reconnect_required','failed')),
 account_id uuid UNIQUE,provider_account_id text CHECK(provider_account_id ~ '^[1-9][0-9]{0,31}$'),page_name text,
 granted_scopes text[] NOT NULL DEFAULT '{}',tasks text[] NOT NULL DEFAULT '{}',token_ciphertext text,access_valid_until timestamptz,checked_at timestamptz,
 active_attempt_id uuid,last_error text,version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,brand_id,id),
 FOREIGN KEY(workspace_id,brand_id) REFERENCES brands(workspace_id,id),
 FOREIGN KEY(workspace_id,brand_id,account_id,provider,is_mock) REFERENCES social_accounts(workspace_id,brand_id,id,provider,is_mock),
 FOREIGN KEY(created_by,workspace_id) REFERENCES memberships(user_id,workspace_id),
 CHECK(state<>'connected' OR (account_id IS NOT NULL AND provider_account_id IS NOT NULL AND page_name IS NOT NULL AND token_ciphertext IS NOT NULL AND access_valid_until IS NOT NULL AND granted_scopes @> ARRAY['pages_show_list','pages_read_engagement','pages_manage_posts']::text[] AND tasks @> ARRAY['CREATE_CONTENT']::text[])),
 CHECK(state<>'disconnected' OR token_ciphertext IS NULL)
);
CREATE TABLE facebook_oauth_attempts (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,connection_id uuid NOT NULL,owner_id uuid NOT NULL,
 session_hash text NOT NULL CHECK(session_hash ~ '^[a-f0-9]{64}$'),state_hash text NOT NULL UNIQUE CHECK(state_hash ~ '^[a-f0-9]{64}$'),
 expires_at timestamptz NOT NULL,consumed_at timestamptz,status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','exchanging','candidate','confirmed','failed','superseded')),
 review_expires_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,brand_id,connection_id,id),
 FOREIGN KEY(workspace_id,brand_id,connection_id) REFERENCES facebook_connections(workspace_id,brand_id,id),
 FOREIGN KEY(owner_id,workspace_id) REFERENCES memberships(user_id,workspace_id),
 CHECK(status NOT IN('exchanging','candidate','confirmed','failed') OR consumed_at IS NOT NULL)
);
CREATE TABLE facebook_page_candidates (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,brand_id uuid NOT NULL,connection_id uuid NOT NULL,attempt_id uuid NOT NULL,
 provider_account_id text NOT NULL CHECK(provider_account_id ~ '^[1-9][0-9]{0,31}$'),page_name text NOT NULL,
 granted_scopes text[] NOT NULL,tasks text[] NOT NULL,token_ciphertext text,access_valid_until timestamptz NOT NULL,
 UNIQUE(attempt_id,provider_account_id),
 FOREIGN KEY(workspace_id,brand_id,connection_id,attempt_id) REFERENCES facebook_oauth_attempts(workspace_id,brand_id,connection_id,id),
 CHECK(token_ciphertext IS NULL OR token_ciphertext ~ '^v1\.[A-Za-z0-9_-]{1,60}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$')
);
ALTER TABLE facebook_connections ADD CONSTRAINT facebook_active_attempt FOREIGN KEY(workspace_id,brand_id,id,active_attempt_id) REFERENCES facebook_oauth_attempts(workspace_id,brand_id,connection_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX facebook_connection_brand ON facebook_connections(workspace_id,brand_id);
CREATE INDEX facebook_pending ON facebook_oauth_attempts(workspace_id,owner_id,expires_at) WHERE status='pending';
CREATE TRIGGER facebook_connection_identity BEFORE UPDATE OR DELETE ON facebook_connections FOR EACH ROW EXECUTE FUNCTION enforce_connection_identity();
CREATE FUNCTION enforce_facebook_attempt_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-ARRAY['status','consumed_at','review_expires_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','consumed_at','review_expires_at'])
 OR (OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at) THEN RAISE EXCEPTION 'Facebook OAuth binding is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER facebook_attempt_binding BEFORE UPDATE OR DELETE ON facebook_oauth_attempts FOR EACH ROW EXECUTE FUNCTION enforce_facebook_attempt_binding();
CREATE FUNCTION enforce_facebook_candidate_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR (to_jsonb(NEW)-'token_ciphertext') IS DISTINCT FROM (to_jsonb(OLD)-'token_ciphertext') OR NEW.token_ciphertext IS NOT NULL AND NEW.token_ciphertext IS DISTINCT FROM OLD.token_ciphertext THEN RAISE EXCEPTION 'Facebook Page candidate is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER facebook_candidate_binding BEFORE UPDATE OR DELETE ON facebook_page_candidates FOR EACH ROW EXECUTE FUNCTION enforce_facebook_candidate_binding();
