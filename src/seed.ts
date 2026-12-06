import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Db } from './db';
import { AUTO_VARIABLES, placeholdersIn } from './domain/template';
import { oggDurationSeconds, storeMedia } from './services/media';
import { DEFAULT_SETTINGS } from './services/settings';

/** Carga inicial idempotente: experts, configurações, números da equipe, áudios, fluxos das copies e variáveis. */
const SeedSchema = z.object({
  experts: z.array(z.object({ id: z.string(), name: z.string(), salesUrl: z.string().url() })),
  teamNumbers: z.array(z.object({ phone: z.string().regex(/^\d{12,15}$/), label: z.string() })),
  variables: z.record(z.string(), z.record(z.string(), z.string())),
  flows: z.array(
    z.object({
      code: z.string().regex(/^\d{2}$/),
      name: z.string(),
      usage: z.string(),
      recurring: z.boolean(),
      needsReview: z.boolean().optional(),
      steps: z.array(
        z.union([
          z.object({ kind: z.literal('text'), body: z.string().min(1), delaySeconds: z.number().int() }),
          z.object({ kind: z.literal('audio'), audio: z.string(), delaySeconds: z.number().int() }),
        ]),
      ),
    }),
  ),
});

export async function seed(db: Db, dir: string, log: (msg: string) => void = console.log) {
  const data = SeedSchema.parse(JSON.parse(readFileSync(join(dir, 'copies.json'), 'utf8')));
  await db`insert into settings (key, value) values ('app', ${db.json(DEFAULT_SETTINGS as never)}) on conflict (key) do nothing`;
  for (const t of data.teamNumbers) await db`insert into team_numbers (phone, label) values (${t.phone}, ${t.label}) on conflict (phone) do nothing`;

  for (const e of data.experts) {
    await db`insert into experts (id, name, sales_url) values (${e.id}, ${e.name}, ${e.salesUrl}) on conflict (id) do nothing`;

    const audioDir = join(dir, 'audios', e.id);
    const audioIds = new Map<string, string>();
    if (existsSync(audioDir)) {
      for (const file of readdirSync(audioDir).filter((f) => /\.(opus|ogg|mp3|m4a)$/i.test(f)).sort()) {
        const name = file.replace(/\.[^.]+$/, '');
        const buf = readFileSync(join(audioDir, file));
        const mime = /\.mp3$/i.test(file) ? 'audio/mpeg' : /\.m4a$/i.test(file) ? 'audio/mp4' : 'audio/ogg';
        const mediaId = await storeMedia(db, buf, mime, file);
        await db`
          insert into library_audios (expert_id, name, media_id, duration_seconds)
          values (${e.id}, ${name}, ${mediaId}, ${oggDurationSeconds(buf)}) on conflict (expert_id, name) do nothing`;
        const [row] = await db<{ id: string }[]>`select id from library_audios where expert_id = ${e.id} and name = ${name}`;
        audioIds.set(name, row!.id);
      }
    }

    let created = 0;
    for (const f of data.flows) {
      await db.begin(async (tx) => {
        const [flow] = await tx<{ id: string }[]>`
          insert into flows (expert_id, code, name, usage, recurring, needs_review)
          values (${e.id}, ${f.code}, ${f.name}, ${f.usage}, ${f.recurring}, ${f.needsReview ?? false})
          on conflict (expert_id, code) do nothing returning id`;
        if (!flow) return;
        let pos = 1;
        for (const s of f.steps) {
          if (s.kind === 'text') {
            await tx`insert into flow_steps (flow_id, position, kind, body, delay_seconds) values (${flow.id}, ${pos++}, 'text', ${s.body}, ${s.delaySeconds})`;
          } else {
            const audioId = audioIds.get(s.audio);
            if (!audioId) throw new Error(`áudio ${s.audio} não encontrado para ${e.id}`);
            await tx`insert into flow_steps (flow_id, position, kind, audio_id, delay_seconds) values (${flow.id}, ${pos++}, 'audio', ${audioId}, ${s.delaySeconds})`;
          }
        }
        created++;
      });
    }

    const keys = new Set<string>();
    for (const f of data.flows) for (const s of f.steps) if (s.kind === 'text') placeholdersIn(s.body).forEach((k) => keys.add(k));
    for (const key of keys) {
      if ((AUTO_VARIABLES as readonly string[]).includes(key)) continue;
      const value = data.variables[e.id]?.[key] ?? '';
      await db`insert into variables (expert_id, key, value) values (${e.id}, ${key}, ${value}) on conflict (expert_id, key) do nothing`;
    }
    log(`${e.name}: ${audioIds.size} áudios na biblioteca, ${created} fluxos novos`);
  }
}
