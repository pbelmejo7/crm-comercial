import { decryptSecret, encryptSecret } from '../crypto';
import type { Q } from '../db';

export const SECRET_NAMES = ['openrouter_api_key', 'telegram_bot_token', 'telegram_chat_id'] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

export async function getSecret(db: Q, appSecret: string, name: SecretName): Promise<string | null> {
  const [row] = await db<{ ciphertext: string }[]>`select ciphertext from secrets where name = ${name}`;
  if (!row) return null;
  try {
    return decryptSecret(row.ciphertext, appSecret);
  } catch {
    return null;
  }
}

export async function setSecret(db: Q, appSecret: string, name: SecretName, value: string | null, userId: string | null) {
  if (!value) {
    await db`delete from secrets where name = ${name}`;
    return;
  }
  const hint = value.length > 8 ? `…${value.slice(-4)}` : '…';
  await db`
    insert into secrets (name, ciphertext, hint, updated_at, updated_by) values (${name}, ${encryptSecret(value, appSecret)}, ${hint}, now(), ${userId})
    on conflict (name) do update set ciphertext = excluded.ciphertext, hint = excluded.hint, updated_at = now(), updated_by = excluded.updated_by`;
}

export async function secretHints(db: Q): Promise<Record<string, { hint: string | null; updatedAt: Date }>> {
  const rows = await db<{ name: string; hint: string | null; updated_at: Date }[]>`select name, hint, updated_at from secrets`;
  return Object.fromEntries(rows.map((r) => [r.name, { hint: r.hint, updatedAt: r.updated_at }]));
}
