export const BOARDS = {
  entrada: 'Entrada',
  cadencia: 'Cadência D0–D7',
  reativacao: 'Reativação e nutrição',
  resultado: 'Resultado',
} as const;

export type Board = keyof typeof BOARDS;

export const STAGES = {
  novo: { label: 'Novo lead', board: 'entrada' },
  atendimento: { label: '1º atendimento (2h)', board: 'entrada' },
  cibelly: { label: 'Com a Cibelly', board: 'entrada' },
  d0: { label: 'D0 · Live', board: 'cadencia' },
  d1: { label: 'D1 · Prova social', board: 'cadencia' },
  d2: { label: 'D2 · Preço', board: 'cadencia' },
  d3: { label: 'D3 · Garantia', board: 'cadencia' },
  d5: { label: 'D5 · Bônus', board: 'cadencia' },
  d7: { label: 'D7 · Encerramento', board: 'cadencia' },
  conversa: { label: 'Conversa ativa', board: 'cadencia' },
  encerrado: { label: 'Encerrado', board: 'reativacao' },
  r1: { label: 'Toque 1', board: 'reativacao' },
  r2: { label: 'Toque 2', board: 'reativacao' },
  r3: { label: 'Toque 3', board: 'reativacao' },
  r_fim: { label: 'Fim da reativação', board: 'reativacao' },
  nutricao: { label: 'Nutrição', board: 'reativacao' },
  ganho: { label: 'Ganho', board: 'resultado' },
  aluno: { label: 'Aluno / suporte', board: 'resultado' },
  fora: { label: 'Saiu (opt-out)', board: 'resultado' },
  pessoal: { label: 'Pessoal (fora do comercial)', board: 'resultado' },
} as const satisfies Record<string, { label: string; board: Board }>;

export type Stage = keyof typeof STAGES;

export const STAGE_KEYS = Object.keys(STAGES) as Stage[];

export function isStage(s: string): s is Stage {
  return s in STAGES;
}

/** Etapas em que o lead recebe toques automáticos. */
export const TRACK_STAGES: readonly Stage[] = ['d0', 'd1', 'd2', 'd3', 'd5', 'd7', 'r1', 'r2', 'r3', 'r_fim', 'nutricao'];

/** Etapas de onde uma resposta do lead leva para Conversa ativa. */
export const REPLY_TO_CONVERSA: readonly Stage[] = [...TRACK_STAGES, 'encerrado'];

/** Etapas em que nada comercial é enviado, nunca. */
export const CLOSED_STAGES: readonly Stage[] = ['ganho', 'aluno', 'fora', 'pessoal'];

/** Etapas da fila quente da Cibelly. */
export const HOT_STAGES: readonly Stage[] = ['novo', 'atendimento'];
