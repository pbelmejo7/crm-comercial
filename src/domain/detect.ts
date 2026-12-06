/** Sinais lidos do texto do lead sem IA. A IA (quando ligada) complementa: aqui ficam só os casos claros. */

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const OPT_OUT_WHOLE = new Set([
  'parar',
  'pare',
  'para',
  'sair',
  'stop',
  'chega',
  'cancelar',
  'remover',
  'descadastrar',
  'desinscrever',
  'nao quero',
  'nao quero mais',
  'nao quero nada',
  'nao tenho interesse',
  'nao tenho mais interesse',
  'sem interesse',
  'nao me interessa',
  'me tira',
  'me tire',
  'me remove',
  'me remova',
  'quero sair',
]);

const OPT_OUT_ANYWHERE = [
  /\b(para|pare|parar|parem|paren) de (me )?(mandar|enviar|chamar|encher|mandarem|ficar mandando)\b/,
  /\bnao (me )?(mande|mandem|manda|envie|enviem|chame|chamem|procure|procurem|incomode|incomodem) mais\b/,
  /\bnao quero (mais )?(receber|mensagem|mensagens|contato|ser incomodad)/,
  /\b(tira|tire|tirem|remove|remova|removam|exclui|exclua|excluam|apaga|apague) (o )?(meu )?(numero|contato)? ?(da|dessa|desta|da sua|de sua) (lista|base)\b/,
  /\bnao tenho (mais )?(nenhum )?interesse\b/,
  /\bquero sair (da|dessa|desta) lista\b/,
  /\bvou (te )?(bloquear|denunciar)\b/,
  /\bdescadastr/,
  /\bspam\b/,
];

const SUPPORT = [
  /\bsou (aluno|aluna)\b/,
  /\bja sou (aluno|aluna|cliente)\b/,
  /\bestorno\b/,
  /\breembolso\b/,
  /\bchargeback\b/,
  /\bnao consigo (entrar|acessar|logar|fazer login|abrir a plataforma|abrir o curso)\b/,
  /\bsenha\b/,
  /\barea (de|dos) membros\b/,
  /\bmeu acesso\b/,
  /\bnao recebi (o |meu )?(acesso|login|email|e mail)\b/,
  /\bcancelar (a |minha )?(compra|assinatura|matricula)\b/,
];

const PURCHASE = [/\b(ja )?comprei\b/, /\b(ja )?paguei\b/, /\bfiz (o )?pagamento\b/, /\bfiz (a )?compra\b/, /\bacabei de (comprar|pagar)\b/];
const PURCHASE_NEGATED = /\bnao (\w+ )?(comprei|paguei|fiz (o |a )?(pagamento|compra))\b|\bainda nao\b/;

const NUNCA_VENDEU = [/\bnunca vendi\b/, /\bnunca fiz (nenhuma |uma )?venda\b/, /\bnao sei vender\b/, /\biniciante\b/, /\bdo zero\b/, /\bcomecando agora\b/];
const JA_VENDE = [/\bja vendo\b/, /\bja vendi\b/, /\btenho (uma )?loja\b/, /\bvendo na (shopee|internet|amazon|mercado livre)\b/, /\bja tenho vendas\b/, /\bja faco vendas\b/];

export interface Signals {
  optOut: boolean;
  support: boolean;
  purchase: boolean;
  profile: 'nunca_vendeu' | 'ja_vende' | null;
}

export function detect(text: string | null | undefined): Signals {
  if (!text) return { optOut: false, support: false, purchase: false, profile: null };
  const t = normalize(text);
  const optOut = OPT_OUT_WHOLE.has(t) || OPT_OUT_ANYWHERE.some((re) => re.test(t));
  const support = SUPPORT.some((re) => re.test(t));
  const purchase = !PURCHASE_NEGATED.test(t) && PURCHASE.some((re) => re.test(t));
  const profile = NUNCA_VENDEU.some((re) => re.test(t)) ? 'nunca_vendeu' : JA_VENDE.some((re) => re.test(t)) ? 'ja_vende' : null;
  return { optOut, support, purchase, profile };
}
