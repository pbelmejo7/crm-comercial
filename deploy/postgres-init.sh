#!/bin/sh
# Roda uma vez, na primeira subida do volume do Postgres: um banco e um usuário para o CRM e outros para a Evolution.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<EOSQL
create role crm login password '${CRM_DB_PASSWORD}';
create database crm owner crm;
create role evolution login password '${EVOLUTION_DB_PASSWORD}';
create database evolution owner evolution;
EOSQL
