export class EvolutionError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
  }
}

export interface SentMessage {
  waId: string;
  timestamp: Date;
  raw: unknown;
}

export const WEBHOOK_EVENTS = ['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'SEND_MESSAGE', 'CONNECTION_UPDATE', 'QRCODE_UPDATED'];

export interface EvolutionApi {
  createInstance(name: string, webhookUrl: string): Promise<{ qr: string | null; pairingCode: string | null }>;
  setWebhook(name: string, webhookUrl: string): Promise<void>;
  connect(name: string, number?: string): Promise<{ qr: string | null; pairingCode: string | null }>;
  connectionState(name: string): Promise<string>;
  fetchInstances(): Promise<{ name: string; connectionStatus: string; ownerJid: string | null; profileName: string | null }[]>;
  logout(name: string): Promise<void>;
  deleteInstance(name: string): Promise<void>;
  sendText(name: string, number: string, text: string, delayMs: number): Promise<SentMessage>;
  sendAudio(name: string, number: string, base64: string, delayMs: number): Promise<SentMessage>;
  markRead(name: string, remoteJid: string, ids: string[]): Promise<void>;
  mediaBase64(name: string, waId: string): Promise<{ base64: string; mimetype: string } | null>;
}

function sentFrom(raw: unknown): SentMessage {
  const r = raw as { key?: { id?: string }; messageTimestamp?: number | string };
  const waId = r?.key?.id;
  if (!waId) throw new EvolutionError('Evolution não devolveu o id da mensagem', 502, JSON.stringify(raw).slice(0, 500));
  const ts = Number(r.messageTimestamp);
  return { waId, timestamp: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date(), raw };
}

export class EvolutionClient implements EvolutionApi {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly timeoutMs = 60_000,
  ) {}

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}${path}`, {
      method,
      headers: { apikey: this.apiKey, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) throw new EvolutionError(`Evolution ${method} ${path} → ${res.status}`, res.status, text.slice(0, 1000));
    return (text ? JSON.parse(text) : null) as T;
  }

  private webhookConfig(url: string) {
    return { enabled: true, url, byEvents: false, base64: true, events: WEBHOOK_EVENTS };
  }

  async createInstance(name: string, webhookUrl: string) {
    const r = await this.req<{ qrcode?: { base64?: string; pairingCode?: string } }>('POST', '/instance/create', {
      instanceName: name,
      integration: 'WHATSAPP-BAILEYS',
      qrcode: true,
      groupsIgnore: true,
      alwaysOnline: false,
      readMessages: false,
      readStatus: false,
      syncFullHistory: false,
      rejectCall: false,
      webhook: this.webhookConfig(webhookUrl),
    });
    return { qr: r?.qrcode?.base64 ?? null, pairingCode: r?.qrcode?.pairingCode ?? null };
  }

  async setWebhook(name: string, webhookUrl: string) {
    await this.req('POST', `/webhook/set/${encodeURIComponent(name)}`, { webhook: this.webhookConfig(webhookUrl) });
  }

  async connect(name: string, number?: string) {
    const q = number ? `?number=${encodeURIComponent(number)}` : '';
    const r = await this.req<{ base64?: string; pairingCode?: string }>('GET', `/instance/connect/${encodeURIComponent(name)}${q}`);
    return { qr: r?.base64 ?? null, pairingCode: r?.pairingCode ?? null };
  }

  async connectionState(name: string) {
    const r = await this.req<{ instance?: { state?: string } }>('GET', `/instance/connectionState/${encodeURIComponent(name)}`);
    return r?.instance?.state ?? 'close';
  }

  async fetchInstances() {
    const r = await this.req<{ name?: string; connectionStatus?: string; ownerJid?: string; profileName?: string }[]>('GET', '/instance/fetchInstances');
    return (r ?? []).map((i) => ({
      name: i.name ?? '',
      connectionStatus: i.connectionStatus ?? 'close',
      ownerJid: i.ownerJid ?? null,
      profileName: i.profileName ?? null,
    }));
  }

  async logout(name: string) {
    await this.req('DELETE', `/instance/logout/${encodeURIComponent(name)}`);
  }

  async deleteInstance(name: string) {
    await this.req('DELETE', `/instance/delete/${encodeURIComponent(name)}`);
  }

  async sendText(name: string, number: string, text: string, delayMs: number) {
    return sentFrom(
      await this.req('POST', `/message/sendText/${encodeURIComponent(name)}`, { number, text, delay: delayMs, linkPreview: true }),
    );
  }

  async sendAudio(name: string, number: string, base64: string, delayMs: number) {
    return sentFrom(
      await this.req('POST', `/message/sendWhatsAppAudio/${encodeURIComponent(name)}`, { number, audio: base64, delay: delayMs, encoding: true }),
    );
  }

  async markRead(name: string, remoteJid: string, ids: string[]) {
    if (!ids.length) return;
    await this.req('POST', `/chat/markMessageAsRead/${encodeURIComponent(name)}`, {
      readMessages: ids.map((id) => ({ remoteJid, fromMe: false, id })),
    });
  }

  async mediaBase64(name: string, waId: string) {
    const r = await this.req<{ base64?: string; mimetype?: string }>('POST', `/chat/getBase64FromMediaMessage/${encodeURIComponent(name)}`, {
      message: { key: { id: waId } },
      convertToMp4: false,
    });
    return r?.base64 ? { base64: r.base64, mimetype: r.mimetype ?? 'application/octet-stream' } : null;
  }
}
