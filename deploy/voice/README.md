# Natural voice sidecar

The free call's natural voice (Kyutai Pocket TTS, code MIT, weights CC BY 4.0) runs beside Unelora as its own service.
It answers `/api/voice/*` on a Unix socket, and Caddy routes those paths to it. It checks each request with Unelora's
own auth (`GET /api/live/call` on Unelora's socket): it passes only when Unelora says yes. Spanish stays loaded;
English loads on demand. Both at once need about 2 GB.

**Build:**

```sh
npx esbuild deploy/voice/voice-server.ts --bundle --platform=node --format=esm --target=node22 --outfile=voice-server.mjs
```

**Compose service** (same image as Unelora; the bundle is mounted at `/voice`):

```yaml
voice:
  image: <unelora image>
  restart: unless-stopped
  init: true
  mem_limit: 1800m
  cpus: 2
  entrypoint: ["node", "/voice/voice-server.mjs"]
  environment: { OMP_NUM_THREADS: "2" }
  healthcheck: { disable: true }
  volumes: [data:/data, edge:/run/unelora, ./voice:/voice:ro]
```

**Caddy**, in each site that serves Unelora:

```
handle /api/voice/* { reverse_proxy unix//run/unelora/voice.sock }
```
