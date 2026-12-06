/** Tarefas do worker: intervalo e o "agente" a que cada uma pertence na tela Agentes. */
export const JOBS = {
  events: { label: 'Entrada de mensagens', agent: 'Orquestrador', everySeconds: 2 },
  scheduler: { label: 'Agendador da cadência', agent: 'Orquestrador', everySeconds: 20 },
  dispatcher: { label: 'Disparo de fluxos (vários por chip)', agent: 'Orquestrador', everySeconds: 1 },
  reactivation: { label: 'Lotes automáticos de reativação', agent: 'Orquestrador', everySeconds: 300 },
  transcribe: { label: 'Leitura de áudios, imagens e PDFs', agent: 'Atendente IA', everySeconds: 5 },
  ai: { label: 'Leitura das conversas e respostas', agent: 'Atendente IA', everySeconds: 5 },
  reports: { label: 'Relatórios diário e semanal', agent: 'Analista', everySeconds: 60 },
  health: { label: 'Monitor de chips e fila', agent: 'Monitor', everySeconds: 60 },
  notify: { label: 'Avisos (Telegram, Cibelly e suporte)', agent: 'Monitor', everySeconds: 10 },
  cleanup: { label: 'Limpeza', agent: 'Monitor', everySeconds: 3600 },
} as const satisfies Record<string, { label: string; agent: string; everySeconds: number }>;

export type JobName = keyof typeof JOBS;
