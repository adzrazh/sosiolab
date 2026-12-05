import {ThreadsMediaService} from '../../../packages/domain/threads-media.js';
import {InvitationService} from '../../../packages/domain/invitations.js';
import {registerInvitationRoutes} from './invitation-routes.js';
import {ThreadsMediaFetchService} from '../../../packages/domain/threads-media-fetch.js';
import {registerThreadsMediaFetch} from './threads-media-routes.js';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import staticPlugin from '@fastify/static';
import type { Pool } from 'pg';
import { resolve } from 'node:path';
import { BrandService, DomainError, type Principal } from '../../../packages/domain/index.js';
import { AuthService, type OwnerSession } from './auth.js';
import { registerF2Routes } from './f2-routes.js';
import { registerF3Routes } from './f3-routes.js';
import { registerF3ARoutes } from './f3a-routes.js';
import { registerF4Routes } from './f4-routes.js';
import {automaticSchedulingGate,facebookPublishingGate} from './runtime-config.js';
import {registerFacebookPublishing} from './facebook-publishing-routes.js';
import {registerInstagramPublishing} from './instagram-publishing-routes.js';
import type {InstagramPublishingClient} from '../../../packages/providers/instagram-publishing.js';
import {InstagramImageService} from '../../../packages/domain/instagram-images.js';
import {InstagramMediaFetchService} from '../../../packages/domain/instagram-media-fetch.js';
import {SchedulerService} from '../../../packages/domain/scheduler.js';
import {registerThreadsPublishing} from './threads-publishing-routes.js';
import {DashboardService} from '../../../packages/domain/dashboard.js';
import {PublishingCalendarService} from '../../../packages/domain/publishing-calendar.js';
import type { TokenVault } from '../../../packages/security/token-vault.js';
import type { ThreadsOAuthOptions } from './threads-oauth-routes.js';
import type { PublicInformation } from './runtime-config.js';
import {registerInstagramRoutes,type InstagramOAuthOptions} from './instagram-routes.js';
import {registerFacebookRoutes,type FacebookOAuthOptions} from './facebook-routes.js';
import {registerInstagramMediaFetch} from './instagram-media-routes.js';

export interface ServerOptions {
  pool: Pool;
  origin: string;
  secureCookies?: boolean;
  staticRoot?: string;
  storageRoot?: string;
  stagingRoot?: string;
  providerVault?: TokenVault;
  requireMfa?: boolean;
  trustLoopbackProxy?: boolean;
  threadsOAuth?: ThreadsOAuthOptions;
  instagramOAuth?: InstagramOAuthOptions;
  facebookOAuth?: FacebookOAuthOptions;
  // Explicit internal injection only. No runtime/env switch until worker and deployment gates exist.
  instagramMediaFetch?:InstagramMediaFetchService;
  threadsPublishingEnabled?:boolean;
  instagramPublishingEnabled?:boolean;
  facebookPublishingEnabled?:boolean;
  automaticScheduling?:boolean;
  instagramPublishingClient?:InstagramPublishingClient;
  publicInformation?: PublicInformation;
}

function problem(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ error: { code, message } });
}

export async function buildServer(options: ServerOptions) {
  await automaticSchedulingGate(options.pool,options.automaticScheduling);
  await facebookPublishingGate(options.pool,options.facebookPublishingEnabled);
  const origin = new URL(options.origin).origin;
  if (origin !== options.origin) throw new Error('APP_ORIGIN harus origin tanpa path.');
  const secureCookies = options.secureCookies ?? origin.startsWith('https:');
  if(options.threadsOAuth&&(!secureCookies||!options.providerVault))throw new Error('oauth_requires_secure_storage');
  if(options.instagramOAuth&&(!secureCookies||!options.providerVault))throw new Error('oauth_requires_secure_storage');
  if(options.facebookOAuth&&(!secureCookies||!options.providerVault))throw new Error('oauth_requires_secure_storage');
  if(options.threadsPublishingEnabled&&(!options.threadsOAuth||!options.providerVault))throw new Error('publishing_requires_oauth');
  if(options.instagramPublishingEnabled&&(!options.instagramOAuth||!options.providerVault))throw new Error('publishing_requires_oauth');
  if(options.facebookPublishingEnabled&&(!options.facebookOAuth||!options.providerVault||!options.automaticScheduling))throw new Error('publishing_requires_oauth');
  if(options.requireMfa&&(!options.providerVault||!secureCookies))throw new Error('production_auth_not_ready');
  const app = Fastify({ logger: false, bodyLimit: 16 * 1024, trustProxy: options.trustLoopbackProxy ? ['127.0.0.1','::1'] : false });
  const auth = new AuthService(options.pool, secureCookies, {vault:options.providerVault,required:options.requireMfa});
  const brands = new BrandService(options.pool);
  const dashboard = new DashboardService(options.pool);
  const publishingCalendar = new PublishingCalendarService(options.pool,{automaticScheduling:options.automaticScheduling});
  await app.register(cookie);
  const invitations=new InvitationService(options.pool,options.providerVault);

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'");
    const pathname = request.url.split('?')[0] ?? '';
    if(options.trustLoopbackProxy&&request.headers.host!==new URL(origin).host)return problem(reply,421,'host_invalid','Alamat layanan tidak sesuai.');
    if (pathname.startsWith('/provider-media/') || pathname.startsWith('/oauth/') || pathname.startsWith('/api/') || pathname === '/app' || pathname.startsWith('/app/') || pathname === '/login' || pathname === '/invite') {
      reply.header('Cache-Control', 'no-store');
      reply.header('X-Robots-Tag', 'noindex, nofollow');
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) && pathname.startsWith('/api/')) {
      if (request.headers.origin !== origin) {
        return problem(reply, 403, 'csrf_invalid', 'Permintaan tidak berasal dari panel SosioLab.');
      }
    }
    if (pathname === '/app' || pathname.startsWith('/app/')) {
      if (!await auth.session(request)) return reply.redirect('/login');
    }
  });

  // sendFile sets its own cache headers after onRequest; enforce privacy at send time.
  app.addHook('onSend', async (request, reply, payload) => {
    const pathname = request.url.split('?')[0] ?? '';
    if (pathname.startsWith('/provider-media/') || pathname.startsWith('/oauth/') || pathname.startsWith('/api/') || pathname === '/app' || pathname.startsWith('/app/') || pathname === '/login' || pathname === '/invite') {
      reply.header('Cache-Control', 'no-store');
      reply.header('X-Robots-Tag', 'noindex, nofollow');
    }
    return payload;
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) return problem(reply, error.status, error.code, error.message);
    if (typeof error === 'object' && error !== null && 'statusCode' in error && error.statusCode === 413) {
      return problem(reply, 413, 'payload_too_large', 'Permintaan terlalu besar.');
    }
    if (typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode < 500) {
      return problem(reply, 400, 'payload_invalid', 'Format permintaan tidak valid.');
    }
    return problem(reply, 503, 'service_unavailable', 'Layanan lokal belum dapat memproses permintaan. Coba lagi.');
  });

  async function authenticated(request: FastifyRequest, reply: FastifyReply): Promise<OwnerSession | null> {
    const session = await auth.session(request);
    if (!session) {
      problem(reply, 401, 'authentication_required', 'Masuk sebagai operator untuk melanjutkan.');
      return null;
    }
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method) && !auth.validCsrf(request, session)) {
      problem(reply, 403, 'csrf_invalid', 'Sesi formulir berubah. Muat ulang halaman dan coba lagi.');
      return null;
    }
    return session;
  }

  function principal(session: OwnerSession): Principal {
    return { type: 'owner', userId: session.userId, workspaceId: session.workspaceId };
  }

  app.get<{Querystring:{brand_id?:string;from?:string;to?:string;timezone?:string;provider?:string}}>('/api/v1/publishing-calendar',async(request,reply)=>{
    const session=await authenticated(request,reply);if(!session)return;
    const {brand_id,from,to,timezone,provider}=request.query;
    if(typeof brand_id!=='string'||typeof from!=='string'||typeof to!=='string'||(timezone!==undefined&&typeof timezone!=='string')||(provider!==undefined&&typeof provider!=='string'))throw new DomainError(422,'calendar_query_invalid','Pilih brand dan rentang kalender.');
    return {calendar:await publishingCalendar.read(principal(session),{brand_id,from,to,timezone,provider})};
  });

  await registerF2Routes(app,{pool:options.pool,authenticate:authenticated,principal,storageRoot:options.storageRoot??resolve('.local/media')});
  await registerF3Routes(app,{pool:options.pool,authenticate:authenticated,principal});
  await registerF3ARoutes(app,{pool:options.pool,authenticate:authenticated,principal,origin,storageRoot:options.storageRoot??resolve('.local/media'),stagingRoot:options.stagingRoot});
  await registerF4Routes(app,{pool:options.pool,origin,vault:options.providerVault,oauth:options.threadsOAuth,authenticate:authenticated,principal});
  await registerInstagramRoutes(app,{pool:options.pool,vault:options.providerVault,oauth:options.instagramOAuth,automaticScheduling:options.automaticScheduling,publishingEnabled:options.instagramPublishingEnabled,authenticate:authenticated,principal});
  await registerFacebookRoutes(app,{pool:options.pool,vault:options.providerVault,oauth:options.facebookOAuth,authenticate:authenticated,principal});
  await registerFacebookPublishing(app,{pool:options.pool,enabled:Boolean(options.facebookPublishingEnabled),authenticate:authenticated,principal});
  const threadsMedia=new ThreadsMediaService(options.pool,options.storageRoot??resolve('.local/media'));
  if(options.threadsPublishingEnabled)registerThreadsMediaFetch(app,new ThreadsMediaFetchService(options.pool,threadsMedia,new SchedulerService(options.pool,{mode:'live',enabled:true,threadsMedia,automaticScheduling:options.automaticScheduling}),origin,true));
  const igImages=new InstagramImageService(options.pool,options.storageRoot??resolve('.local/media'));
  const igScheduler=new SchedulerService(options.pool,{mode:'live',provider:'instagram',enabled:Boolean(options.instagramPublishingEnabled),instagramImages:igImages,automaticScheduling:options.automaticScheduling,instagramAppId:options.instagramOAuth?.clientId});
  const igMedia=options.instagramMediaFetch??(options.instagramPublishingEnabled?new InstagramMediaFetchService(options.pool,igImages,igScheduler,origin,true):undefined);
  if(igMedia)registerInstagramMediaFetch(app,igMedia);
  await registerInstagramPublishing(app,{pool:options.pool,vault:options.providerVault,oauth:options.instagramOAuth,enabled:Boolean(options.instagramPublishingEnabled),automaticScheduling:options.automaticScheduling,origin,storageRoot:options.storageRoot??resolve('.local/media'),client:options.instagramPublishingClient,authenticate:authenticated,principal});
  await registerThreadsPublishing(app,{pool:options.pool,vault:options.providerVault,oauth:options.threadsOAuth,enabled:Boolean(options.threadsPublishingEnabled),automaticScheduling:options.automaticScheduling,storageRoot:options.storageRoot??resolve('.local/media'),authenticate:authenticated,principal});

  registerInvitationRoutes(app,{auth,service:invitations,origin,authenticate:authenticated});

  app.get('/api/v1/auth/csrf', async (request, reply) => {
    const session = await auth.session(request);
    return { csrfToken: await auth.csrf(request, reply, session) };
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    const session = await auth.session(request);
    if (!auth.validCsrf(request, session)) {
      return problem(reply, 403, 'csrf_invalid', 'Sesi formulir berubah. Muat ulang halaman dan coba lagi.');
    }
    const body = request.body as Record<string, unknown> | null;
    if (!body || Array.isArray(body) || typeof body !== 'object'
      || Object.keys(body).some((key) => !['email', 'password','totp'].includes(key))
      || typeof body.email !== 'string' || body.email.length > 254
      || typeof body.password !== 'string' || body.password.length > 128
      || body.totp!==undefined&&(typeof body.totp!=='string'||!/^\d{6}$/.test(body.totp))) {
      return problem(reply, 400, 'payload_invalid', 'Isi email dan password yang valid.');
    }
    const result = await auth.login(request, reply, body.email.trim().toLowerCase(), body.password,body.totp as string|undefined);
    if (result === 'limited') {
      reply.header('Retry-After', '900');
      return problem(reply, 429, 'operator_rate_limit', 'Terlalu banyak percobaan masuk. Coba lagi dalam 15 menit.');
    }
    if (result === 'invalid') return problem(reply, 401, 'invalid_credentials', 'Email, password atau kode autentikator tidak sesuai.');
    return { ok: true, csrfToken: result };
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    const session = await authenticated(request, reply);
    if (!session) return;
    await auth.logout(reply, session);
    return { ok: true };
  });

  app.get('/api/v1/me', async (request, reply) => {
    const session = await authenticated(request, reply);
    if (!session) return;
    return {
      user: { id: session.userId, email: session.email },
      workspace: { id: session.workspaceId, name: session.workspaceName, timezone: session.timezone },
      csrfToken: await auth.csrf(request, reply, session), publishingPaused: true,
      canInvite:await invitations.isAdministrator(principal(session)),
    };
  });

  app.get<{ Querystring: { include_archived?: string } }>('/api/v1/brands', async (request, reply) => {
    const session = await authenticated(request, reply);
    if (!session) return;
    return { brands: await brands.list(principal(session), request.query.include_archived === 'true') };
  });

  app.post('/api/v1/brands', async (request, reply) => {
    const session = await authenticated(request, reply);
    if (!session) return;
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string') return problem(reply, 400, 'idempotency_key_required', 'Kunci penyimpanan belum tersedia. Coba lagi.');
    const brand = await brands.create(principal(session), request.body, key);
    return reply.code(201).send({ brand });
  });

  app.get<{ Params: { id: string } }>('/api/v1/brands/:id', async (request, reply) => {
    const session = await authenticated(request, reply);
    if (!session) return;
    return { brand: await brands.get(principal(session), request.params.id) };
  });

  app.patch<{ Params: { id: string } }>('/api/v1/brands/:id', async (request, reply) => {
    const session = await authenticated(request, reply);
    if (!session) return;
    return { brand: await brands.update(principal(session), request.params.id, request.body) };
  });

  app.get<{Querystring:{brand_id?:string;days?:string}}>('/api/v1/dashboard/overview',async(request,reply)=>{
    const session=await authenticated(request,reply);if(!session)return;
    return {overview:await dashboard.overview(principal(session),request.query.brand_id,request.query.days===undefined?30:Number(request.query.days))};
  });
  app.get<{Querystring:{brand_id?:string}}>('/api/v1/dashboard',async(request,reply)=>{
    const session=await authenticated(request,reply);if(!session)return;
    return {summary:await dashboard.summary(principal(session),request.query.brand_id)};
  });
  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/api/v1/public/info',async()=>({information:options.publicInformation??null}));

  if (options.staticRoot) {
    await app.register(staticPlugin, { root: options.staticRoot, wildcard: false, index: false });
    const publicRoutes = ['/', '/login', '/invite', '/features', '/help', '/privacy', '/terms', '/data-deletion', '/contact'];
    const privateRoutes = ['/app', '/app/overview', '/app/brands', '/app/brands/manage', '/app/accounts', '/app/accounts/instagram', '/app/accounts/facebook', '/app/instagram', '/app/threads', '/app/threads/guide', '/app/calendar', '/app/calendar/list', '/app/content', '/app/media', '/app/publications', '/app/automation', '/app/operations', '/app/settings'];
    for (const path of [...publicRoutes, ...privateRoutes]) {
      app.get(path, async (_request, reply) => reply.type('text/html').sendFile('index.html'));
    }
    for(const provider of ['threads','instagram','facebook']){
      for(const tail of ['', '/list','/content','/content/new','/settings','/settings/controls','/settings/publishing',...(provider==='threads'?['/settings/guide']:[])]){
        const path=`/app/${provider}${tail}`;if(!privateRoutes.includes(path))app.get(path,async(_request,reply)=>reply.type('text/html').sendFile('index.html'));
      }
      app.get(`/app/${provider}/content/:id`,async(_request,reply)=>reply.type('text/html').sendFile('index.html'));
    }
    app.get('/app/brands/:id', async (_request, reply) => reply.type('text/html').sendFile('index.html'));
    app.get('/app/brands/:id/profile', async (_request, reply) => reply.type('text/html').sendFile('index.html'));
    app.get('/app/content/:id', async (_request, reply) => reply.type('text/html').sendFile('index.html'));
    app.get('/app/publications/:id', async (_request, reply) => reply.type('text/html').sendFile('index.html'));
  }

  app.setNotFoundHandler((_request, reply) => problem(reply, 404, 'not_found', 'Halaman atau resource tidak ditemukan.'));
  return app;
}
