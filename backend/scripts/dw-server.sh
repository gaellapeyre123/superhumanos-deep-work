#!/bin/bash
# Corre dw.js en el servidor de Hostinger con las variables de la API en marcha (no se muestran ni se copian).
# La cuenta a operar va en ~/.dw-user (solo el id). Uso: dw semana · dw tareas · echo '[...]' | dw lote
set -e
APP=$(readlink -f "$HOME/domains/deepwork-api.gaellapeyre.com/hbuilds/current")/nodejs/node_modules/superhumanos-deep-work
NODE=/opt/alt/alt-nodejs20/root/usr/bin/node
pid() {
  pgrep -u "$(id -u)" -f "lsnode:$HOME/domains/deepwork-api" | while read -r p; do
    tr '\0' '\n' < "/proc/$p/environ" 2>/dev/null | grep -q '^DB_NAME=' && echo "$p"
  done | head -1
}
PID=$(pid)
if [ -z "$PID" ]; then # la API se duerme si nadie la usa: un pedido la despierta
  curl -s -m 60 -o /dev/null https://deepwork-api.gaellapeyre.com/api/health || true
  sleep 2
  PID=$(pid)
fi
[ -n "$PID" ] || { echo "La API no está corriendo." >&2; exit 1; }
while IFS= read -r -d '' kv; do case "$kv" in DB_*=*|JWT_SECRET=*|NODE_ENV=*) export "$kv";; esac; done < "/proc/$PID/environ"
DW_USER=$(cat "$HOME/.dw-user")
export DW_USER
exec "$NODE" "$APP/backend/scripts/dw.js" "$@"
