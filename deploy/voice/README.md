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

## NeuTTS Mini 1 instead of Pocket TTS

[NeuTTS Mini 1](https://huggingface.co/neuphonic/neutts-mini-1) is lighter: on an i3-6100 it held about 260 MB, spoke
three times faster than real time and made its first sound in 0.2–0.5 s. `neutts-serve.py` answers like
`pocket-tts serve`, so the sidecar runs it unchanged. The model is under the NeuTTS Open License 1.1 and Hugging Face
gives it only to accounts that accept its terms: download it with yours, and do not redistribute it from here.

Next to the compose file:

```sh
mkdir -p neutts/tools/pocket-tts/bin neutts/modelo neutts/registro && chmod 1777 neutts/registro
cp neutts-serve.py neutts/
# neutts-backbone-q8_0.gguf and neutts-decoder-q8_0.gguf go in neutts/modelo
python3 -m venv neutts/v && neutts/v/bin/pip install neutts==2.0.1   # with the Python of the Unelora image
printf '#!/bin/sh\nexec nice -n 5 /neutts/v/bin/python /neutts/neutts-serve.py "$@"\n' > neutts/tools/pocket-tts/bin/pocket-tts
chmod +x neutts/tools/pocket-tts/bin/pocket-tts
for l in es en; do ln -s /neutts/registro/$l.log neutts/tools/pocket-tts/$l.log; done
```

Then change the service:

```yaml
voice:
  mem_limit: 700m
  memswap_limit: 700m
  cpu_shares: 256
  cpus: 1.5
  environment:
    VOICE_DATA_DIR: /neutts
    NEUTTS_MODELS: /neutts/modelo
    NEUTTS_THREADS: "2"
    NEUTTS_TELEMETRY: "0"
    HF_HUB_OFFLINE: "1"
  volumes: [data:/data, edge:/run/unelora, ./voice:/voice:ro, ./neutts:/neutts]
```

`NEUTTS_VOICE_ES` chooses the Spanish voice (`lucia`, `carmen` or `diego`) and `NEUTTS_VOICE_EN` the English one
(`lucia` by default, so both languages are the same person). `NEUTTS_NAMES` is the path of an optional JSON file of names the Spanish voice stresses
wrongly and how to read them, such as `{"Unelora": "Unelóra"}`.
