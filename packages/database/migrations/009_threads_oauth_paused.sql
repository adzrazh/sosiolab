-- Real identity storage is permitted; publication controls and delivery mock checks stay unchanged.
ALTER TABLE social_accounts DROP CONSTRAINT social_accounts_is_mock_check;
ALTER TABLE social_accounts DROP CONSTRAINT social_accounts_provider_account_id_check;
ALTER TABLE social_accounts ADD CONSTRAINT account_identity_mode CHECK((is_mock AND provider_account_id LIKE 'mock:%') OR (NOT is_mock AND provider='threads' AND provider_account_id ~ '^[0-9]{1,32}$'));
ALTER TABLE social_accounts ADD CONSTRAINT account_scope_mode_unique UNIQUE(workspace_id,brand_id,id,is_mock);
ALTER TABLE provider_connections DROP CONSTRAINT provider_connections_is_mock_check;
ALTER TABLE provider_connections DROP CONSTRAINT provider_connections_provider_account_id_check;
ALTER TABLE provider_connections ADD CONSTRAINT connection_identity_mode CHECK(provider_account_id IS NULL OR (is_mock AND provider_account_id LIKE 'mock:%') OR (NOT is_mock AND provider_account_id ~ '^[0-9]{1,32}$'));
ALTER TABLE provider_connections ADD CONSTRAINT connection_account_mode FOREIGN KEY(workspace_id,brand_id,account_id,is_mock) REFERENCES social_accounts(workspace_id,brand_id,id,is_mock);
ALTER TABLE oauth_attempts DROP CONSTRAINT oauth_attempts_candidate_provider_id_check;
ALTER TABLE oauth_attempts ADD CONSTRAINT oauth_candidate_shape CHECK(candidate_provider_id IS NULL OR candidate_provider_id LIKE 'mock:%' OR candidate_provider_id ~ '^[0-9]{1,32}$');
CREATE FUNCTION enforce_oauth_candidate_mode() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE mock_mode boolean;
BEGIN
 SELECT is_mock INTO mock_mode FROM provider_connections WHERE id=NEW.connection_id;
 IF NEW.candidate_provider_id IS NOT NULL AND NOT ((mock_mode AND NEW.candidate_provider_id LIKE 'mock:%') OR (NOT mock_mode AND NEW.candidate_provider_id ~ '^[0-9]{1,32}$')) THEN RAISE EXCEPTION 'OAuth candidate mode mismatch'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER oauth_candidate_mode BEFORE INSERT OR UPDATE ON oauth_attempts FOR EACH ROW EXECUTE FUNCTION enforce_oauth_candidate_mode();
