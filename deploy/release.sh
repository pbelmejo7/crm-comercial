#!/bin/sh
# Põe no ar uma imagem já carregada na VPS. Uso: sh /opt/crm/release.sh <tag>
# Voltar para a versão anterior é o mesmo comando com a tag antiga (docker images crm-comercial).
set -eu
TAG="${1:?informe a tag da imagem}"
cd /opt/crm
docker image inspect "crm-comercial:$TAG" >/dev/null
docker tag "crm-comercial:$TAG" crm-comercial:current
docker compose up -d --remove-orphans
docker images crm-comercial --format '{{.CreatedAt}}\t{{.Tag}}' | awk -F'\t' '$2 != "current"' | sort -r | tail -n +6 | cut -f2 |
  while read -r old; do docker rmi "crm-comercial:$old" >/dev/null 2>&1 || true; done
docker image prune -f >/dev/null
