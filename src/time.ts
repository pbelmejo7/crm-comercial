import { DateTime } from 'luxon';

export const TZ = 'America/Sao_Paulo';

export function local(d: Date): DateTime {
  return DateTime.fromJSDate(d, { zone: TZ });
}

/** Data local (Brasília) no formato yyyy-mm-dd. */
export function localDate(d: Date): string {
  return local(d).toISODate()!;
}

export function parseHHMM(hhmm: string): [number, number] {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) throw new Error(`horário inválido: ${hhmm}`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new Error(`horário inválido: ${hhmm}`);
  return [h, min];
}

/** Instante correspondente a uma data local + hora local. */
export function atLocal(isoDate: string, hhmm: string): Date {
  const [hour, minute] = parseHHMM(hhmm);
  return DateTime.fromISO(isoDate, { zone: TZ }).set({ hour, minute, second: 0, millisecond: 0 }).toJSDate();
}

export function addDays(isoDate: string, days: number): string {
  return DateTime.fromISO(isoDate, { zone: TZ }).plus({ days }).toISODate()!;
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round(
    DateTime.fromISO(toIso, { zone: TZ }).diff(DateTime.fromISO(fromIso, { zone: TZ }), 'days').days,
  );
}

export function minuteOfDay(d: Date): number {
  const l = local(d);
  return l.hour * 60 + l.minute;
}

export function formatLocal(d: Date, fmt = 'dd/MM HH:mm'): string {
  return local(d).toFormat(fmt);
}

export function weekdayOf(d: Date): number {
  return local(d).weekday;
}
