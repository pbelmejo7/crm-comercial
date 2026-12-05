import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { hashPassword, verifyPassword } from '../crypto';
import { errMsg, log } from '../log';
import { ingestWebhook, processEvent } from '../services/inbound';
import { getMedia } from '../services/media';
import type { Ctx } from '../services/types';
import {
  clearSessionCookie,
  COOKIE,
  createSession,
  loginAllowed,
  loginFailed,
  loginSucceeded,
  requireAuth,
  setSessionCookie,
  type AppEnv,
} from './auth';
import { adminRoutes } from './routes/admin';
import { flowRoutes } from './routes/flows';
import { leadRoutes } from './routes/leads';
import { reportRoutes } from './routes/reports';
import { HttpError, readBody } from './util';
import { getCookie } from 'hono/cookie';
import { sha256 } from '../crypto';

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function clientIp(c: { req: { header: (n: string) => string | undefined } }): string {
  return c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'local';
}

export function createApp(ctx: Ctx) {
  const db = ctx.db;
  const app = new Hono<AppEnv>();

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    log.error('erro na API', { path: c.req.path, method: c.req.method, error: errMsg(err) });
    return c.json({ error: 'erro interno, tente de novo' }, 500);
  });

  app.use('*', secureHeaders({ crossOriginResourcePolicy: 'same-origin', referrerPolicy: 'same-origin' }));

  app.get('/health', async (c) => {
    try {
      await db`select 1`;
      return c.json({ ok: true });
    } catch (e) {
      return c.json({ ok: false, error: errMsg(e) }, 503);
    }
  });

  // ---------- webhooks ----------

  app.post('/webhooks/evolution/:secret', bodyLimit({ maxSize: 40 * 1024 * 1024 }), async (c) => {
    if (!sameSecret(c.req.param('secret'), ctx.config.WEBHOOK_SECRET)) return c.json({ error: 'não autorizado' }, 401);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'json inválido' }, 400);
    }
    const ready = await ingestWebhook(ctx, body);
    for (const id of ready) await processEvent(ctx, id);
    return c.json({ ok: true, events: ready.length });
  });

  app.post('/webhooks/applyfy/:token', bodyLimit({ maxSize: 2 * 1024 * 1024 }), async (c) => {
    const token = ctx.config.APPLYFY_TOKEN;
    if (!token || !sameSecret(c.req.param('token'), token)) return c.json({ error: 'não encontrado' }, 404);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'json inválido' }, 400);
    }
    await db`insert into webhook_inbox (source, payload) values ('applyfy', ${db.json(body as never)})`;
    return c.json({ ok: true });
  });

  // ---------- API ----------

  const api = new Hono<AppEnv>();

  api.use('*', async (c, next) => {
    const method = c.req.method;
    if (method !== 'GET' && method !== 'HEAD') {
      const origin = c.req.header('origin');
      const host = c.req.header('x-forwarded-host') ?? c.req.header('host');
      if (origin && host) {
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          originHost = '';
        }
        if (originHost !== host) return c.json({ error: 'origem não permitida' }, 403);
      }
    }
    await next();
  });

  api.post('/auth/login', async (c) => {
    const body = await readBody(c, z.object({ username: z.string().trim().toLowerCase().min(1).max(60), password: z.string().min(1).max(200) }));
    const key = `${clientIp(c)}:${body.username}`;
    if (!loginAllowed(key)) throw new HttpError(401, 'muitas tentativas: espere 10 minutos');
    const [user] = await db<{ id: string; password_hash: string; active: boolean; must_change_password: boolean }[]>`
      select id, password_hash, active, must_change_password from users where username = ${body.username}`;
    const ok = !!user && user.active && (await verifyPassword(body.password, user.password_hash));
    if (!ok) {
      loginFailed(key);
      throw new HttpError(401, 'usuário ou senha incorretos');
    }
    loginSucceeded(key);
    const token = await createSession(db, user.id);
    setSessionCookie(c, token, ctx.config.COOKIE_SECURE);
    return c.json({ ok: true, mustChangePassword: user.must_change_password });
  });

  api.post('/auth/logout', async (c) => {
    const token = getCookie(c, COOKIE);
    if (token) await db`delete from sessions where token_hash = ${sha256(token)}`;
    clearSessionCookie(c);
    return c.json({ ok: true });
  });

  api.use('*', requireAuth(db));

  api.get('/auth/me', (c) => {
    const u = c.get('user');
    return c.json({ user: { id: u.id, username: u.username, name: u.name, role: u.role, expertId: u.expert_id, mustChangePassword: u.must_change_password } });
  });

  api.post('/auth/password', async (c) => {
    const body = await readBody(c, z.object({ current: z.string().min(1), next: z.string().min(10, 'a senha nova precisa de pelo menos 10 caracteres').max(200) }));
    const user = c.get('user');
    const [row] = await db<{ password_hash: string }[]>`select password_hash from users where id = ${user.id}`;
    if (!row || !(await verifyPassword(body.current, row.password_hash))) throw new HttpError(422, 'senha atual incorreta');
    if (body.current === body.next) throw new HttpError(422, 'a senha nova precisa ser diferente da atual');
    await db`update users set password_hash = ${await hashPassword(body.next)}, must_change_password = false where id = ${user.id}`;
    const token = getCookie(c, COOKIE);
    await db`delete from sessions where user_id = ${user.id} and token_hash <> ${sha256(token ?? '')}`;
    return c.json({ ok: true });
  });

  api.use('*', async (c, next) => {
    if (c.get('user').must_change_password) return c.json({ error: 'troque sua senha provisória antes de continuar', code: 'must_change_password' }, 403);
    await next();
  });

  api.get('/media/:id', async (c) => {
    const m = await getMedia(db, c.req.param('id'));
    if (!m) throw new HttpError(404, 'mídia não encontrada');
    return c.body(new Uint8Array(m.data), 200, {
      'content-type': m.mime,
      'content-length': String(m.size),
      'cache-control': 'private, max-age=86400, immutable',
    });
  });

  api.route('/', leadRoutes(ctx));
  api.route('/', flowRoutes(ctx));
  api.route('/', adminRoutes(ctx));
  api.route('/', reportRoutes(ctx));

  api.all('*', (c) => c.json({ error: 'rota não encontrada' }, 404));

  app.route('/api', api);

  // ---------- telas (SPA) ----------

  const dist = resolve(ctx.config.WEB_DIST);
  const indexPath = join(dist, 'index.html');
  app.use('/assets/*', serveStatic({ root: dist, onFound: (_p, c) => c.header('cache-control', 'public, max-age=31536000, immutable') }));
  app.use('*', serveStatic({ root: dist, index: '__none__' }));
  app.get('*', (c) => {
    if (!existsSync(indexPath)) return c.text('Telas ainda não compiladas (rode npm run build).', 503);
    c.header('cache-control', 'no-cache');
    return c.html(readFileSync(indexPath, 'utf8'));
  });

  return app;
}
