#!/bin/sh
# Conecta Unelora con una clave de IA: todos los bots pasan a la API directa (sin motor que arrancar).
#   curl -fsSL https://raw.githubusercontent.com/yunyminaya/Unelora/main/deploy/conectar-ia.sh | sudo sh -s -- --key sk-TUCLAVE
#
# Opciones:
#   --key CLAVE       la clave de la API (obligatoria)
#   --proveedor NOMBRE  deepseek (por defecto), openai, o cualquiera con --url
#   --url URL         la direccion base de la API, si no es DeepSeek ni OpenAI
#   --modelo ID       el modelo a usar (por defecto deepseek-flash / gpt-4.1-mini)
#   --dir PATH        donde vive la instalacion (por defecto /opt/unelora)
#
# Comprueba la clave ANTES de tocar nada: si la clave no vale, no cambia nada.
set -eu

DIR=${OMB_INSTALL_DIR:-/opt/unelora}
KEY=""
PROV=deepseek
URL=""
MODEL=""

say() { printf '%s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --key) KEY=$2; shift 2 ;;
    --key=*) KEY=${1#--key=} ;;
    --proveedor|--provider) PROV=$2; shift 2 ;;
    --url) URL=$2; shift 2 ;;
    --modelo|--model) MODEL=$2; shift 2 ;;
    --dir) DIR=$2; shift 2 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) fail "opcion desconocida: $1 (usa --help)" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || fail "ejecutalo con sudo"
[ -n "$KEY" ] || fail "falta la clave: --key sk-..."
[ -d "$DIR" ] || fail "no encuentro la instalacion en $DIR (usa --dir)"
cd "$DIR"

# ---------- direccion y modelo segun el proveedor ----------
case "$PROV" in
  deepseek)
    [ -n "$URL" ] || URL=https://api.deepseek.com
    [ -n "$MODEL" ] || MODEL=deepseek-flash ;;
  openai)
    [ -n "$URL" ] || URL=https://api.openai.com/v1
    [ -n "$MODEL" ] || MODEL=gpt-4.1-mini ;;
  *)
    [ -n "$URL" ] || fail "para '$PROV' hace falta --url https://..." ;;
esac

# ---------- 1. comprobar la clave ANTES de tocar nada ----------
say "Comprobando la clave contra $URL ..."
CODE=$(curl -s -o /tmp/clave.json -w '%{http_code}' -m 25 \
  -H "Authorization: Bearer $KEY" "$URL/models" || echo 000)
case "$CODE" in
  200) say "La clave responde correctamente." ;;
  401|403) fail "la clave fue rechazada ($CODE). No se cambio nada." ;;
  000) fail "no pude llegar a $URL. Revisa la red del servidor. No se cambio nada." ;;
  *) say "aviso: la API respondio $CODE; sigo, pero revisa el modelo." ;;
esac

# ---------- 2. guardar la clave y crear la conexion directa ----------
say "Guardando la clave y creando la conexion directa..."
docker compose exec -T -e NELA_KEY="$KEY" -e NELA_URL="$URL" -e NELA_MODEL="$MODEL" omb node -e "
const fs=require('fs');
const cp='/data/.unelora/config.json';
const c=JSON.parse(fs.readFileSync(cp,'utf8'));
const id='openai-compat-directo';
c.deepseek=c.deepseek||{};
c.deepseek.key=process.env.NELA_KEY;
c.instances[id]={driver:'openai-compat',displayName:'IA directa',access:'api',config:{key:process.env.NELA_KEY,url:process.env.NELA_URL}};
fs.writeFileSync(cp,JSON.stringify(c,null,2));
const bp='/data/.unelora/bots.json';
const b=JSON.parse(fs.readFileSync(bp,'utf8'));
for(const x of b) x.modelSelection={instanceId:id,model:process.env.NELA_MODEL};
fs.writeFileSync(bp,JSON.stringify(b,null,2));
console.log('  '+b.length+' bots -> '+process.env.NELA_MODEL+' por API directa');
" 2>&1 | tail -2
NELA_OK=$?

if [ "$NELA_OK" -ne 0 ]; then fail "no pude escribir la configuracion. No se cambio nada."; fi

# ---------- 3. reiniciar y verificar ----------
say "Reiniciando Unelora..."
docker compose restart omb >/dev/null 2>&1 || fail "no pude reiniciar"

say "Esperando a que responda..."
i=0
while [ $i -lt 40 ]; do
  curl -sf -m 4 http://127.0.0.1:8799/api/health | grep -q unelora && break
  i=$((i+1)); sleep 5
done
curl -sf -m 6 http://127.0.0.1:8799/api/health | grep -q unelora || fail "no responde tras reiniciar (revisa: docker compose logs omb --tail 50)"

say ""
say "Listo. Todos los bots usan ahora:"
say "  proveedor: $PROV   modelo: $MODEL"
say "  API:       $URL"
say ""
say "La clave ya esta comprobada y guardada. Si el bot no responde, revisa:"
say "  cd $DIR && sudo docker compose logs omb --tail 50 | grep -iE 'error|modelo|api'"
