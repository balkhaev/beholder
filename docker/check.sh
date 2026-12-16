#!/bin/sh
# A separate Compose project and volume keep browser tests away from the demo database.
set -eu
cd "$(dirname "$0")/.."
project="beholder-check-$(date +%s)-$$"
compose() {
  docker compose -p "$project" -f compose.yaml -f compose.test.yaml "$@"
}
export WEB_PORT=0
cleanup() { compose down -v --rmi local; }
trap cleanup EXIT
compose up --build --wait --wait-timeout 120 web
compose exec -T api sh -c 'BEHOLDER_TEST_DATABASE_URL="$DATABASE_URL" npm run test --workspace server' </dev/null
compose run -T --rm --build --no-deps e2e </dev/null
