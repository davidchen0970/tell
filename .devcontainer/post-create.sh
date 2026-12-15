#!/usr/bin/env bash
# Runs once when a codespace is created, after the dependencies are installed.
#
# On your own machine this script does nothing at all: the guard is CODESPACE_NAME,
# which only exists inside a codespace. Nothing here is needed locally, because a
# local browser is on the same machine as the server.
#
# It writes 2 settings, and both exist because the browser is no longer local:
#   ALLOWED_ORIGINS      - the real-time server refuses origins outside its list.
#                          Setting the list replaces the built-in one, so the
#                          same-machine origins are written out here too: which
#                          address the browser ends up using is not knowable in
#                          advance - the editor's own port forwarding presents
#                          the page on localhost, while the preview URL presents
#                          it on the workspace domain.
#   SESSION_SECURE_COOKIE- the addresses above are https, and a credential marked
#                          Secure is not sent over plain http.
set -euo pipefail

if [ -z "${CODESPACE_NAME:-}" ]; then
  echo "post-create: not a codespace, .env left alone"
  exit 0
fi

if [ -f .env ]; then
  echo "post-create: .env already exists, it is not overwritten"
  exit 0
fi

# Both values come from the same constants the client binds to, so the origins
# written here cannot drift away from the addresses the workspace actually uses.
DEV_PORT=$(node --input-type=module -e \
  "const m = await import('./shared/protocol.ts'); console.log(m.DEV_PORT);")
SAME_MACHINE=$(node --input-type=module -e \
  "const m = await import('./shared/protocol.ts'); console.log(m.DEV_SAME_MACHINE_ORIGINS.join(','));")

FORWARDING_DOMAIN="${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
ORIGIN="https://${CODESPACE_NAME}-${DEV_PORT}.${FORWARDING_DOMAIN}"

{
  echo "ALLOWED_ORIGINS=${SAME_MACHINE},${ORIGIN}"
  echo "SESSION_SECURE_COOKIE=1"
} >.env

echo "post-create: wrote .env, allowed origin added is ${ORIGIN}"
