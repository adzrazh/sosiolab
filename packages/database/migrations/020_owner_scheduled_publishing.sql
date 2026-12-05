-- Scheduling an immutable owner-approved delivery is authority for that delivery.
-- Backup/notification health remains observable; it is not publishing authority.
-- No controls, schedules, permits or delivery states are changed by this migration.
CREATE FUNCTION owner_scheduled_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT EXISTS(SELECT 1 FROM deliveries d
 JOIN approvals r ON r.workspace_id=d.workspace_id AND r.brand_id=d.brand_id AND r.id=d.approval_id
 JOIN content_items content ON content.workspace_id=d.workspace_id AND content.brand_id=d.brand_id AND content.id=d.content_id AND content.archived_at IS NULL
 JOIN social_accounts s ON s.workspace_id=d.workspace_id AND s.brand_id=d.brand_id AND s.id=d.account_id
 JOIN brands brand ON brand.workspace_id=d.workspace_id AND brand.id=d.brand_id AND brand.archived_at IS NULL
 JOIN users u ON u.id=d.scheduled_by AND u.disabled_at IS NULL
 JOIN memberships m ON m.workspace_id=d.workspace_id AND m.user_id=u.id AND m.role='owner'
 JOIN users approver ON approver.id=r.approved_by AND approver.disabled_at IS NULL
 JOIN memberships am ON am.workspace_id=d.workspace_id AND am.user_id=approver.id AND am.role='owner'
 WHERE d.workspace_id=w AND (b IS NULL OR d.brand_id=b) AND (a IS NULL OR d.account_id=a) AND (p IS NULL OR d.approval_id=p)
 AND NOT d.is_mock AND d.scheduled_by_type='owner' AND d.cancel_requested_at IS NULL
 AND d.status IN('scheduled','preparing','retry_wait','publishing')
 AND d.created_at<=checked_time AND d.scheduled_at>=checked_time-interval '15 minutes'
 AND EXISTS(SELECT 1 FROM owner_mfa f WHERE f.workspace_id=w AND f.user_id=d.scheduled_by)
 AND r.invalidated_at IS NULL AND r.account_id=d.account_id AND r.revision_id=d.revision_id
 AND r.snapshot_hash=d.snapshot_hash AND r.snapshot=d.snapshot AND r.approval_version=d.approval_version
 AND NOT s.is_mock AND s.provider=d.provider AND s.provider_account_id=d.provider_account_id AND s.binding_version=d.binding_version
 AND r.provider=d.provider AND r.scheduled_at=d.scheduled_at
 AND r.binding_version=d.binding_version AND r.snapshot->>'is_mock'='false'
 AND ((d.provider='threads' AND EXISTS(SELECT 1 FROM provider_connections c
   WHERE c.workspace_id=w AND c.brand_id=d.brand_id AND c.account_id=d.account_id AND NOT c.is_mock
   AND c.state='connected' AND c.provider_account_id=d.provider_account_id AND c.token_ciphertext IS NOT NULL
   AND c.token_expires_at>checked_time AND c.granted_scopes @> ARRAY['threads_basic','threads_content_publish']::text[])
   AND NOT EXISTS(SELECT 1 FROM threads_account_clearances f WHERE f.account_id=d.account_id
     AND (f.provider_account_id<>s.provider_account_id OR f.binding_version<>s.binding_version
       OR f.disposition='fenced' AND (f.checked_at>checked_time OR f.checked_at<checked_time-interval '15 minutes')))
   AND (NOT EXISTS(SELECT 1 FROM live_activation_evidence e WHERE e.account_id=d.account_id)
     OR EXISTS(SELECT 1 FROM threads_account_clearances f WHERE f.account_id=d.account_id)))
 OR (d.provider='instagram' AND EXISTS(SELECT 1 FROM instagram_connections c
   WHERE c.workspace_id=w AND c.brand_id=d.brand_id AND c.account_id=d.account_id
   AND c.state='connected' AND c.provider_account_id=d.provider_account_id AND c.token_ciphertext IS NOT NULL
   AND c.token_expires_at>checked_time AND c.granted_scopes @> ARRAY['instagram_business_basic','instagram_business_content_publish']::text[]))))
$$;

-- Keep the raw-control trigger compatible with an owner resuming a scheduled account.
-- The application still requires the runtime opt-in and respects every explicit pause.
CREATE OR REPLACE FUNCTION live_activation_ready(w uuid,b uuid DEFAULT NULL,a uuid DEFAULT NULL,p uuid DEFAULT NULL,checked_time timestamptz DEFAULT clock_timestamp()) RETURNS boolean LANGUAGE sql AS $$
 SELECT threads_activation_ready(w,b,a,p,checked_time) OR instagram_activation_ready(w,b,a,p,checked_time)
 OR owner_scheduled_ready(w,b,a,p,checked_time)
$$;

-- Preserve the identity proof valid at send without requiring a second, expiring account permit.
ALTER TABLE instagram_send_authorizations ALTER COLUMN permit_id DROP NOT NULL;
CREATE FUNCTION enforce_scheduled_instagram_send() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.permit_id IS NULL AND NOT EXISTS(
  SELECT 1 FROM publish_attempts t JOIN deliveries d ON d.id=t.delivery_id
  JOIN instagram_publish_checks k ON k.id=NEW.check_id
  WHERE t.id=NEW.attempt_id AND t.workspace_id=NEW.workspace_id AND t.brand_id=NEW.brand_id
  AND d.id=NEW.delivery_id AND d.approval_id=NEW.approval_id AND d.snapshot_hash=NEW.snapshot_hash
  AND owner_scheduled_ready(d.workspace_id,d.brand_id,d.account_id,d.approval_id,t.send_started_at)
  AND k.workspace_id=d.workspace_id AND k.brand_id=d.brand_id AND k.account_id=d.account_id
  AND k.provider_account_id=d.provider_account_id AND k.binding_version=d.binding_version AND k.checked_by=d.scheduled_by
  AND k.checked_at<=t.send_started_at AND k.valid_until>t.send_started_at AND k.revoked_at IS NULL
 ) THEN RAISE EXCEPTION 'scheduled Instagram authorization required'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER scheduled_instagram_send BEFORE INSERT ON instagram_send_authorizations FOR EACH ROW EXECUTE FUNCTION enforce_scheduled_instagram_send();
