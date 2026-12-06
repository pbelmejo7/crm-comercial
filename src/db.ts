import postgres from 'postgres';

export type Db = postgres.Sql<Record<string, never>>;
/** Base comum do pool e da transação: funções que recebem Q aceitam qualquer um dos dois. */
export type Q = postgres.ISql<Record<string, never>>;

export function createDb(url: string, max = 10): Db {
  return postgres(url, {
    max,
    idle_timeout: 60,
    connect_timeout: 15,
    onnotice: () => {},
    transform: { undefined: null },
  }) as unknown as Db;
}
