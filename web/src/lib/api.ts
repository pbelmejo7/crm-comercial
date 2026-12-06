export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

let clockOffset = 0;

/** Hora do servidor. O relógio do computador de quem usa pode estar adiantado ou atrasado. */
export const serverNow = () => Date.now() + clockOffset;

function syncClock(res: Response) {
  const t = Date.parse(res.headers.get('date') ?? '');
  // O cabeçalho Date vem truncado no segundo: +500 ms centraliza o erro.
  if (!Number.isNaN(t)) clockOffset = t + 500 - Date.now();
}

type Listener = (e: ApiError) => void;
const authListeners = new Set<Listener>();

/** A tela de login escuta 401 e a de troca de senha escuta 403 must_change_password. */
export function onAuthError(fn: Listener) {
  authListeners.add(fn);
  return () => {
    authListeners.delete(fn);
  };
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError(0, 'sem conexão com o servidor');
  }
  syncClock(res);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; code?: string };
    const err = new ApiError(res.status, d.error ?? `erro ${res.status}`, d.code);
    if (res.status === 401 || d.code === 'must_change_password') authListeners.forEach((l) => l(err));
    throw err;
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  del: <T>(path: string) => request<T>('DELETE', path),
  upload: <T>(path: string, form: FormData) => request<T>('POST', path, form),
};

export const mediaUrl = (id: string) => `/api/media/${id}`;

export type Role = 'admin' | 'dono' | 'comercial' | 'suporte';
export type SendMode = 'off' | 'approval' | 'live';

export interface Me {
  id: string;
  username: string;
  name: string;
  role: Role;
  expertId: string | null;
  mustChangePassword: boolean;
}

export interface Expert {
  id: string;
  name: string;
  salesUrl: string;
}

export interface Meta {
  user: Me;
  experts: Expert[];
  boards: Record<string, string>;
  stages: Record<string, { label: string; board: string }>;
  sendMode: SendMode;
}

export interface LeadCard {
  id: string;
  expertId: string;
  name: string;
  phone: string | null;
  phoneLabel: string;
  stage: string;
  stageChangedAt: string;
  estagio: string | null;
  profile: string | null;
  variant: string | null;
  source: string;
  nextTouchAt: string | null;
  hotUntil: string | null;
  hotAt: string | null;
  hotReason: string | null;
  aiPaused: boolean;
  lastMessageAt: string | null;
  lastMessageDir: 'in' | 'out' | null;
  lastMessagePreview: string | null;
  unread: number;
  assignedTo: string | null;
  createdAt: string;
}

export interface LeadDetail extends LeadCard {
  rawName: string | null;
  pushName: string | null;
  notes: string | null;
  track: string | null;
  trackAnchor: string | null;
  trackStep: number | null;
  resumeStage: string | null;
  firstInboundAt: string | null;
  lastOutboundAt: string | null;
  wonAt: string | null;
  optedOutAt: string | null;
  cibellyAt: string | null;
  instanceId: string | null;
  instanceLabel: string | null;
  assignedName: string | null;
}

export interface Run {
  id: string;
  leadId: string;
  leadName: string;
  leadPhone: string;
  expertId: string | null;
  flowId: string;
  flowCode: string | null;
  flowName: string | null;
  touch: string;
  touchLabel?: string;
  status: string;
  scheduledFor: string;
  stepsSent: number;
  skipReason: string | null;
  lastError: string | null;
  approvedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface LeadEvent {
  id: string;
  kind: string;
  from: string | null;
  to: string | null;
  detail: string | null;
  actor: string;
  at: string;
}

export interface Suggestion {
  id: string;
  text: string;
  createdAt: string;
}

export interface LeadFull {
  lead: LeadDetail;
  events: LeadEvent[];
  runs: Run[];
  suggestions: Suggestion[];
}

export interface Message {
  id: string;
  direction: 'in' | 'out';
  origin: string;
  type: string;
  body: string | null;
  transcript: string | null;
  transcriptStatus: string | null;
  mediaId: string | null;
  mediaMime: string | null;
  status: string;
  error: string | null;
  at: string;
  sentByName: string | null;
  runId: string | null;
}

export interface FlowSummary {
  id: string;
  expertId: string;
  code: string;
  name: string;
  usage: string;
  recurring: boolean;
  edition: number;
  active: boolean;
  needsReview: boolean;
  steps: number;
  audios: number;
  sent: number;
  updatedAt: string;
}

export interface FlowStep {
  id?: string;
  kind: 'text' | 'audio';
  body?: string | null;
  audioId?: string | null;
  delaySeconds: number;
}

export interface RenderedStep {
  position: number;
  kind: 'text' | 'audio';
  text: string | null;
  audioId: string | null;
  audioName: string | null;
  mediaId: string | null;
  delaySeconds: number;
}

export interface Audio {
  id: string;
  expertId: string;
  name: string;
  mediaId: string;
  seconds: number | null;
  usedIn: string[];
  createdAt: string;
}

export interface Instance {
  id: string;
  expertId: string;
  label: string;
  phone: string | null;
  phoneLabel: string;
  status: 'open' | 'connecting' | 'close';
  statusReason: string | null;
  statusChangedAt: string;
  qr: string | null;
  pairingCode: string | null;
  qrUpdatedAt: string | null;
  sendingEnabled: boolean;
  dailyCap: number;
  minGapSeconds: number;
  lastSendAt: string | null;
  sentToday: number;
}

export interface Settings {
  sendMode: SendMode;
  windowStart: string;
  windowEnd: string;
  cadenceTime: string;
  spreadMinutes: number;
  firstFlowDelaySeconds: number;
  firstFlowMaxAgeMinutes: number;
  hotWindowMinutes: number;
  activeConversationMinutes: number;
  minGapHours: number;
  conversaStallHours: number;
  autoReactivation: boolean;
  reactivationAfterDays: number;
  reactivationBatchMax: number;
  aiModelFast: string;
  aiModelReply: string;
  aiGate: boolean;
  farewellEnabled: boolean;
  farewellText: string;
  supportAlertPhone: string;
  cibellyAlertPhone: string;
  aiDebounceSeconds: number;
  teamTakeoverMinutes: number;
  hotHandoffMinutes: number;
  studentAckMinutes: number;
  studentAckText: string;
  dailyReportTime: string;
  weeklyReportWeekday: number;
  weeklyReportTime: string;
  reportPhones: string[];
  reportInstanceId: string;
  dailyReportWhatsappUntil: string;
}

export interface FlowStats {
  code: string;
  name: string;
  sent: number;
  replied: number;
  optOut: number;
  won: number;
}

export interface ExpertStats {
  expertId: string;
  name: string;
  aiMode: string;
  newLeads: number;
  firstContacts: number;
  touches: Record<string, number>;
  touchesSkipped: number;
  replied: number;
  hot: number;
  cibelly: number;
  cibellyWon: number;
  won: number;
  conversionPct: number | null;
  optOut: number;
  alunos: number;
  waiting: number;
  stages: Record<string, number>;
  flows: FlowStats[];
}

export interface ReportData {
  from: string;
  to: string;
  sendMode: SendMode;
  experts: ExpertStats[];
  chips: { id: string; label: string; status: string; sent: number; failed: number }[];
  alertsOpened: number;
  aiCalls: number;
  aiCostUsd: number;
}

export interface Alert {
  id: string;
  kind: string;
  severity: 'info' | 'warn' | 'critical';
  title: string;
  body: string | null;
  leadId: string | null;
  instanceId: string | null;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
}
