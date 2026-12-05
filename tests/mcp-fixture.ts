import { DelegationService, DELEGATED_CAPABILITIES, MCP_AUDIENCE, type DelegatedCapability } from '../packages/domain/delegation.js';
import { schedulerFixture } from './scheduler-fixture.js';

export async function mcpFixture(capabilities: DelegatedCapability[] = [...DELEGATED_CAPABILITIES], accountIds?: string[]) {
  const f = await schedulerFixture();
  const delegation = new DelegationService(f.pool);
  const inactive = await delegation.createPrincipal(f.principal, { display_name: 'AI mock fixture' });
  const identity = await delegation.setPrincipalState(f.principal, inactive.id, { expected_version: inactive.version, state: 'active' });
  const expires = new Date(Date.now() + 4 * 86400000).toISOString();
  const draftGrant = await delegation.createGrant(f.principal, { principal_id: identity.id, brand_id: f.brand, capabilities, account_ids: accountIds ?? [f.account.id], expires_at: expires });
  const grant = await delegation.setGrantEnabled(f.principal, draftGrant.id, { expected_version: draftGrant.version, enabled: true });
  const credential = await delegation.issueCredential(f.principal, identity.id, { expires_at: expires });
  const ai = await delegation.authenticateCredential(credential.token, MCP_AUDIENCE);
  return { ...f, delegation, identity, grant, credential, ai, expires };
}
