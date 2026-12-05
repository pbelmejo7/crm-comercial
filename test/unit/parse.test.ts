import { describe, expect, it } from 'vitest';
import { dedupeKey, parseWebhook } from '../../src/evolution/parse';

const upsert = (data: object, event = 'messages.upsert') => ({ event, instance: 'lucena-01', data, date_time: '2026-12-05T22:00:00.000Z' });

describe('parseWebhook', () => {
  it('texto recebido do lead', () => {
    const [ev] = parseWebhook(
      upsert({
        key: { remoteJid: '5519987294070@s.whatsapp.net', fromMe: false, id: '3EB0A1' },
        pushName: 'Ana',
        message: { conversation: 'oi, vi a live' },
        messageType: 'conversation',
        messageTimestamp: 1796500000,
      }),
    );
    expect(ev).toMatchObject({
      kind: 'message',
      instance: 'lucena-01',
      fromMe: false,
      viaApi: false,
      waId: '3EB0A1',
      phone: '5519987294070',
      lid: null,
      pushName: 'Ana',
      type: 'text',
      text: 'oi, vi a live',
    });
    expect(ev && 'timestamp' in ev && ev.timestamp.toISOString()).toBe(new Date(1796500000 * 1000).toISOString());
  });

  it('contato só por LID usa o número do campo Alt', () => {
    const [ev] = parseWebhook(
      upsert({
        key: { remoteJid: '190283746521@lid', remoteJidAlt: '5511999990000@s.whatsapp.net', fromMe: false, id: 'X1' },
        message: { extendedTextMessage: { text: 'quanto custa?' } },
        messageTimestamp: 1796500000,
      }),
    );
    expect(ev).toMatchObject({ phone: '5511999990000', lid: '190283746521@lid', text: 'quanto custa?' });
  });

  it('áudio com base64 e duração', () => {
    const [ev] = parseWebhook(
      upsert({
        key: { remoteJid: '5519987294070@s.whatsapp.net', fromMe: false, id: 'A1' },
        message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 12, ptt: true }, base64: 'T2dnUw==' },
        messageTimestamp: 1796500000,
      }),
    );
    expect(ev).toMatchObject({ type: 'audio', base64: 'T2dnUw==', seconds: 12, mime: 'audio/ogg; codecs=opus' });
  });

  it('mensagem digitada no celular (fromMe) e enviada pela API', () => {
    const phone = parseWebhook(
      upsert({ key: { remoteJid: '5519987294070@s.whatsapp.net', fromMe: true, id: 'P1' }, message: { conversation: 'oi!' }, messageTimestamp: 1 }),
    )[0];
    const api = parseWebhook(
      upsert({ key: { remoteJid: '5519987294070@s.whatsapp.net', fromMe: true, id: 'P2' }, message: { conversation: 'oi!' }, messageTimestamp: 1 }, 'send.message'),
    )[0];
    expect(phone).toMatchObject({ fromMe: true, viaApi: false, pushName: null });
    expect(api).toMatchObject({ fromMe: true, viaApi: true });
    expect(dedupeKey(phone!)).not.toBe(dedupeKey(api!));
  });

  it('ignora grupo, status e reação', () => {
    expect(parseWebhook(upsert({ key: { remoteJid: '1203@g.us', id: 'G' }, message: { conversation: 'x' } }))).toEqual([]);
    expect(parseWebhook(upsert({ key: { remoteJid: 'status@broadcast', id: 'S' }, message: { conversation: 'x' } }))).toEqual([]);
    expect(
      parseWebhook(upsert({ key: { remoteJid: '5519987294070@s.whatsapp.net', id: 'R' }, message: { reactionMessage: { text: '👍' } } })),
    ).toEqual([]);
  });

  it('mensagem temporária é desembrulhada', () => {
    const [ev] = parseWebhook(
      upsert({
        key: { remoteJid: '5519987294070@s.whatsapp.net', id: 'E1' },
        message: { ephemeralMessage: { message: { extendedTextMessage: { text: 'sumindo' } } } },
        messageTimestamp: 1,
      }),
    );
    expect(ev).toMatchObject({ type: 'text', text: 'sumindo' });
  });

  it('status de entrega e leitura', () => {
    const evs = parseWebhook({ event: 'messages.update', instance: 'lucena-01', data: { keyId: 'P2', remoteJid: 'x', fromMe: true, status: 'READ' } });
    expect(evs).toEqual([{ kind: 'status', instance: 'lucena-01', waId: 'P2', status: 'read' }]);
  });

  it('conexão e QR', () => {
    expect(
      parseWebhook({ event: 'connection.update', instance: 'lucena-01', data: { instance: 'lucena-01', state: 'close', statusReason: 401 } }),
    ).toEqual([{ kind: 'connection', instance: 'lucena-01', state: 'close', reason: '401', ownerPhone: null }]);
    expect(
      parseWebhook({ event: 'connection.update', instance: 'lucena-01', data: { state: 'open', wuid: '5519987294070@s.whatsapp.net' } })[0],
    ).toMatchObject({ state: 'open', ownerPhone: '5519987294070' });
    expect(
      parseWebhook({ event: 'QRCODE_UPDATED', instance: 'lucena-01', data: { qrcode: { base64: 'data:image/png;base64,AAA', pairingCode: null } } }),
    ).toEqual([{ kind: 'qrcode', instance: 'lucena-01', qr: 'data:image/png;base64,AAA', pairingCode: null }]);
  });
});
