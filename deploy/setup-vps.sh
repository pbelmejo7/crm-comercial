#!/bin/sh
# Preparação única da VPS, como root: firewall, pasta, senhas e backup diário.
# Uso: CRM_DOMAIN=crm.exemplo.com sh setup-vps.sh
# Não mexe no .env se ele já existir (trocar senha de banco depois exige alterar o Postgres também).
set -eu
: "${CRM_DOMAIN:?defina CRM_DOMAIN}"

ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null

install -d -o deploy -g deploy -m 755 /opt/crm

if [ ! -f /opt/crm/.env ]; then
  umask 077
  cat > /opt/crm/.env <<EOF
CRM_DOMAIN=$CRM_DOMAIN
POSTGRES_PASSWORD=$(openssl rand -hex 24)
CRM_DB_PASSWORD=$(openssl rand -hex 24)
EVOLUTION_DB_PASSWORD=$(openssl rand -hex 24)
EVOLUTION_API_KEY=$(openssl rand -hex 24)
APP_SECRET=$(openssl rand -hex 32)
WEBHOOK_SECRET=$(openssl rand -hex 24)
OPENROUTER_API_KEY=
APPLYFY_TOKEN=
EOF
  chown deploy:deploy /opt/crm/.env
  echo ".env criado em /opt/crm (senhas geradas, não exibidas)"
fi

cat > /etc/cron.d/crm-backup <<'EOF'
30 3 * * * root sh /opt/crm/backup.sh >> /var/log/crm-backup.log 2>&1
EOF
chmod 644 /etc/cron.d/crm-backup
echo "ok"
