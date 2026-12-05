const TZ = 'America/Sao_Paulo';

const timeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit' });
const fullFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const weekdayFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, weekday: 'short' });
const dateKeyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

export const dateKey = (d: Date) => dateKeyFmt.format(d);

export function time(iso: string | null | undefined): string {
  return iso ? timeFmt.format(new Date(iso)) : '';
}

export function dateTime(iso: string | null | undefined): string {
  return iso ? fullFmt.format(new Date(iso)) : '—';
}

/** "14:32" hoje, "ontem", "seg", "03/12". */
export function shortWhen(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const today = dateKey(new Date());
  const key = dateKey(d);
  if (key === today) return timeFmt.format(d);
  const y = new Date();
  y.setDate(y.getDate() - 1);
  if (key === dateKey(y)) return 'ontem';
  if (Date.now() - d.getTime() < 6 * 86_400_000) return weekdayFmt.format(d).replace('.', '');
  return dayFmt.format(d);
}

/** "há 5 min", "em 2 h". */
export function relative(iso: string | null | undefined): string {
  if (!iso) return '';
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60_000);
  const label = m < 1 ? 'agora' : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
  if (label === 'agora') return label;
  return diff < 0 ? `há ${label}` : `em ${label}`;
}

export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const key = dateKey(d);
  if (key === dateKey(new Date())) return 'Hoje';
  const y = new Date();
  y.setDate(y.getDate() - 1);
  if (key === dateKey(y)) return 'Ontem';
  return new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, weekday: 'long', day: '2-digit', month: 'long' }).format(d);
}

export const num = (n: number) => n.toLocaleString('pt-BR');

export function initials(name: string): string {
  const parts = name.replace(/[^\p{L}\s]/gu, '').trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
}

export const ESTAGIO_LABEL: Record<string, string> = {
  E1: 'E1 · não respondeu',
  E2: 'E2 · respondeu e sumiu',
  E3: 'E3 · em conversa',
  E4: 'E4 · objeção',
};

export const PROFILE_LABEL: Record<string, string> = { nunca_vendeu: 'nunca vendeu', ja_vende: 'já vende' };
