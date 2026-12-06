#!/bin/sh
# Publica o commit atual na VPS: envia o código, monta a imagem lá e sobe.
# Uso (Git Bash, na raiz do repo): sh deploy/deploy.sh
set -eu
HOST="${CRM_HOST:-deploy@2.31.126.183}"
KEY="${CRM_SSH_KEY:-$HOME/.ssh/crm_deploy}"
URL="${CRM_URL:-https://crm.2-31-126-183.sslip.io}"

if [ -n "$(git status --porcelain)" ]; then
  echo "há mudanças sem commit: faça o commit antes de publicar"
  exit 1
fi
TAG=$(git rev-parse --short=12 HEAD)
SSH="ssh -i $KEY -o BatchMode=yes"

echo "enviando $TAG"
git archive --format=tar HEAD | $SSH "$HOST" 'rm -rf /opt/crm/src && mkdir -p /opt/crm/src && tar -x -m -C /opt/crm/src'

echo "montando a imagem na VPS"
$SSH "$HOST" "set -e
cd /opt/crm/src
cp deploy/compose.yml deploy/Caddyfile deploy/postgres-init.sh deploy/backup.sh deploy/release.sh /opt/crm/
docker build -q -t crm-comercial:$TAG . >/dev/null
sh /opt/crm/release.sh $TAG"

echo "conferindo $URL"
i=0
while [ $i -lt 40 ]; do
  if curl -fsS --max-time 5 "$URL/health" >/dev/null 2>&1; then
    echo "no ar: $TAG"
    exit 0
  fi
  i=$((i + 1))
  sleep 5
done
echo "o CRM não respondeu em $URL/health"
$SSH "$HOST" 'cd /opt/crm && docker compose ps && docker compose logs --tail 60 server worker migrate caddy'
exit 1
