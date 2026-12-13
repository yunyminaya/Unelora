#!/bin/sh
# Unelora en TU computadora, con un solo comando. Usa Docker (Linux containers).
#   curl -fsSL https://raw.githubusercontent.com/yunyminaya/Unelora/main/deploy/local/install.sh | sh -s -- --email tu@correo.com
#
# Opciones:
#   --email ADDRESS   tu correo como dueno (para entrar con codigo por correo)
#   --dir PATH        donde vive (por defecto ~/unelora)
#   --port N          puerto local (por defecto 8080)
set -eu

DIR=${OMB_LOCAL_DIR:-$HOME/unelora}
PORT=8080
EMAIL=""
IMAGE=ghcr.io/yunyminaya/unelora-server:latest

say() { printf '%s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --email) EMAIL=$2; shift 2 ;;
    --email=*) EMAIL=${1#--email=} ;;
    --dir) DIR=$2; shift 2 ;;
    --port) PORT=$2; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) fail "opcion desconocida: $1 (usa --help)" ;;
  esac
done

command -v docker >/dev/null 2>&1 || fail "falta Docker. Instala Docker Desktop (o Docker Engine) y vuelve a ejecutar."
docker info >/dev/null 2>&1 || fail "Docker no esta corriendo. Abrelo y vuelve a ejecutar."
if [ -n "$EMAIL" ]; then case "$EMAIL" in *@*.*) : ;; *) fail "correo no valido: $EMAIL" ;; esac; fi

mkdir -p "$DIR"
cat > "$DIR/docker-compose.yml" <<YAML
services:
  omb:
    image: $IMAGE
    restart: unless-stopped
    init: true
    ports:
      - "$PORT:8799"
    volumes:
      - ./data:/data
    environment:
      OMB_BROWSER_SANDBOX: "0"
YAML

cd "$DIR"
say "Descargando Unelora..."
docker compose pull omb >/dev/null 2>&1 || fail "no pude descargar la imagen"
say "Arrancando..."
docker compose up -d omb >/dev/null 2>&1 || fail "no arranco"

say "Esperando a que responda..."
i=0
while [ $i -lt 60 ]; do
  curl -sf -m 3 "http://127.0.0.1:$PORT/api/health" | grep -q unelora && break
  i=$((i+1)); sleep 3
done
curl -sf -m 5 "http://127.0.0.1:$PORT/api/health" | grep -q unelora || fail "no responde en el puerto $PORT"

if [ -n "$EMAIL" ]; then
  docker compose exec -T omb unelora access add "$EMAIL" >/dev/null 2>&1 || fail "no pude guardar el correo"
  say "Correo guardado como dueño: $EMAIL"
fi

say ""
say "Unelora está corriendo en:  http://localhost:$PORT"
say ""
if [ -t 1 ]; then
  docker compose exec -T omb unelora pair --label "Primer admin" 2>/dev/null | sed 's/^/  /' || true
  say ""
fi
say "Para otra entrada:  cd $DIR && docker compose exec omb unelora pair"
[ -n "$EMAIL" ] && say "También entras con tu correo en http://localhost:$PORT/pair"
say ""
say "Para parar:  cd $DIR && docker compose down"
say "Para actualizar:  cd $DIR && docker compose pull && docker compose up -d"
