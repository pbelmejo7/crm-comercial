import { createHash } from 'node:crypto';
import type { Q } from '../db';

export const MAX_MEDIA_BYTES = 16 * 1024 * 1024;

export async function storeMedia(db: Q, data: Buffer, mime: string, filename: string | null = null): Promise<string> {
  const sha = createHash('sha256').update(data).digest('hex');
  const [row] = await db<{ id: string }[]>`
    insert into media (sha256, mime, size, filename, data)
    values (${sha}, ${mime}, ${data.length}, ${filename}, ${data})
    on conflict (sha256) do update set sha256 = excluded.sha256
    returning id`;
  return row!.id;
}

export async function getMedia(db: Q, id: string): Promise<{ mime: string; data: Buffer; filename: string | null; size: number } | null> {
  const [row] = await db<{ mime: string; data: Buffer; filename: string | null; size: number }[]>`
    select mime, data, filename, size from media where id = ${id}`;
  return row ?? null;
}

/** Duração de um arquivo Ogg (Opus ou Vorbis) pela posição do último page; null se não for Ogg. */
export function oggDurationSeconds(buf: Buffer): number | null {
  if (buf.length < 64 || buf.toString('latin1', 0, 4) !== 'OggS') return null;
  const head = buf.subarray(0, Math.min(buf.length, 512));
  let rate: number | null = null;
  const opus = head.indexOf('OpusHead', 0, 'latin1');
  if (opus >= 0) rate = 48_000;
  else {
    const vorbis = head.indexOf('\x01vorbis', 0, 'latin1');
    if (vorbis >= 0 && vorbis + 16 <= head.length) rate = head.readUInt32LE(vorbis + 12);
  }
  if (!rate) return null;
  const last = buf.lastIndexOf('OggS', buf.length - 27, 'latin1');
  if (last < 0) return null;
  const granule = Number(buf.readBigInt64LE(last + 6));
  const preSkip = opus >= 0 && opus + 12 <= head.length ? head.readUInt16LE(opus + 10) : 0;
  const seconds = (granule - preSkip) / rate;
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 10) / 10 : null;
}
