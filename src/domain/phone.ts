export function onlyDigits(s: string): string {
  return s.replace(/\D+/g, '');
}

export function jidUser(jid: string): string {
  return jid.split('@')[0]!.split(':')[0]!;
}

export function isPnJid(jid: string | null | undefined): jid is string {
  return !!jid && jid.endsWith('@s.whatsapp.net');
}

export function isLidJid(jid: string | null | undefined): jid is string {
  return !!jid && jid.endsWith('@lid');
}

/** Grupos, status, canais e listas de transmissão não viram lead. */
export function isIgnorableJid(jid: string): boolean {
  return jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter') || jid === 'status@broadcast';
}

export function phoneFromJid(jid: string | null | undefined): string | null {
  if (!isPnJid(jid)) return null;
  const d = onlyDigits(jidUser(jid));
  return d.length >= 8 && d.length <= 15 ? d : null;
}

/** Número digitado na tela ("(98) 98523-4391") para o formato do WhatsApp (5598985234391). */
export function normalizePhoneInput(raw: string): string | null {
  let d = onlyDigits(raw);
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return d.length >= 12 && d.length <= 15 ? d : null;
}

/** Celular brasileiro aparece com e sem o nono dígito no WhatsApp; compara pelas duas formas. */
export function brVariants(phone: string): string[] {
  const out = new Set([phone]);
  if (phone.startsWith('55')) {
    const ddd = phone.slice(2, 4);
    const sub = phone.slice(4);
    if (sub.length === 9 && sub.startsWith('9')) out.add(`55${ddd}${sub.slice(1)}`);
    if (sub.length === 8 && /^[6-9]/.test(sub)) out.add(`55${ddd}9${sub}`);
  }
  return [...out];
}

export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(phone);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : `+${phone}`;
}
