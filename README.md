# CRM comercial

Funil automático dos leads das lives do Cauã e do Lucena: WhatsApp pela Evolution API, 00 com áudio e link, janela quente da Cibelly, cadência D0–D7, reativação, nutrição, IA de vendas e relatórios.

| Parte | Onde |
|---|---|
| API e telas | `src/server.ts`, `src/http/` |
| Agentes (orquestrador, atendente IA, analista, monitor) | `src/worker.ts`, `src/services/` |
| Telas | `web/` (React, Vite, Tailwind) |
| Banco | Postgres, migrações em `db/migrations/` |
| Copies e áudios iniciais | `seed/` |
| Produção | `deploy/` (Docker Compose e Caddy na VPS) |

## Desenvolvimento

```sh
npm ci
npm run check        # typecheck + testes (os de banco sobem um Postgres embutido)
npm run dev:server   # API em :3000 (precisa de .env, ver .env.example, e de um Postgres)
npm run dev:worker
npm run dev:web      # telas em :5173, com proxy para a API
```

## Produção

- VPS `2.31.126.183`, pasta `/opt/crm`: `compose.yml`, `Caddyfile`, `.env` (senhas, permissão 600) e `backups/`.
- Publicar o commit atual (Git Bash, na raiz): `sh deploy/deploy.sh`. Envia o código, monta a imagem na VPS, roda as migrações e sobe.
- Voltar uma versão: `docker images crm-comercial` na VPS e `sh /opt/crm/release.sh <tag>`.
- Logs: `cd /opt/crm && docker compose logs -f server worker`.
- Comandos: `docker compose exec server node --import tsx src/cli.ts <comando>` (`seed`, `create-user`, `reset-password`, `create-instance`).
- Backup dos dois bancos todo dia às 03:30, guardado por 14 dias.
- Painel da Evolution: `ssh -L 8080:127.0.0.1:8080 deploy@2.31.126.183` e abrir `http://localhost:8080/manager`.
- Preparação única da VPS (já feita): `deploy/setup-vps.sh`.
