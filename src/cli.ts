import { appendFileSync, chmodSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig } from './config';
import { generatePassword, hashPassword } from './crypto';
import { createDb } from './db';
import { EvolutionClient } from './evolution/client';
import { webhookUrl } from './http/routes/admin';
import { seed } from './seed';

function args(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        out[a.slice(2)] = next;
        i++;
      } else out[a.slice(2)] = 'true';
    }
  }
  return out;
}

function need(a: Record<string, string>, key: string): string {
  const v = a[key];
  if (!v) throw new Error(`faltou --${key}`);
  return v;
}

function writeSecretLine(out: string, line: string) {
  appendFileSync(out, `${line}\n`, { mode: 0o600 });
  try {
    chmodSync(out, 0o600);
  } catch {
    // Windows não tem permissão POSIX
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const a = args(rest);
  const config = loadConfig();
  const db = createDb(config.DATABASE_URL, 2);
  try {
    switch (cmd) {
      case 'seed':
        await seed(db, resolve(a.dir ?? 'seed'));
        break;
      case 'create-user': {
        const username = need(a, 'username').toLowerCase();
        const role = need(a, 'role');
        if (!['admin', 'dono', 'comercial', 'suporte'].includes(role)) throw new Error('papel inválido');
        const out = need(a, 'out');
        const password = generatePassword();
        const rows = await db`
          insert into users (username, name, role, expert_id, password_hash, must_change_password)
          values (${username}, ${a.name ?? username}, ${role}, ${a.expert ?? null}, ${await hashPassword(password)}, true)
          on conflict (username) do nothing returning id`;
        if (!rows.length) {
          console.log(`${username}: já existe (nada mudou)`);
          break;
        }
        writeSecretLine(out, `${username}\t${password}`);
        console.log(`${username}: criado (senha provisória gravada no arquivo)`);
        break;
      }
      case 'reset-password': {
        const username = need(a, 'username').toLowerCase();
        const out = need(a, 'out');
        const password = generatePassword();
        const rows = await db`
          update users set password_hash = ${await hashPassword(password)}, must_change_password = true where username = ${username} returning id`;
        if (!rows.length) throw new Error('usuário não encontrado');
        await db`delete from sessions where user_id = ${rows[0]!.id}`;
        writeSecretLine(out, `${username}\t${password}`);
        console.log(`${username}: senha provisória nova gravada no arquivo`);
        break;
      }
      case 'create-instance': {
        const id = need(a, 'id');
        const expert = need(a, 'expert');
        const label = need(a, 'label');
        const [exists] = await db`select 1 from instances where id = ${id}`;
        if (exists) {
          console.log(`${id}: já existe`);
          break;
        }
        const evo = new EvolutionClient(config.EVOLUTION_URL, config.EVOLUTION_API_KEY);
        const res = await evo.createInstance(id, webhookUrl(config));
        await db`
          insert into instances (id, expert_id, label, status, qr_code, pairing_code, qr_updated_at)
          values (${id}, ${expert}, ${label}, 'connecting', ${res.qr}, ${res.pairingCode}, now())`;
        console.log(`${id}: criado na Evolution; leia o QR na tela Chips`);
        break;
      }
      default:
        console.log('comandos: seed [--dir seed] | create-user --username --name --role [--expert] --out | reset-password --username --out | create-instance --id --expert --label');
        process.exitCode = 1;
    }
  } finally {
    await db.end({ timeout: 5 });
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
