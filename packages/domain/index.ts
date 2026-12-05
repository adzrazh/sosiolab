import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../database/index.js';

export type Principal =
  | { type: 'owner'; userId: string; workspaceId: string }
  | { type: 'ai'; principalId: string; workspaceId: string; credentialId?: string };

export interface Brand {
  id: string;
  workspace_id: string;
  name: string;
  slug: string;
  description: string;
  timezone: string;
  color: string;
  is_demo: boolean;
  publishing_paused: boolean;
  archived_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export class DomainError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
    this.name = 'DomainError';
  }
}

type QueryClient = Pool | PoolClient;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const brandFields = 'id, workspace_id, name, slug, description, timezone, color, is_demo, publishing_paused, archived_at, version, created_at, updated_at';
const forbidden = () => new DomainError(403, 'forbidden', 'Akses tidak diizinkan.');
const notFound = () => new DomainError(404, 'not_found', 'Brand tidak ditemukan.');

function actorId(principal: Principal): string {
  return principal.type === 'owner' ? principal.userId : principal.principalId;
}

function requireId(value: string): void {
  if (!uuidPattern.test(value)) throw notFound();
}

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new DomainError(422, 'payload_invalid', 'Data brand tidak valid.');
  }
  return input as Record<string, unknown>;
}

function allowedKeys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new DomainError(422, 'payload_invalid', 'Field yang dikirim tidak didukung.');
  }
}

function text(value: unknown, field: string, min: number, max: number): string {
  // Reject control bytes in user text; their literal ranges are intentional.
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    throw new DomainError(422, 'payload_invalid', `${field} harus ${min}–${max} karakter.`);
  }
  return value.trim();
}

function timezone(value: unknown): string {
  const zone = text(value, 'Zona waktu', 1, 100);
  try {
    if (!zone.includes('/') && zone !== 'UTC') throw new Error('invalid timezone');
    new Intl.DateTimeFormat('id-ID', { timeZone: zone }).format();
  } catch {
    throw new DomainError(422, 'invalid_timezone', 'Gunakan zona waktu IANA yang valid.');
  }
  return zone;
}

function fields(value: Record<string, unknown>, partial: boolean): Record<string, string> {
  const result: Record<string, string> = {};
  if (!partial || value.name !== undefined) result.name = text(value.name, 'Nama', 1, 100);
  if (!partial || value.slug !== undefined) {
    result.slug = text(value.slug, 'Slug', 1, 80);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(result.slug)) throw new DomainError(422, 'payload_invalid', 'Slug memakai huruf kecil, angka dan tanda hubung.');
  }
  if (!partial || value.description !== undefined) result.description = text(value.description ?? '', 'Deskripsi', 0, 2000);
  if (!partial || value.timezone !== undefined) result.timezone = timezone(value.timezone ?? 'Asia/Jakarta');
  if (!partial || value.color !== undefined) {
    result.color = text(value.color ?? '#4F46E5', 'Warna', 7, 7).toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(result.color)) throw new DomainError(422, 'payload_invalid', 'Warna harus berupa kode hex enam digit.');
  }
  return result;
}

function serialize(row: Record<string, unknown>): Brand {
  return {
    ...row,
    created_at: (row.created_at as Date).toISOString(),
    updated_at: (row.updated_at as Date).toISOString(),
    archived_at: row.archived_at ? (row.archived_at as Date).toISOString() : null,
  } as Brand;
}

async function authorize(client: QueryClient, principal: Principal, ownerOnly = false): Promise<void> {
  requireId(principal.workspaceId);
  requireId(actorId(principal));
  if (principal.type === 'owner') {
    const result = await client.query(`SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.user_id=$1 AND m.workspace_id=$2 AND m.role='owner' AND u.disabled_at IS NULL
      ${ownerOnly ? 'FOR SHARE OF m,u' : ''}`, [principal.userId, principal.workspaceId]);
    if (!result.rowCount) throw forbidden();
  } else {
    if (ownerOnly) throw forbidden();
    if(principal.credentialId)requireId(principal.credentialId);
    const result = await client.query(`SELECT 1 FROM ai_principals p
      JOIN users u ON u.id=p.owner_user_id
      JOIN memberships m ON m.user_id=u.id AND m.workspace_id=p.workspace_id AND m.role='owner'
      WHERE p.id=$1 AND p.workspace_id=$2 AND p.state='active' AND p.disabled_at IS NULL AND u.disabled_at IS NULL
        AND EXISTS (SELECT 1 FROM internal_access_grants g WHERE g.workspace_id=p.workspace_id AND g.principal_id=p.id
          AND g.capabilities @> ARRAY['brand:read']::text[] AND g.enabled_at <= now()
          AND g.expires_at > now() AND g.revoked_at IS NULL)
        ${principal.credentialId?'AND EXISTS(SELECT 1 FROM ai_credentials c WHERE c.id=$3 AND c.workspace_id=p.workspace_id AND c.principal_id=p.id AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp())':''}`, principal.credentialId?[principal.principalId,principal.workspaceId,principal.credentialId]:[principal.principalId, principal.workspaceId]);
    if (!result.rowCount) throw forbidden();
  }
}

function readScope(principal: Principal, params: unknown[]): string {
  if (principal.type === 'owner') {
    params.push(principal.userId);
    return ` AND EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.workspace_id=brands.workspace_id AND m.user_id=$${params.length}
      AND m.role='owner' AND u.disabled_at IS NULL)`;
  }
  params.push(principal.principalId);
  const principalParameter=params.length;
  if(principal.credentialId)params.push(principal.credentialId);
  return ` AND EXISTS (SELECT 1 FROM internal_access_grants g
    JOIN ai_principals p ON p.workspace_id=g.workspace_id AND p.id=g.principal_id
    JOIN users u ON u.id=p.owner_user_id
    JOIN memberships m ON m.workspace_id=p.workspace_id AND m.user_id=u.id AND m.role='owner'
    WHERE g.workspace_id=brands.workspace_id AND g.brand_id=brands.id AND g.principal_id=$${principalParameter}
      AND p.state='active' AND p.disabled_at IS NULL AND u.disabled_at IS NULL
      AND g.capabilities @> ARRAY['brand:read']::text[] AND g.enabled_at <= now()
      AND g.expires_at > now() AND g.revoked_at IS NULL
      ${principal.credentialId?`AND EXISTS(SELECT 1 FROM ai_credentials c WHERE c.id=$${params.length} AND c.workspace_id=p.workspace_id AND c.principal_id=p.id AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp())`:''})`;
}

async function audit(client: PoolClient, principal: Principal, brand: Brand, action: string): Promise<void> {
  await client.query(`INSERT INTO audit_events (id, actor_type, actor_id, workspace_id, brand_id, action, target_id, metadata)
    VALUES ($1,$2,$3,$4,$5,$6,$5,$7)`, [randomUUID(), principal.type, actorId(principal), principal.workspaceId, brand.id, action, JSON.stringify({ version: brand.version, is_demo: brand.is_demo })]);
}

function mapDatabaseError(error: unknown): never {
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
    throw new DomainError(409, 'slug_conflict', 'Slug sudah digunakan di workspace ini.');
  }
  throw error;
}

export class BrandService {
  constructor(private readonly pool: Pool) {}

  async list(principal: Principal, includeArchived = false): Promise<Brand[]> {
    await authorize(this.pool, principal);
    const params: unknown[] = [principal.workspaceId];
    const scope = readScope(principal, params);
    const result = await this.pool.query(`SELECT ${brandFields} FROM brands WHERE workspace_id=$1
      ${includeArchived ? '' : 'AND archived_at IS NULL'}${scope} ORDER BY created_at, name, id`, params);
    return result.rows.map(serialize);
  }

  async get(principal: Principal, id: string): Promise<Brand> {
    requireId(id);
    await authorize(this.pool, principal);
    const params: unknown[] = [principal.workspaceId, id];
    const scope = readScope(principal, params);
    const result = await this.pool.query(`SELECT ${brandFields} FROM brands WHERE workspace_id=$1 AND id=$2${scope}`, params);
    if (!result.rows[0]) throw notFound();
    return serialize(result.rows[0]);
  }

  async create(principal: Principal, input: unknown, idempotencyKey: string): Promise<Brand> {
    const value = record(input);
    allowedKeys(value, ['name', 'slug', 'description', 'timezone', 'color']);
    const data = fields(value, false);
    if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
      throw new DomainError(422, 'idempotency_key_required', 'Idempotency-Key 8–128 karakter diperlukan.');
    }
    const requestHash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    try {
      return await transaction(this.pool, async (client) => {
        await authorize(client, principal, true);
        const lockKey = `${principal.workspaceId}:${actorId(principal)}:brand.create:${idempotencyKey}`;
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey]);
        const existing = await client.query(`SELECT request_hash, response FROM idempotency_records
          WHERE workspace_id=$1 AND actor_type=$2 AND actor_id=$3 AND operation='brand.create' AND key=$4`, [principal.workspaceId, principal.type, actorId(principal), idempotencyKey]);
        if (existing.rows[0]) {
          if (existing.rows[0].request_hash !== requestHash) throw new DomainError(409, 'idempotency_conflict', 'Kunci permintaan sudah dipakai untuk data berbeda.');
          return existing.rows[0].response as Brand;
        }
        const result = await client.query(`INSERT INTO brands (id,workspace_id,name,slug,description,timezone,color)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${brandFields}`, [randomUUID(), principal.workspaceId, data.name, data.slug, data.description, data.timezone, data.color]);
        const brand = serialize(result.rows[0]);
        await audit(client, principal, brand, 'brand.created');
        await client.query(`INSERT INTO idempotency_records (workspace_id,actor_type,actor_id,operation,key,request_hash,response)
          VALUES ($1,$2,$3,'brand.create',$4,$5,$6)`, [principal.workspaceId, principal.type, actorId(principal), idempotencyKey, requestHash, JSON.stringify(brand)]);
        return brand;
      });
    } catch (error) {
      mapDatabaseError(error);
    }
  }

  async update(principal: Principal, id: string, input: unknown): Promise<Brand> {
    requireId(id);
    const value = record(input);
    allowedKeys(value, ['name', 'slug', 'description', 'timezone', 'color', 'expected_version', 'archived']);
    if (!Number.isInteger(value.expected_version) || Number(value.expected_version) < 1) throw new DomainError(422, 'version_required', 'expected_version diperlukan.');
    if (value.archived !== undefined && typeof value.archived !== 'boolean') throw new DomainError(422, 'payload_invalid', 'Status arsip tidak valid.');
    const data = fields(value, true);
    if (Object.keys(data).length === 0 && value.archived === undefined) throw new DomainError(422, 'payload_invalid', 'Tidak ada perubahan.');
    try {
      return await transaction(this.pool, async (client) => {
        await authorize(client, principal, true);
        const result = await client.query(`SELECT ${brandFields} FROM brands WHERE workspace_id=$1 AND id=$2 FOR UPDATE`, [principal.workspaceId, id]);
        if (!result.rows[0]) throw notFound();
        const current = serialize(result.rows[0]);
        if (current.version !== value.expected_version) throw new DomainError(409, 'revision_changed', 'Brand berubah di sesi lain. Muat ulang sebelum menyimpan.');
        const next = { ...current, ...data };
        const archived = value.archived === undefined ? current.archived_at !== null : value.archived;
        const updated = await client.query(`UPDATE brands SET name=$3, slug=$4, description=$5, timezone=$6, color=$7,
          archived_at=CASE WHEN $8::boolean THEN COALESCE(archived_at,now()) ELSE NULL END,
          version=version+1, updated_at=now() WHERE workspace_id=$1 AND id=$2 RETURNING ${brandFields}`,
        [principal.workspaceId, id, next.name, next.slug, next.description, next.timezone, next.color, archived]);
        const brand = serialize(updated.rows[0]);
        await audit(client, principal, brand, value.archived === true ? 'brand.archived' : value.archived === false ? 'brand.restored' : 'brand.updated');
        return brand;
      });
    } catch (error) {
      mapDatabaseError(error);
    }
  }
}
