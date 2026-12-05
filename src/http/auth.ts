import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { newToken, sha256 } from '../crypto';
import type { Db } from '../db';

export const COOKIE = 'crm_session';
const TTL_DAYS = 30;

export type Role = 'admin' | 'dono' | 'comercial' | 'suporte';

export interface SessionUser {
  id: string;
  username: string;
  name: string;
  role: Role;
  expert_id: string | null;
  must_change_password: boolean;
}

export type AppEnv = { Variables: { user: SessionUser } };

export async function createSession(db: Db, userId: string): Promise<string> {
  const token = newToken();
  await db`
    insert into sessions (token_hash, user_id, expires_at)
    values (${sha256(token)}, ${userId}, now() + make_interval(days => ${TTL_DAYS}))`;
  await db`update users set last_login_at = now() where id = ${userId}`;
  return token;
}

export function setSessionCookie(c: Context, token: string, secure: boolean) {
  setCookie(c, COOKIE, token, { httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: TTL_DAYS * 86_400 });
}

export function clearSessionCookie(c: Context) {
  deleteCookie(c, COOKIE, { path: '/' });
}

export function requireAuth(db: Db): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = getCookie(c, COOKIE);
    if (!token) return c.json({ error: 'não autenticado' }, 401);
    const [user] = await db<(SessionUser & { expires_at: Date })[]>`
      select u.id, u.username, u.name, u.role, u.expert_id, u.must_change_password, s.expires_at
      from sessions s join users u on u.id = s.user_id
      where s.token_hash = ${sha256(token)} and s.expires_at > now() and u.active`;
    if (!user) return c.json({ error: 'sessão expirada' }, 401);
    if (user.expires_at.getTime() - Date.now() < (TTL_DAYS - 1) * 86_400_000) {
      await db`update sessions set expires_at = now() + make_interval(days => ${TTL_DAYS}) where token_hash = ${sha256(token)}`;
    }
    c.set('user', user);
    await next();
  };
}

export function requireRole(...roles: Role[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!roles.includes(c.get('user').role)) return c.json({ error: 'sem permissão' }, 403);
    await next();
  };
}

const attempts = new Map<string, { count: number; until: number }>();

/** No máximo 8 tentativas de login por IP+usuário a cada 10 minutos. */
export function loginAllowed(key: string): boolean {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || a.until < now) return true;
  return a.count < 8;
}

export function loginFailed(key: string) {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || a.until < now) attempts.set(key, { count: 1, until: now + 10 * 60_000 });
  else a.count++;
}

export function loginSucceeded(key: string) {
  attempts.delete(key);
}
