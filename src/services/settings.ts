import { z } from 'zod';
import type { Q } from '../db';
import type { TimingSettings } from '../domain/rules';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const SettingsSchema = z.object({
  sendMode: z.enum(['off', 'approval', 'live']),
  windowStart: hhmm,
  windowEnd: hhmm,
  cadenceTime: hhmm,
  spreadMinutes: z.number().int().min(0).max(240),
  firstFlowDelaySeconds: z.number().int().min(0).max(3600),
  firstFlowMaxAgeMinutes: z.number().int().min(1).max(240),
  hotWindowMinutes: z.number().int().min(10).max(1440),
  activeConversationMinutes: z.number().int().min(5).max(1440),
  minGapHours: z.number().min(0).max(72),
  conversaStallHours: z.number().min(1).max(240),
  autoReactivation: z.boolean(),
  reactivationAfterDays: z.number().int().min(1).max(120),
  reactivationBatchMax: z.number().int().min(1).max(500),
  aiModelFast: z.string().min(3),
  aiModelReply: z.string().min(3),
  aiGate: z.boolean(),
  farewellEnabled: z.boolean(),
  farewellText: z.string().min(1).max(1000),
  supportAlertPhone: z.string().regex(/^(\d{12,15})?$/),
  dailyReportTime: hhmm,
  weeklyReportWeekday: z.number().int().min(1).max(7),
  weeklyReportTime: hhmm,
});

export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  sendMode: 'off',
  windowStart: '08:00',
  windowEnd: '23:59',
  cadenceTime: '10:00',
  spreadMinutes: 90,
  firstFlowDelaySeconds: 210,
  firstFlowMaxAgeMinutes: 15,
  hotWindowMinutes: 120,
  activeConversationMinutes: 60,
  minGapHours: 20,
  conversaStallHours: 24,
  autoReactivation: true,
  reactivationAfterDays: 5,
  reactivationBatchMax: 100,
  aiModelFast: 'google/gemini-3.5-flash-lite',
  aiModelReply: 'google/gemini-3.7-flash',
  aiGate: false,
  farewellEnabled: true,
  farewellText: 'Tudo bem, não vou mais te mandar mensagens por aqui. Se um dia quiser retomar, é só chamar. Um abraço!',
  supportAlertPhone: '',
  dailyReportTime: '21:30',
  weeklyReportWeekday: 5,
  weeklyReportTime: '12:00',
};

export async function loadSettings(db: Q): Promise<Settings> {
  const [row] = await db<{ value: Partial<Settings> }[]>`select value from settings where key = 'app'`;
  const merged = { ...DEFAULT_SETTINGS, ...(row?.value ?? {}) };
  const parsed = SettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

export async function saveSettings(db: Q, patch: Partial<Settings>, userId: string | null): Promise<Settings> {
  const current = await loadSettings(db);
  const next = SettingsSchema.parse({ ...current, ...patch });
  await db`
    insert into settings (key, value, updated_at, updated_by) values ('app', ${db.json(next as never)}, now(), ${userId})
    on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`;
  return next;
}

export function timing(s: Settings): TimingSettings {
  return {
    windowStart: s.windowStart,
    windowEnd: s.windowEnd,
    cadenceTime: s.cadenceTime,
    spreadMinutes: s.spreadMinutes,
    minGapHours: s.minGapHours,
  };
}
