#!/bin/sh
# A separate Compose project and volume keep checks away from the demo database.
set -eu
case "${1:-}" in
  "") smoke_only=0 ;;
  --smoke) smoke_only=1 ;;
  *) printf 'Usage: %s [--smoke]\n' "$0" >&2; exit 64 ;;
esac
cd "$(dirname "$0")/.."
project="beholder-check-$(date +%s)-$$"
compose() {
  docker compose -p "$project" -f compose.yaml -f compose.test.yaml "$@"
}
export WEB_PORT=0
cleanup() { compose down -v --rmi local; }
trap cleanup EXIT
compose up --build --wait --wait-timeout 120 web
if [ "$smoke_only" = 1 ]; then
  compose exec -T web wget -q -T 8 -O /dev/null http://127.0.0.1:8080/
  compose exec -T web wget -q -T 8 -O /dev/null http://127.0.0.1:8080/api/v1/menu
  exit 0
fi
compose exec -T api sh -c 'BEHOLDER_TEST_DATABASE_URL="$DATABASE_URL" npm run test --workspace server' </dev/null
compose run -T --rm --build --no-deps e2e </dev/null
