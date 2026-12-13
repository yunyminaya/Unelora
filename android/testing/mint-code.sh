#!/usr/bin/env bash
# A single-use phone pairing code from the fixture at $1, as `unelora pair --phone android` makes it.
set -euo pipefail
curl -fsS -X POST "$1/api/auth/pairing" -H 'content-type: application/json' -d '{"label":"Android","scopes":["client"]}' \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).code))'
