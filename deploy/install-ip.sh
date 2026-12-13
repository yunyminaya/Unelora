#!/bin/sh
# Unelora en un servidor sin dominio: se abre por la IP del servidor (HTTP, sin certificado).
# Un solo comando:
#   curl -fsSL https://raw.githubusercontent.com/yunyminaya/Unelora/main/deploy/install-ip.sh | sudo sh -s -- --email tu@correo.com
#
# Opciones:
#   --email ADDRESS   el correo del dueno (queda como admin; puede entrar con codigo por correo)
#   --dir PATH        donde vive la instalacion (por defecto /opt/unelora)
#   --port N          puerto publico (por defecto 8799)
#   --install-docker  instala Docker con el script oficial si falta
#
# Sin dominio NO hay HTTPS: el trafico va sin cifrar. Sirve para probar y para una red interna.
# Cuando tengas dominio, migra con deploy/install.sh (te deja HTTPS y el mismo dato).
set -eu

DIR=${OMB_INSTALL_DIR:-/opt/unelora}
PORT=8799
EMAIL=""
INSTALL_DOCKER=0
IMAGE=ghcr.io/yunyminaya/unelora-server:latest

say() { printf '%s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --email) EMAIL=$2; shift 2 ;;
    --email=*) EMAIL=${1#--email=} ;;
    --dir) DIR=$2; shift 2 ;;
    --port) PORT=$2; shift 2 ;;
    --install-docker) INSTALL_DOCKER=1; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) fail "opcion desconocida: $1 (usa --help)" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || fail "ejecutalo con sudo"

if [ -n "$EMAIL" ]; then
  case "$EMAIL" in *@*.*) : ;; *) fail "ese correo no parece valido: $EMAIL" ;; esac
fi

# ---------- 1. Docker ----------
if ! command -v docker >/dev/null 2>&1; then
  [ "$INSTALL_DOCKER" -eq 1 ] || fail "falta Docker. Vuelve a ejecutar con --install-docker, o instala Docker a mano."
  say "Instalando Docker..."
  curl -fsSL https://get.docker.com | sh || fail "no pude instalar Docker"
fi

# ---------- 2. carpeta y compose ----------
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
      OMB_PUBLIC_URL: "http://\${OMB_IP}:$PORT"
      OMB_BROWSER_SANDBOX: "0"
YAML

# ---------- 3. arrancar ----------
cd "$DIR"
say "Descargando Unelora..."
docker compose pull omb >/dev/null 2>&1 || fail "no pude descargar la imagen"
say "Arrancando..."
docker compose up -d omb >/dev/null 2>&1 || fail "no arranco el contenedor"

IP=$(hostname -I 2>/dev/null | awk '{print $1}')
[ -n "$IP" ] || IP=$(ip route get 1.1.1.1 2>/dev/null | awk '{print $7; exit}')
[ -n "$IP" ] || fail "no pude averiguar la IP de este servidor"

say "Esperando a que responda (puede tardar un minuto)..."
i=0
while [ $i -lt 60 ]; do
  if curl -sf -m 4 "http://127.0.0.1:$PORT/api/health" | grep -q unelora; then break; fi
  i=$((i+1)); sleep 5
done
curl -sf -m 5 "http://127.0.0.1:$PORT/api/health" | grep -q unelora || fail "no responde en el puerto $PORT"

# ---------- 4. correo del dueno ----------
if [ -n "$EMAIL" ]; then
  docker compose exec -T omb unelora access add "$EMAIL" >/dev/null 2>&1 || fail "no pude guardar el correo"
  say "Correo guardado como dueño: $EMAIL"
else
  say "Sin correo: solo se entra con código de vinculación. Añádelo luego con:"
  say "  cd $DIR && sudo docker compose exec omb unelora access add tu@correo.com"
fi

# ---------- 5. entrada ----------
say ""
say "Unelora está corriendo en:  http://$IP:$PORT"
say ""
if [ -t 1 ]; then
  docker compose exec -T omb unelora pair --label "Primer admin" 2>/dev/null | sed 's/^/  /' || true
  say ""
fi
say "Para otra entrada:  cd $DIR && sudo docker compose exec omb unelora pair"
[ -n "$EMAIL" ] && say "También puedes entrar con tu correo en http://$IP:$PORT/pair (código de un solo uso)."
say ""
say "Aviso: sin dominio no hay HTTPS; el tráfico va sin cifrar. Cuando tengas dominio, migra con deploy/install.sh."
