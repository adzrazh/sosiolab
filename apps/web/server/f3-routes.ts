import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { DomainError, type Principal } from '../../../packages/domain/index.js';
import { SchedulerService } from '../../../packages/domain/scheduler.js';
import type { OwnerSession } from './auth.js';

interface F3Options {
  pool: Pool;
  authenticate(request: FastifyRequest, reply: FastifyReply): Promise<OwnerSession | null>;
  principal(session: OwnerSession): Principal;
}

function idempotency(request: FastifyRequest): string {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string') throw new DomainError(400, 'idempotency_key_required', 'Kunci permintaan belum tersedia. Coba lagi.');
  return key;
}

function filters(input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new DomainError(422, 'payload_invalid', 'Filter tidak valid.');
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!['brand_id', 'account_id', 'status', 'content_id'].includes(key) || typeof value !== 'string') throw new DomainError(422, 'payload_invalid', 'Filter tidak didukung.');
    result[key] = value;
  }
  return result;
}

export async function registerF3Routes(app: FastifyInstance, options: F3Options): Promise<void> {
  const scheduler = new SchedulerService(options.pool);
  async function actor(request: FastifyRequest, reply: FastifyReply): Promise<Principal | null> {
    const session = await options.authenticate(request, reply);
    return session ? options.principal(session) : null;
  }

  app.post<{ Params: { id: string } }>('/api/v1/approvals/:id/schedule', async (request, reply) => {
    const principal = await actor(request, reply); if (!principal) return;
    const delivery = await scheduler.schedule(principal, request.params.id, request.body, idempotency(request));
    return reply.code(201).send({ delivery });
  });
  app.get('/api/v1/deliveries', async (request, reply) => {
    const principal = await actor(request, reply); if (!principal) return;
    return { deliveries: await scheduler.list(principal, filters(request.query)) };
  });
  app.get<{ Params: { id: string } }>('/api/v1/deliveries/:id', async (request, reply) => {
    const principal = await actor(request, reply); if (!principal) return;
    return { delivery: await scheduler.get(principal, request.params.id) };
  });
  for (const operation of ['cancel', 'requeue', 'reconcile'] as const) {
    app.post<{ Params: { id: string } }>(`/api/v1/deliveries/:id/${operation}`, async (request, reply) => {
      const principal = await actor(request, reply); if (!principal) return;
      const delivery = await scheduler[operation](principal, request.params.id, request.body, idempotency(request));
      return { delivery };
    });
  }
  app.get('/api/v1/simulation/controls', async (request, reply) => {
    const principal = await actor(request, reply); if (!principal) return;
    return { controls: await scheduler.getControls(principal) };
  });
  app.post('/api/v1/simulation/controls', async (request, reply) => {
    const principal = await actor(request, reply); if (!principal) return;
    return { control: await scheduler.setControl(principal, request.body, idempotency(request)) };
  });
  app.get('/api/v1/operations/health', async (request, reply) => {
    const principal = await actor(request, reply); if (!principal) return;
    return { health: await scheduler.health(principal) };
  });
}
