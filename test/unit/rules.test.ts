import { describe, expect, it } from 'vitest';
import {
  d0AnchorFor,
  flowCodeForTouch,
  gapOk,
  inWindow,
  jitterFor,
  objectionAnchor,
  resolvePosition,
  touchTime,
  triage,
  type TimingSettings,
} from '../../src/domain/rules';
import { atLocal, localDate } from '../../src/time';

const brt = (iso: string) => new Date(`${iso}-03:00`);

const timing: TimingSettings = { windowStart: '08:00', windowEnd: '23:59', cadenceTime: '10:00', spreadMinutes: 90, minGapHours: 20 };

describe('d0AnchorFor', () => {
  it('D0 é o dia seguinte à chegada, pelo horário de Brasília', () => {
    expect(d0AnchorFor(brt('2026-12-05T23:30:00'))).toBe('2026-12-06');
    expect(d0AnchorFor(new Date('2026-12-06T01:00:00Z'))).toBe('2026-12-06');
    expect(d0AnchorFor(brt('2026-12-06T00:10:00'))).toBe('2026-12-07');
  });
});

describe('resolvePosition', () => {
  it('fica no toque do dia', () => {
    expect(resolvePosition('cadencia', '2026-12-06', 0, brt('2026-12-06T12:00:00'))).toEqual({
      position: { step: 0, key: 'd0', dueDate: '2026-12-06' },
      skipped: [],
    });
  });

  it('pula toques de dias que já passaram, sem recuperar', () => {
    const r = resolvePosition('cadencia', '2026-12-06', 0, brt('2026-12-08T09:00:00'));
    expect(r.skipped).toEqual(['d0', 'd1']);
    expect(r.position).toEqual({ step: 2, key: 'd2', dueDate: '2026-12-08' });
  });

  it('D4 não existe: quem perdeu o D3 vai para o D5', () => {
    const r = resolvePosition('cadencia', '2026-12-06', 3, brt('2026-12-10T15:00:00'));
    expect(r.skipped).toEqual(['d3']);
    expect(r.position?.key).toBe('d5');
    expect(r.position?.dueDate).toBe('2026-12-11');
  });

  it('passou do D7: fim da trilha sem enviar nada', () => {
    const r = resolvePosition('cadencia', '2026-12-06', 0, brt('2026-12-14T10:00:00'));
    expect(r.position).toBeNull();
    expect(r.skipped).toHaveLength(6);
  });

  it('reativação: toques no dia 0, 3, 7 e 10 do lote', () => {
    expect(resolvePosition('reativacao', '2026-12-01', 1, brt('2026-12-04T08:00:00')).position).toEqual({
      step: 1,
      key: 'r2',
      dueDate: '2026-12-04',
    });
    expect(resolvePosition('reativacao', '2026-12-01', 3, brt('2026-12-11T08:00:00')).position?.dueDate).toBe('2026-12-11');
  });

  it('objeção recoloca a âncora para o D2 cair hoje', () => {
    const anchor = objectionAnchor('2026-12-10');
    expect(anchor).toBe('2026-12-08');
    expect(resolvePosition('cadencia', anchor, 2, brt('2026-12-10T16:00:00')).position?.key).toBe('d2');
  });
});

describe('touchTime', () => {
  it('hora da cadência + espalhamento', () => {
    expect(touchTime('2026-12-06', timing, 15, null)).toEqual(brt('2026-12-06T10:15:00'));
  });

  it('respeita 20h desde a última mensagem enviada', () => {
    expect(touchTime('2026-12-06', timing, 15, brt('2026-12-05T22:00:00'))).toEqual(brt('2026-12-06T18:00:00'));
  });
});

describe('janela de envio', () => {
  it('8h às 23h59 de Brasília', () => {
    expect(inWindow(brt('2026-12-06T07:59:00'), timing)).toBe(false);
    expect(inWindow(brt('2026-12-06T08:00:00'), timing)).toBe(true);
    expect(inWindow(brt('2026-12-06T23:59:30'), timing)).toBe(true);
    expect(inWindow(brt('2026-12-07T00:00:00'), timing)).toBe(false);
  });

  it('20h entre fluxos', () => {
    const now = brt('2026-12-06T18:00:00');
    expect(gapOk(null, now, 20)).toBe(true);
    expect(gapOk(brt('2026-12-05T22:00:01'), now, 20)).toBe(false);
    expect(gapOk(brt('2026-12-05T22:00:00'), now, 20)).toBe(true);
  });
});

describe('jitterFor', () => {
  it('é estável e fica dentro do intervalo', () => {
    const a = jitterFor('0b6f7c2a-1111-4c55-9b55-aaaaaaaaaaaa', 90);
    expect(a).toBe(jitterFor('0b6f7c2a-1111-4c55-9b55-aaaaaaaaaaaa', 90));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThanOrEqual(90);
    expect(jitterFor('x', 0)).toBe(0);
  });
});

describe('flowCodeForTouch', () => {
  it('mapa das copies', () => {
    const base = { profile: null, variant: null } as const;
    expect(flowCodeForTouch('d0', base)).toBe('01');
    expect(flowCodeForTouch('d1', base)).toBe('02');
    expect(flowCodeForTouch('d1', { ...base, profile: 'ja_vende' })).toBe('03');
    expect(flowCodeForTouch('d2', base)).toBe('04');
    expect(flowCodeForTouch('d5', base)).toBe('06');
    expect(flowCodeForTouch('d7', base)).toBe('07');
    expect(flowCodeForTouch('r1', { ...base, variant: 'A' })).toBe('08');
    expect(flowCodeForTouch('r1', { ...base, variant: 'B' })).toBe('01');
    expect(flowCodeForTouch('r1', { ...base, variant: 'C' })).toBe('09');
    expect(flowCodeForTouch('r2', base)).toBe('09');
    expect(flowCodeForTouch('r3', base)).toBe('10');
    expect(flowCodeForTouch('r_fim', base)).toBe('07');
    expect(flowCodeForTouch('n1', base)).toBe('01');
    expect(flowCodeForTouch('n2', base)).toBeNull();
  });
});

describe('triage', () => {
  const now = brt('2026-12-06T22:00:00');
  it('E1 quando só mandou a primeira mensagem', () => {
    expect(triage({ inboundCount: 1, lastInboundAt: brt('2026-12-06T20:00:00'), now, activeMinutes: 60 })).toEqual({ estagio: 'E1', conversa: false });
  });
  it('E2 quando respondeu e sumiu', () => {
    expect(triage({ inboundCount: 3, lastInboundAt: brt('2026-12-06T20:30:00'), now, activeMinutes: 60 })).toEqual({ estagio: 'E2', conversa: false });
  });
  it('quem ainda está conversando vai para Conversa ativa', () => {
    expect(triage({ inboundCount: 4, lastInboundAt: brt('2026-12-06T21:40:00'), now, activeMinutes: 60 })).toEqual({ estagio: 'E2', conversa: true });
  });
});

describe('time', () => {
  it('atLocal e localDate em Brasília', () => {
    expect(atLocal('2026-12-06', '10:00').toISOString()).toBe('2026-12-06T13:00:00.000Z');
    expect(localDate(new Date('2026-12-07T02:59:00Z'))).toBe('2026-12-06');
  });
});
