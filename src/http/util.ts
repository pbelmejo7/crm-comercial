import type { Context } from 'hono';
import type { z } from 'zod';
import type { Db } from '../db';

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 502,
    message: string,
  ) {
    super(message);
  }
}

export async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError(400, 'corpo da requisição inválido');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new HttpError(422, parsed.error.issues.map((i) => `${i.path.join('.') || 'campo'}: ${i.message}`).join('; '));
  return parsed.data;
}

export function expertParam(c: Context): string {
  const e = c.req.query('expert');
  return e && /^[a-z0-9_-]{2,30}$/.test(e) ? e : 'all';
}

/** Fragmento "and expert_id = ..." (vazio para todos). */
export function byExpert(db: Db, expert: string, column = 'expert_id') {
  return expert === 'all' ? db`` : db`and ${db(column)} = ${expert}`;
}
