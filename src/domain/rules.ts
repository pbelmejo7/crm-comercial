import { addDays, atLocal, localDate, minuteOfDay, parseHHMM } from '../time';
import type { Stage } from './stages';

export type Track = 'cadencia' | 'reativacao' | 'nutricao';
export type TouchKey = 'd0' | 'd1' | 'd2' | 'd3' | 'd5' | 'd7' | 'r1' | 'r2' | 'r3' | 'r_fim' | 'n1' | 'n2' | 'n3' | 'n4';

/** Dia de cada toque, contado da âncora da trilha (D0 da cadência, dia 0 do lote, início da nutrição). */
export const TRACKS: Record<Track, readonly { key: TouchKey; day: number }[]> = {
  cadencia: [
    { key: 'd0', day: 0 },
    { key: 'd1', day: 1 },
    { key: 'd2', day: 2 },
    { key: 'd3', day: 3 },
    { key: 'd5', day: 5 },
    { key: 'd7', day: 7 },
  ],
  reativacao: [
    { key: 'r1', day: 0 },
    { key: 'r2', day: 3 },
    { key: 'r3', day: 7 },
    { key: 'r_fim', day: 10 },
  ],
  nutricao: [
    { key: 'n1', day: 7 },
    { key: 'n2', day: 14 },
    { key: 'n3', day: 21 },
    { key: 'n4', day: 28 },
  ],
};

export const FIRST_FLOW_CODE = '00';

export function stageForTouch(track: Track, key: TouchKey): Stage {
  return track === 'nutricao' ? 'nutricao' : (key as Stage);
}

export function touchAt(track: Track, step: number): { key: TouchKey; day: number } | undefined {
  return TRACKS[track][step];
}

export interface FlowChoice {
  profile: 'nunca_vendeu' | 'ja_vende' | null;
  variant: 'A' | 'B' | 'C' | null;
}

/** Qual fluxo sai em cada toque (mapa das copies: D0, D1-A/B, D2, D3, D5, D7, R1-A/B/C, R2, R3, N1). */
export function flowCodeForTouch(key: TouchKey, lead: FlowChoice): string | null {
  switch (key) {
    case 'd0':
      return '01';
    case 'd1':
      return lead.profile === 'ja_vende' ? '03' : '02';
    case 'd2':
      return '04';
    case 'd3':
      return '05';
    case 'd5':
      return '06';
    case 'd7':
      return '07';
    case 'r1':
      return lead.variant === 'B' ? '01' : lead.variant === 'C' ? '09' : '08';
    case 'r2':
      return '09';
    case 'r3':
      return '10';
    case 'r_fim':
      return '07';
    case 'n1':
      return '01';
    default:
      return null;
  }
}

export interface Position {
  step: number;
  key: TouchKey;
  dueDate: string;
}

export interface Resolution {
  position: Position | null;
  skipped: TouchKey[];
}

/** Próximo toque ainda válido a partir do passo atual. Toque de dia que já passou é pulado sem enviar. */
export function resolvePosition(track: Track, anchor: string, step: number, now: Date): Resolution {
  const today = localDate(now);
  const touches = TRACKS[track];
  const skipped: TouchKey[] = [];
  for (let i = Math.max(0, step); i < touches.length; i++) {
    const t = touches[i]!;
    const dueDate = addDays(anchor, t.day);
    if (dueDate < today) {
      skipped.push(t.key);
      continue;
    }
    return { position: { step: i, key: t.key, dueDate }, skipped };
  }
  return { position: null, skipped };
}

export interface TimingSettings {
  windowStart: string;
  windowEnd: string;
  cadenceTime: string;
  spreadMinutes: number;
  minGapHours: number;
}

/** Quando o toque pode sair: hora da cadência + espalhamento do lead, e nunca antes de minGapHours depois da última mensagem enviada. */
export function touchTime(dueDate: string, s: TimingSettings, jitterMin: number, lastOutboundAt: Date | null): Date {
  const base = new Date(atLocal(dueDate, s.cadenceTime).getTime() + jitterMin * 60_000);
  if (!lastOutboundAt) return base;
  const afterGap = new Date(lastOutboundAt.getTime() + s.minGapHours * 3_600_000);
  return afterGap > base ? afterGap : base;
}

export function inWindow(d: Date, s: { windowStart: string; windowEnd: string }): boolean {
  const m = minuteOfDay(d);
  const [sh, sm] = parseHHMM(s.windowStart);
  const [eh, em] = parseHHMM(s.windowEnd);
  return m >= sh * 60 + sm && m <= eh * 60 + em;
}

export function gapOk(lastOutboundAt: Date | null, now: Date, minGapHours: number): boolean {
  return !lastOutboundAt || now.getTime() - lastOutboundAt.getTime() >= minGapHours * 3_600_000;
}

/** Espalhamento estável por lead (0..spread minutos), para não disparar todo mundo às 10h em ponto. */
export function jitterFor(id: string, spreadMinutes: number): number {
  if (spreadMinutes <= 0) return 0;
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % (spreadMinutes + 1);
}

/** D0 é o dia seguinte à chegada. */
export function d0AnchorFor(arrival: Date): string {
  return addDays(localDate(arrival), 1);
}

/** Âncora que coloca o D2 (Preço) hoje, para objeção. */
export function objectionAnchor(today: string): string {
  return addDays(today, -2);
}

export const CADENCE_D2_STEP = 2;

export interface TriageInput {
  inboundCount: number;
  lastInboundAt: Date | null;
  now: Date;
  activeMinutes: number;
}

/** Triagem ao fim das 2h: E1 nunca respondeu, E2 respondeu e sumiu; quem ainda conversa vai para Conversa ativa. */
export function triage(input: TriageInput): { estagio: 'E1' | 'E2'; conversa: boolean } {
  const estagio = input.inboundCount > 1 ? 'E2' : 'E1';
  const conversa =
    input.inboundCount > 1 &&
    input.lastInboundAt !== null &&
    input.now.getTime() - input.lastInboundAt.getTime() < input.activeMinutes * 60_000;
  return { estagio, conversa };
}

export function trackEndStage(track: Track): { stage: Stage; nextTrack: Track | null } {
  if (track === 'reativacao') return { stage: 'nutricao', nextTrack: 'nutricao' };
  return { stage: 'encerrado', nextTrack: null };
}
