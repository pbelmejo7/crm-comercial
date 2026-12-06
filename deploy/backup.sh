#!/bin/sh
# Dump diário dos dois bancos (CRM e Evolution), guardando 14 dias. Instalado no cron do root pelo setup-vps.sh.
set -eu
DIR=/opt/crm/backups
STAMP=$(date +%Y-%m-%d-%H%M)
mkdir -p "$DIR"
chmod 700 "$DIR"
for db in crm evolution; do
  docker compose -f /opt/crm/compose.yml --project-directory /opt/crm exec -T postgres pg_dump -U postgres -Fc "$db" > "$DIR/$db-$STAMP.dump.tmp"
  mv "$DIR/$db-$STAMP.dump.tmp" "$DIR/$db-$STAMP.dump"
done
find "$DIR" -name '*.dump' -mtime +14 -delete
find "$DIR" -name '*.tmp' -mtime +1 -delete
