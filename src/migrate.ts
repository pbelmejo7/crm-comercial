import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import postgres from 'postgres';
import { log } from './log';

const LOCK_ID = 727_001;

export async function migrate(url: string, dir = resolve('db/migrations')): Promise<string[]> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  const applied: string[] = [];
  try {
    await sql`select pg_advisory_lock(${LOCK_ID})`;
    await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
    const done = new Set((await sql<{ name: string }[]>`select name from schema_migrations`).map((r) => r.name));
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const text = readFileSync(join(dir, file), 'utf8');
      await sql.begin(async (tx) => {
        await tx.unsafe(text);
        await tx`insert into schema_migrations (name) values (${file})`;
      });
      applied.push(file);
      log.info('migração aplicada', { file });
    }
    await sql`select pg_advisory_unlock(${LOCK_ID})`;
  } finally {
    await sql.end({ timeout: 5 });
  }
  return applied;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    log.error('DATABASE_URL não definida');
    process.exit(1);
  }
  migrate(url)
    .then((applied) => {
      log.info('migrações em dia', { applied: applied.length });
      process.exit(0);
    })
    .catch((e) => {
      log.error('migração falhou', { error: e instanceof Error ? e.message : String(e) });
      process.exit(1);
    });
}
