import { describe, expect, it } from 'vitest';
import { detect } from '../../src/domain/detect';

describe('opt-out', () => {
  it.each(['Parar', 'PARE!', 'não quero', 'Não tenho interesse', 'para de me mandar mensagem', 'Não me mande mais nada', 'me tira dessa lista', 'quero sair', 'vou te bloquear', 'Sair.'])(
    '"%s" é opt-out',
    (text) => expect(detect(text).optOut).toBe(true),
  );

  it.each(['Não quero perder a live!', 'não', 'Não, obrigado', 'Vai ter live hoje?', 'para quando é a próxima live?', 'oi', 'Quanto custa?'])(
    '"%s" não é opt-out',
    (text) => expect(detect(text).optOut).toBe(false),
  );
});

describe('suporte e compra', () => {
  it.each(['já sou aluno e não consigo entrar', 'Quero reembolso', 'esqueci minha senha', 'não recebi o acesso', 'Sou aluna do Shop Center'])(
    '"%s" é suporte',
    (text) => expect(detect(text).support).toBe(true),
  );

  it.each(['comprei!', 'Já paguei', 'acabei de comprar', 'fiz o pagamento agora'])('"%s" é compra declarada', (text) =>
    expect(detect(text).purchase).toBe(true),
  );

  it.each(['ainda não comprei', 'não paguei ainda', 'se eu comprar hoje ganho o bônus?'])('"%s" não é compra', (text) =>
    expect(detect(text).purchase).toBe(false),
  );
});

describe('perfil', () => {
  it('nunca vendeu', () => expect(detect('Nunca vendi nada na internet').profile).toBe('nunca_vendeu'));
  it('já vende', () => expect(detect('já vendo na Shopee faz 3 meses').profile).toBe('ja_vende'));
  it('sem sinal', () => expect(detect('oi, tudo bem?').profile).toBeNull());
});
