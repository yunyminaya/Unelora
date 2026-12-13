#!/usr/bin/env bash
# Starts the isolated fake-engine Unelora server (docs/verification/README.md) for the emulator tests, adds a bot named
# Pesto on "Ask for approval" whose engine asks a question when a message says PREGUNTA, and puts an HTTPS proxy with a
# certificate made for this run in front of it. Prints shell assignments for the workflow:
#   FIXTURE_URL, BOT_ID, CERT_B64, PROXY_PORT
# Run from the repository root.
set -euo pipefail
work="${RUNNER_TEMP:-/tmp}/unelora-fixture"
mkdir -p "$work"
FAKE_CLAUDE_TOOL_CALLS_FILE="$PWD/android/testing/fake-engine-calls.json" \
  node --experimental-strip-types scripts/control-omb.ts launch > "$work/launch.log" 2>&1 &
for _ in $(seq 1 90); do
  url=$(grep -o '"url": "http://127.0.0.1:[0-9]*"' "$work/launch.log" | head -1 | cut -d'"' -f4 || true)
  [ -n "${url:-}" ] && break
  sleep 2
done
[ -n "${url:-}" ] || { cat "$work/launch.log" >&2; exit 1; }

bot=$(pnpm -s control:omb new-bot --name Pesto --url "$url" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).bot.id))')
curl -fsS -X PATCH "$url/api/bots/$bot" -H 'content-type: application/json' -d '{"approvalMode":"ask"}' > /dev/null

openssl req -x509 -newkey rsa:2048 -nodes -keyout "$work/key.pem" -out "$work/cert.pem" -days 1 -subj "/CN=unelora-emulator-test" \
  -addext "subjectAltName=IP:10.0.2.2,IP:127.0.0.1" 2> /dev/null
node android/testing/tls-proxy.mjs "$work/key.pem" "$work/cert.pem" 8443 "$url" > "$work/proxy.log" 2>&1 &
sleep 1
curl -fsS --cacert "$work/cert.pem" https://127.0.0.1:8443/api/health > /dev/null

echo "FIXTURE_URL=$url"
echo "BOT_ID=$bot"
echo "CERT_B64=$(base64 -w0 "$work/cert.pem")"
echo "PROXY_PORT=8443"
