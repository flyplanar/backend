#!/bin/sh
# Starts a throwaway instance on https://localhost:3443, to try the app over HTTPS in a simulator.
# Everything it writes stays in .dev/ (ignored by git). Delete that folder to start again.
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p .dev/data
cd .dev
if [ ! -f chain.pem ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 365 \
    -subj "/CN=Planar development CA" -addext "basicConstraints=critical,CA:TRUE" 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -keyout key.pem -out request.pem -subj "/CN=localhost" 2>/dev/null
  printf 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\n' > extensions
  openssl x509 -req -in request.pem -CA ca.pem -CAkey ca.key -CAcreateserial -days 365 -extfile extensions -out leaf.pem 2>/dev/null
  cat leaf.pem ca.pem > chain.pem
fi
cd ..
[ -f web/dist/index.html ] || npm run build
cat <<TEXT

  To skip the certificate warning, trust it once in the running iOS simulator, from another terminal:
    xcrun simctl keychain booted add-root-cert "$PWD/.dev/ca.pem"
  Then connect the app to https://localhost:3443 (setup code: DEV-SETUP-CODE)

TEXT
HOST=127.0.0.1 PORT="${PORT:-3000}" HTTPS_PORT="${HTTPS_PORT:-3443}" PLANAR_DATA_DIR=.dev/data PLANAR_SETUP_CODE=DEV-SETUP-CODE \
  PLANAR_PUBLIC_URL="https://localhost:${HTTPS_PORT:-3443}" PLANAR_HTTPS_MODE=own \
  PLANAR_HTTPS_CERTIFICATE="$(cat .dev/chain.pem)" PLANAR_HTTPS_PRIVATE_KEY="$(cat .dev/key.pem)" \
  exec node src/main.ts
