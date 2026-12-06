import { describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/crypto';
import { createApp } from '../../src/http/app';
import { inbound, leadByPhone, setupEnv, TEST_CONFIG, type TestEnv } from './helpers';

async function loginAs(env: TestEnv, role: string, mustChange = false) {
  await env.db`
    insert into users (username, name, role, password_hash, must_change_password)
    values (${role}, ${role}, ${role}, ${await hashPassword('senha-de-teste-123')}, ${mustChange})`;
  const app = createApp(env.ctx);
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: role, password: 'senha-de-teste-123' }),
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
  const call = (path: string, init: RequestInit = {}) =>
    app.request(path, { ...init, headers: { cookie, 'content-type': 'application/json', ...(init.headers ?? {}) } });
  return { app, call };
}

describe('API', () => {
  it('sem sessão: 401; senha errada: 401', async () => {
    const env = await setupEnv();
    const app = createApp(env.ctx);
    expect((await app.request('/api/meta')).status).toBe(401);
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'ninguem', password: 'x' }),
    });
    expect(res.status).toBe(401);
  });

  it('senha provisória obriga a troca antes de usar o resto', async () => {
    const env = await setupEnv();
    const { call } = await loginAs(env, 'comercial', true);
    const blocked = await call('/api/meta');
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { code: string }).code).toBe('must_change_password');
    const changed = await call('/api/auth/password', { method: 'POST', body: JSON.stringify({ current: 'senha-de-teste-123', next: 'uma-senha-nova-forte' }) });
    expect(changed.status).toBe(200);
    expect((await call('/api/meta')).status).toBe(200);
  });

  it('quadro, conversa e ações do lead', async () => {
    const env = await setupEnv();
    const { app, call } = await loginAs(env, 'admin');
    const hook = await app.request(`/webhooks/evolution/${TEST_CONFIG.WEBHOOK_SECRET}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(inbound('5511955554444', 'oi', env.clock.now)),
    });
    expect(hook.status).toBe(200);
    const lead = (await leadByPhone(env.db, '5511955554444'))!;

    const board = (await (await call('/api/board?board=entrada&expert=caua')).json()) as { columns: { stage: string; count: number }[] };
    expect(board.columns.find((c) => c.stage === 'novo')?.count).toBe(1);

    const msgs = (await (await call(`/api/leads/${lead.id}/messages`)).json()) as { messages: { body: string; direction: string }[] };
    expect(msgs.messages).toMatchObject([{ body: 'oi', direction: 'in' }]);

    const sent = await call(`/api/leads/${lead.id}/messages`, { method: 'POST', body: JSON.stringify({ text: 'Oi! Tudo bem?' }) });
    expect(sent.status).toBe(200);
    expect(env.evo.sent.at(-1)).toMatchObject({ kind: 'text', text: 'Oi! Tudo bem?', number: '5511955554444' });

    const took = await call(`/api/leads/${lead.id}/action`, { method: 'POST', body: JSON.stringify({ action: 'pegar' }) });
    expect(took.status).toBe(200);
    expect((await leadByPhone(env.db, '5511955554444'))!.stage).toBe('cibelly');
  });

  it('webhook com segredo errado é recusado', async () => {
    const env = await setupEnv();
    const app = createApp(env.ctx);
    const res = await app.request('/webhooks/evolution/errado', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(401);
  });

  it('requisição de outro site é barrada', async () => {
    const env = await setupEnv();
    const { call } = await loginAs(env, 'admin');
    const res = await call('/api/settings', { method: 'PATCH', body: JSON.stringify({ sendMode: 'live' }), headers: { origin: 'https://evil.example', host: 'crm.local' } });
    expect(res.status).toBe(403);
  });

  it('comercial não muda configurações', async () => {
    const env = await setupEnv();
    const { call } = await loginAs(env, 'comercial');
    const res = await call('/api/settings', { method: 'PATCH', body: JSON.stringify({ sendMode: 'live' }) });
    expect(res.status).toBe(403);
  });
});
