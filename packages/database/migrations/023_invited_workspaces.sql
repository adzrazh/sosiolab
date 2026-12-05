-- Additive: each workspace has its own owner; invitation authority stays with
-- the installation administrator, never with newly invited workspace owners.
CREATE UNIQUE INDEX memberships_one_workspace_per_owner ON memberships(user_id);
CREATE UNIQUE INDEX memberships_one_owner_per_workspace ON memberships(workspace_id);

CREATE TABLE installation_administrators (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  user_id uuid NOT NULL UNIQUE,
  workspace_id uuid NOT NULL,
  FOREIGN KEY (user_id,workspace_id) REFERENCES memberships(user_id,workspace_id)
);

DO $$
BEGIN
  IF (SELECT count(*) FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.role='owner' AND u.disabled_at IS NULL) > 1 THEN
    RAISE EXCEPTION 'invitation_migration_requires_verified_original_owner';
  END IF;
END $$;
INSERT INTO installation_administrators(user_id,workspace_id)
SELECT m.user_id,m.workspace_id FROM memberships m JOIN users u ON u.id=m.user_id
WHERE m.role='owner' AND u.disabled_at IS NULL;

CREATE TABLE workspace_invitations (
  id uuid PRIMARY KEY,
  inviter_user_id uuid NOT NULL,
  inviter_workspace_id uuid NOT NULL,
  request_key uuid NOT NULL,
  email text NOT NULL CHECK (email=lower(email) AND length(email) BETWEEN 3 AND 254),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  new_user_id uuid NOT NULL UNIQUE,
  new_workspace_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '72 hours',
  revoked_at timestamptz,
  accepted_at timestamptz,
  mfa_ciphertext text,
  enrollment_expires_at timestamptz,
  UNIQUE(inviter_user_id,request_key),
  FOREIGN KEY(inviter_user_id,inviter_workspace_id) REFERENCES memberships(user_id,workspace_id),
  CHECK (expires_at>created_at),
  CHECK (NOT (revoked_at IS NOT NULL AND accepted_at IS NOT NULL)),
  CHECK ((mfa_ciphertext IS NULL)=(enrollment_expires_at IS NULL))
);
CREATE INDEX workspace_invitations_pending_email ON workspace_invitations(email)
WHERE accepted_at IS NULL AND revoked_at IS NULL;
