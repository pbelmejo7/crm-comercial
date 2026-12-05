import { describe, expect, it } from 'vitest';
import { firstName, placeholdersIn, renderTemplate } from '../../src/domain/template';

describe('renderTemplate', () => {
  it('preenche as variáveis', () => {
    expect(renderTemplate('[NOME], hoje às [HORÁRIO] eu vou vender na Shopee ao vivo.', { NOME: 'Ana', 'HORÁRIO': '20h' })).toEqual({
      text: 'Ana, hoje às 20h eu vou vender na Shopee ao vivo.',
      missing: [],
    });
  });

  it('sem nome, tira o vocativo e corrige a maiúscula', () => {
    expect(renderTemplate('[NOME], essa é minha última mensagem.', {}).text).toBe('Essa é minha última mensagem.');
    expect(renderTemplate('[NOME], o [ALUNO] nunca tinha vendido.', { ALUNO: 'Felipe' }).text).toBe('O Felipe nunca tinha vendido.');
  });

  it('aponta o que falta e não inventa valor', () => {
    const r = renderTemplate('Até [DATA E HORA] leva [BÔNUS DA SEMANA]. [LINK]', { LINK: 'https://shopcenter.cloud', 'DATA E HORA': ' ' });
    expect(r.missing.sort()).toEqual(['BÔNUS DA SEMANA', 'DATA E HORA']);
    expect(r.text).toContain('[BÔNUS DA SEMANA]');
  });
});

describe('placeholdersIn', () => {
  it('acha variáveis com acento e espaço', () => {
    expect(placeholdersIn('[NOME], essa semana o [ALUNO] [RESULTADO REAL DA SEMANA]. Link: [LINK DA LIVE] [BÔNUS DA SEMANA] [NOME]')).toEqual([
      'NOME',
      'ALUNO',
      'RESULTADO REAL DA SEMANA',
      'LINK DA LIVE',
      'BÔNUS DA SEMANA',
    ]);
  });
});

describe('firstName', () => {
  it.each([
    ['~ana CLARA ♡', 'Ana'],
    ['Dr. João Silva', 'João'],
    ['😀', ''],
    [null, ''],
    ['MARIA', 'Maria'],
  ])('%s → %s', (raw, expected) => expect(firstName(raw)).toBe(expected));
});
