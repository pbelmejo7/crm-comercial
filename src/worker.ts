import { loadConfig } from './config';
import { createDb, type Db } from './db';
import { EvolutionClient } from './evolution/client';
import { errMsg, log } from './log';
import { aiTick, transcribeTick } from './services/ai';
import { dispatcherTick, drainDispatcher, recoverOrphanRuns } from './services/dispatcher';
import { cleanupTick, healthTick } from './services/health';
import { processPendingEvents } from './services/inbound';
import { notifyTick } from './services/notify';
import { JOBS, type JobName } from './services/jobs';
import { reportsTick } from './services/reports';
import { autoReactivationTick, schedulerTick } from './services/scheduler';
import type { Ctx } from './services/types';

const LOCK_ID = 727_100;

const config = loadConfig();
const db = createDb(config.DATABASE_URL, 8);
const evo = new EvolutionClient(config.EVOLUTION_URL, config.EVOLUTION_API_KEY);
const ctx: Ctx = { db, evo, config, now: () => new Date() };

const TASKS: Record<JobName, () => Promise<unknown>> = {
  events: () => processPendingEvents(ctx),
  scheduler: () => schedulerTick(ctx),
  dispatcher: () => dispatcherTick(ctx, { background: true }),
  reactivation: () => autoReactivationTick(ctx),
  transcribe: () => transcribeTick(ctx),
  ai: () => aiTick(ctx),
  reports: () => reportsTick(ctx),
  health: () => healthTick(ctx),
  notify: () => notifyTick(ctx),
  cleanup: () => cleanupTick(ctx),
};

let stopping = false;
const running = new Set<Promise<void>>();
const timers = new Map<string, NodeJS.Timeout>();

async function record(job: string, ok: boolean, result: unknown, error: string | null) {
  await db`
    insert into worker_state (job, last_run_at, last_ok_at, last_error, last_result)
    values (${job}, now(), ${ok ? new Date() : null}, ${error}, ${result === undefined ? null : db.json(result as never)})
    on conflict (job) do update set
      last_run_at = now(),
      last_ok_at = case when ${ok} then now() else worker_state.last_ok_at end,
      last_error = excluded.last_error,
      last_result = case when ${ok} then excluded.last_result else worker_state.last_result end`.catch(
    (e) => log.error('falha ao gravar estado do worker', { job, error: errMsg(e) }),
  );
}

function schedule(job: JobName, delayMs: number) {
  if (stopping) return;
  timers.set(
    job,
    setTimeout(() => {
      const p = (async () => {
        try {
          const result = await TASKS[job]();
          await record(job, true, result, null);
        } catch (e) {
          log.error('tarefa falhou', { job, error: errMsg(e) });
          await record(job, false, undefined, errMsg(e));
        }
      })();
      running.add(p);
      void p.finally(() => {
        running.delete(p);
        schedule(job, JOBS[job].everySeconds * 1000);
      });
    }, delayMs),
  );
}

/** Só um worker trabalha por vez: segura um advisory lock numa conexão reservada enquanto estiver vivo. */
async function acquireLeadership(sql: Db): Promise<{ release: () => Promise<void> }> {
  const conn = await sql.reserve();
  for (;;) {
    const [row] = await conn<{ ok: boolean }[]>`select pg_try_advisory_lock(${LOCK_ID}) as ok`;
    if (row?.ok) {
      return {
        release: async () => {
          await conn`select pg_advisory_unlock(${LOCK_ID})`.catch(() => {});
          conn.release();
        },
      };
    }
    if (stopping) {
      conn.release();
      throw new Error('encerrando antes de assumir');
    }
    log.info('outro worker está ativo; esperando');
    await new Promise((r) => setTimeout(r, 10_000));
  }
}

async function main() {
  const leader = await acquireLeadership(db);
  const resumed = await recoverOrphanRuns(ctx);
  log.info('worker no ar', resumed ? { fluxosRetomados: resumed } : {});
  let i = 0;
  for (const job of Object.keys(JOBS) as JobName[]) schedule(job, 500 + i++ * 300);

  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info('encerrando worker', { signal });
    for (const t of timers.values()) clearTimeout(t);
    const until = Date.now() + 25_000;
    await drainDispatcher(20_000);
    const deadline = new Promise((r) => setTimeout(r, Math.max(0, until - Date.now())));
    await Promise.race([Promise.allSettled([...running]), deadline]);
    await leader.release();
    await db.end({ timeout: 5 });
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => {
  log.error('worker não iniciou', { error: errMsg(e) });
  process.exit(1);
});
