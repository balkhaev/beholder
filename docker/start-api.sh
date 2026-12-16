#!/bin/sh
set -eu
npm run db:migrate
if [ "${BEHOLDER_SEED_DEMO:-1}" = 1 ]; then
  npm run db:seed
fi
exec node apps/server/dist/index.mjs
