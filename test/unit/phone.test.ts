import { describe, expect, it } from 'vitest';
import { brVariants, formatPhone, isIgnorableJid, normalizePhoneInput, phoneFromJid } from '../../src/domain/phone';

describe('telefone', () => {
  it('número digitado vira formato do WhatsApp', () => {
    expect(normalizePhoneInput('(98) 98523-4391')).toBe('5598985234391');
    expect(normalizePhoneInput('+55 19 98729-4070')).toBe('5519987294070');
    expect(normalizePhoneInput('123')).toBeNull();
  });

  it('nono dígito nos dois sentidos', () => {
    expect(brVariants('5598985234391')).toEqual(['5598985234391', '559885234391']);
    expect(brVariants('559885234391')).toEqual(['559885234391', '5598985234391']);
    expect(brVariants('551133334444')).toEqual(['551133334444']);
  });

  it('JID para telefone', () => {
    expect(phoneFromJid('5511999999999@s.whatsapp.net')).toBe('5511999999999');
    expect(phoneFromJid('5511999999999:12@s.whatsapp.net')).toBe('5511999999999');
    expect(phoneFromJid('190283746521@lid')).toBeNull();
  });

  it('ignora grupo, status e canal', () => {
    expect(isIgnorableJid('120363@g.us')).toBe(true);
    expect(isIgnorableJid('status@broadcast')).toBe(true);
    expect(isIgnorableJid('123@newsletter')).toBe(true);
    expect(isIgnorableJid('5511999999999@s.whatsapp.net')).toBe(false);
  });

  it('formata para a tela', () => {
    expect(formatPhone('5598985234391')).toBe('(98) 98523-4391');
  });
});
