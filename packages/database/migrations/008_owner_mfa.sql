CREATE TABLE owner_mfa (
 user_id uuid PRIMARY KEY, workspace_id uuid NOT NULL,
 secret_ciphertext text NOT NULL CHECK(secret_ciphertext ~ '^v1\.[A-Za-z0-9_-]{1,60}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$'),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 last_step bigint NOT NULL DEFAULT -1 CHECK(last_step>=-1),
 enabled_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(user_id,workspace_id) REFERENCES memberships(user_id,workspace_id)
);
ALTER TABLE sessions ADD COLUMN mfa_version integer;
ALTER TABLE sessions ADD COLUMN mfa_authenticated_at timestamptz;
ALTER TABLE sessions ADD CONSTRAINT session_mfa_shape CHECK((mfa_version IS NULL AND mfa_authenticated_at IS NULL) OR (mfa_version>0 AND mfa_authenticated_at IS NOT NULL));
