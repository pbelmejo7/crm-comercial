import { resolve } from 'node:path';
import { inject } from 'vitest';
import type { Config } from '../../src/config';
import { createDb, type Db } from '../../src/db';
import type { EvolutionApi, SentMessage } from '../../src/evolution/client';
import { seed } from '../../src/seed';
import { saveSettings, type Settings } from '../../src/services/settings';
import type { Ctx, LeadRow } from '../../src/services/types';
import { addDays, atLocal, localDate } from '../../src/time';

export interface Sent {
  instance: string;
  number: string;
  kind: 'text' | 'audio';
  text: string | null;
  at: Date;
}

/** Evolution falsa: guarda o que "saiu" e devolve ids como a real. */
export class FakeEvolution implements EvolutionApi {
  sent: Sent[] = [];
  private n = 0;
  constructor(private readonly clock: () => Date) {}
  private ack(): SentMessage {
    return { waId: `OUT${++this.n}`, timestamp: this.clock(), raw: {} };
  }
  async createInstance() {
    return { qr: 'data:image/png;base64,QR', pairingCode: null };
  }
  async setWebhook() {}
  async connect() {
    return { qr: 'data:image/png;base64,QR', pairingCode: null };
  }
  async connectionState() {
    return 'open';
  }
  async fetchInstances() {
    return [{ name: 'caua-01', connectionStatus: 'open', ownerJid: '5511900000001@s.whatsapp.net', profileName: 'Cauã' }];
  }
  async logout() {}
  async deleteInstance() {}
  async sendText(instance: string, number: string, text: string) {
    this.sent.push({ instance, number, kind: 'text', text, at: this.clock() });
    return this.ack();
  }
  async sendAudio(instance: string, number: string) {
    this.sent.push({ instance, number, kind: 'audio', text: null, at: this.clock() });
    return this.ack();
  }
  async markRead() {}
  async mediaBase64() {
    return null;
  }
}

export const TEST_CONFIG: Config = {
  NODE_ENV: 'test',
  DATABASE_URL: '',
  PORT: 0,
  APP_SECRET: 'x'.repeat(40),
  EVOLUTION_URL: 'http://evolution:8080',
  EVOLUTION_API_KEY: 'k'.repeat(20),
  WEBHOOK_SECRET: 'w'.repeat(24),
  CRM_INTERNAL_URL: 'http://server:3000',
  PUBLIC_URL: '',
  WEB_DIST: 'web/dist-inexistente',
  COOKIE_SECURE: false,
  OPENROUTER_API_KEY: undefined,
  APPLYFY_TOKEN: undefined,
};

export interface TestEnv {
  ctx: Ctx;
  db: Db;
  evo: FakeEvolution;
  clock: { now: Date; set(d: Date): void; advance(ms: number): void };
}

let shared: Db | null = null;

export function testDb(): Db {
  shared ??= createDb(inject('dbUrl'), 5);
  return shared;
}

/** Amanhã às 14h (horário de Brasília): sempre no futuro em relação ao relógio real do banco. */
export function baseTime(): Date {
  return atLocal(addDays(localDate(new Date()), 1), '14:00');
}

export async function resetDb(db: Db) {
  const tables = await db<{ tablename: string }[]>`
    select tablename from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations'`;
  await db.unsafe(`truncate ${tables.map((t) => `"${t.tablename}"`).join(', ')} restart identity cascade`);
}

export async function setupEnv(settings: Partial<Settings> = {}): Promise<TestEnv> {
  const db = testDb();
  await resetDb(db);
  await seed(db, resolve('seed'), () => {});
  await db`update flows set needs_review = false`;
  await saveSettings(db, { sendMode: 'live', ...settings }, null);
  await db`
    insert into instances (id, expert_id, label, phone, status, sending_enabled, min_gap_seconds)
    values ('caua-01', 'caua', 'Cauã 01', '5511900000001', 'open', true, 0)`;
  const clock = {
    now: baseTime(),
    set(d: Date) {
      this.now = d;
    },
    advance(ms: number) {
      this.now = new Date(this.now.getTime() + ms);
    },
  };
  const evo = new FakeEvolution(() => clock.now);
  const ctx: Ctx = { db, evo, config: TEST_CONFIG, now: () => clock.now };
  return { ctx, db, evo, clock };
}

let seq = 0;

export function inbound(phone: string, text: string, at: Date, opts: { pushName?: string; fromMe?: boolean; instance?: string } = {}) {
  return {
    event: 'messages.upsert',
    instance: opts.instance ?? 'caua-01',
    data: {
      key: { remoteJid: `${phone}@s.whatsapp.net`, fromMe: !!opts.fromMe, id: `IN${++seq}${Date.now()}` },
      pushName: opts.pushName ?? 'Maria Souza',
      message: { conversation: text },
      messageTimestamp: Math.floor(at.getTime() / 1000),
    },
  };
}

export async function leadByPhone(db: Db, phone: string): Promise<LeadRow | null> {
  const [l] = await db<LeadRow[]>`select * from leads where phone = ${phone}`;
  return l ?? null;
}
