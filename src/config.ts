import { z } from 'zod';

const Env = z.object({
  NODE_ENV: z.string().default('development'),
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().default(3000),
  APP_SECRET: z.string().min(32),
  EVOLUTION_URL: z.string().default('http://evolution:8080'),
  EVOLUTION_API_KEY: z.string().min(16),
  WEBHOOK_SECRET: z.string().min(16),
  /** Endereço pelo qual a Evolution (rede interna do Docker) chama o CRM. */
  CRM_INTERNAL_URL: z.string().default('http://server:3000'),
  PUBLIC_URL: z.string().default(''),
  WEB_DIST: z.string().default('web/dist'),
  COOKIE_SECURE: z
    .string()
    .default('true')
    .transform((v) => v === 'true'),
  OPENROUTER_API_KEY: z.string().optional(),
  APPLYFY_TOKEN: z.string().optional(),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Configuração inválida: ${issues}`);
  }
  return parsed.data;
}
