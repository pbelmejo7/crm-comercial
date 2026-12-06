import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import type { TestProject } from 'vitest/node';
import { migrate } from '../../src/migrate';

const PORT = 54341;

// Binários direto do pacote da plataforma, sem importar o `embedded-postgres`: ele registra um hook
// que chama process.exit(0) no beforeExit e apagaria o código de falha do Vitest.
const PLATFORMS: Record<string, string> = { win32: 'windows', linux: 'linux', darwin: 'darwin' };
const PACKAGE = `@embedded-postgres/${PLATFORMS[process.platform]}-${process.arch}`;

function run(bin: string, args: string[]) {
  // Com stdio em pipe o execFileSync não volta: o postgres filho herda o pipe e o mantém aberto.
  execFileSync(bin, args, { stdio: 'ignore' });
}

export default async function setup(project: TestProject) {
  const { pg_ctl, initdb } = (await import(PACKAGE)) as { pg_ctl: string; initdb: string };

  const base = mkdtempSync(path.join(tmpdir(), 'crm-comercial-pg-'));
  const dataDir = path.join(base, 'data');
  const pw = path.join(base, 'pw');
  writeFileSync(pw, 'postgres\n');

  run(initdb, ['-D', dataDir, '-U', 'postgres', '--auth=password', `--pwfile=${pw}`, '--encoding=UTF8', '--locale=C']);
  run(pg_ctl, ['-D', dataDir, '-o', `-p ${PORT}`, '-w', '-l', path.join(base, 'server.log'), 'start']);

  const admin = postgres(`postgres://postgres:postgres@localhost:${PORT}/postgres`, { max: 1, onnotice: () => {} });
  await admin.unsafe('create database crm_test');
  await admin.end();

  const url = `postgres://postgres:postgres@localhost:${PORT}/crm_test`;
  await migrate(url, path.resolve('db/migrations'));
  project.provide('dbUrl', url);

  return async () => {
    run(pg_ctl, ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
    rmSync(base, { recursive: true, force: true });
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    dbUrl: string;
  }
}
