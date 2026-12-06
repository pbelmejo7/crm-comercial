const PLACEHOLDER = /\[([A-ZÀ-ÖØ-Ý0-9][A-ZÀ-ÖØ-Ý0-9 ]*)\]/g;

/** Variáveis preenchidas pelo sistema; as demais são "variáveis da semana", por expert. */
export const AUTO_VARIABLES = ['NOME', 'LINK'] as const;

export function placeholdersIn(text: string): string[] {
  const keys = new Set<string>();
  for (const m of text.matchAll(PLACEHOLDER)) keys.add(m[1]!);
  return [...keys];
}

export interface Rendered {
  text: string;
  missing: string[];
}

export function renderTemplate(text: string, vars: Record<string, string | null | undefined>): Rendered {
  const missing = new Set<string>();
  let out = text;
  if (!vars.NOME?.trim()) {
    out = out.replace(/\[NOME\],?\s*/g, '').replace(/,\s*\[NOME\]/g, '');
    out = out.replace(/(^|[.!?]\s+|\n\s*)([a-zà-ÿ])/g, (_m, pre: string, ch: string) => pre + ch.toUpperCase());
  }
  out = out.replace(PLACEHOLDER, (whole, key: string) => {
    const v = vars[key]?.trim();
    if (v) return v;
    missing.add(key);
    return whole;
  });
  return { text: out, missing: [...missing] };
}

const TITLES = new Set(['dr', 'dra', 'sr', 'sra', 'prof', 'profa']);

/** Primeiro nome apresentável a partir do nome salvo ou do nome do perfil do WhatsApp. */
export function firstName(raw: string | null | undefined): string {
  if (!raw) return '';
  for (const token of raw.split(/\s+/)) {
    const clean = token.replace(/[^\p{L}'-]/gu, '');
    if (clean.length < 2 || TITLES.has(clean.toLowerCase())) continue;
    return clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
  }
  return '';
}
