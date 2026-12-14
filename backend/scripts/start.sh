#!/bin/sh
# Start do contêiner (CMD do backend/Dockerfile e npm run start:prod).
# MIGRATE_ON_START sem valor ou 1: migra aqui, como sempre foi.
# MIGRATE_ON_START=0: a migração roda antes, por scripts/migrate.sh; o bootstrap
# recusa subir se sobrou pasta pendente (docs/ENSAIO.md).
set -e
cd "$(dirname "$0")/.."

if [ "${MIGRATE_ON_START:-1}" != 0 ]; then
  npx prisma migrate deploy
fi
node scripts/bootstrap.mjs
# exec: o node vira o PID 1 e recebe o SIGTERM do deploy (desligamento gracioso, server.ts).
exec node dist/server.js
