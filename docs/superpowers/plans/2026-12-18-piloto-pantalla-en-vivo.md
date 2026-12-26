# Piloto de pantalla en vivo — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que un agente, por voz, maneje la Mac viendo la pantalla en vivo y ejecutando cada orden en cuanto el modelo la escribe, como Freefall.

**Architecture:** El ciclo vive en la app de la Mac (`electron/screen-pilot/`): capta la ventana del frente sin parar con el filtro de cambios, pide al servidor el plan del turno en flujo y ejecuta cada línea con `screen(tool, args)` (cua-driver). El servidor expone un endpoint de plan que usa el modelo del agente, y una herramienta `screen_pilot` que los agentes llaman con las palabras de la persona.

**Tech Stack:** Node ESM en Electron (`node:test`), TypeScript en el servidor (vitest), cua-driver 0.63.3, `nativeImage` de Electron.

**Spec:** `docs/superpowers/specs/2026-12-18-piloto-pantalla-en-vivo-design.md`

## Global Constraints
- Atribución en cada archivo adaptado: `// … follows Freefall's <pieza>,` + `// Copyright (c) 2026 Freefall contributors, MIT License (third_party/freefall/LICENSE).`
- Captura: máximo 4 imágenes/s, latido 2 s sin cambios, lado mayor 1280 px, JPEG 0,7; cuadrícula de luminancia 256x160, umbral 6 (luma = (29·B + 150·G + 77·R) >> 8).
- Espera tras una acción que cambia algo: hasta 1500 ms por una imagen nueva.
- Topes: 200 acciones por encargo (`COMPUTER_MAX_ACTIONS` de `shared/skill-burger/format.ts`), 2 minutos por encargo.
- Enviar, pagar, borrar, aceptar o escribir contraseñas: nunca sin confirmación; el piloto devuelve la pregunta al agente.
- Modo privado (`electron/private-screen.mjs`), notas y modo ensayo (`rules`) y Esc dos veces (`electron/stop-key.mjs`) se respetan igual que en `computer_call`.
- Las imágenes no salen de la Mac salvo la imagen del turno que va al modelo. Las claves de modelos no viajan a la Mac.
- Topes de líneas: `server/index.ts` 15154, `electron/main.mjs` 3114. Comentarios según AGENTS.md.
- Pruebas solo en fixtures aislados; nunca contra la Mac ni el 83 reales.

## Review Focus
1. La persona habla encima del agente mientras trabaja → se calla, para y escucha lo nuevo (Task 10).
2. El modelo escribe una orden a medias o mal formada → se rechaza esa línea, se descartan las siguientes y el turno sigue con la imagen nueva (Task 2, Task 6).
2. La pantalla no cambia después de un clic → no se cuelga: al llegar a 1500 ms sigue con la última imagen (Task 4, Task 6).
3. La persona toca el mouse o pulsa Esc dos veces en medio de una línea → no se ejecuta ninguna línea más (Task 6).
4. La ventana del frente cambia entre turnos (se abrió otra app) → el turno siguiente apunta a la ventana nueva y los `#n` viejos ya no valen (Task 4, Task 5).
5. El motor del agente no entrega texto en flujo (Codex por ACP) → el plan llega entero y se ejecuta línea por línea igual (Task 7).

---

### Task 1: Filtro de cambios
**Files:** Create `electron/screen-pilot/frame-gate.mjs`; Test `electron/screen-pilot/frame-gate.node-test.mjs`
**Interfaces — Produces:** `lumaGrid(bgra: Uint8Array, width, height, bytesPerRow): Uint8Array` (256*160); `createFrameGate({ threshold = 6 }) → { feed(grid, width, height): [x,y,w,h] | null, reset() }`.
- [ ] Prueba: la primera imagen devuelve `[0,0,w,h]`; la misma imagen otra vez devuelve `null`; cambiar un bloque de 20x20 px a blanco devuelve un rectángulo que lo contiene; un cambio de luma ≤ 6 devuelve `null`; cambios pequeños consecutivos que no se informan se acumulan contra la base (la base solo se mueve al informar).
- [ ] Correr `node --test electron/screen-pilot/frame-gate.node-test.mjs` → FALLA.
- [ ] Implementar portando `FrameGate.swift` (muestreo en el centro de cada celda).
- [ ] Correr otra vez → PASA. Commit.

### Task 2: Órdenes por línea
**Files:** Create `electron/screen-pilot/commands.mjs`; Test `electron/screen-pilot/commands.node-test.mjs`
**Interfaces — Produces:** `parseLine(raw: string) → Command | { rejected: true, raw, reason }` con `Command = { verb, raw, x?, y?, element?, text?, keys?, direction?, amount?, to? }`; verbos `click | double | right | drag | scroll | type | press | wait | say | done`; `createLineSplitter() → { push(chunk): string[], end(): string[] }`; `MUTATING: Set<string>`.
- [ ] Prueba: `click 412 300` → `{verb:"click",x:412,y:300}`; `click #7` → `{element:7}`; `type "hola mundo"` conserva el texto; `press cmd+s` → `keys:["cmd","s"]`; `scroll down 3`; `drag 10 20 300 400`; `wait 1.5`; `say "listo"`; `done`; `finish` → `done`; `clik 1 2` → rechazada; el divisor recibe `"click 1"`, `" 2\ntype \"a"` y `"\"\n"` y entrega `["click 1 2"]` y luego `["type \"a\""]`; las líneas vacías y las de código markdown (```) se ignoran.
- [ ] Correr → FALLA. Implementar (sinónimos tomados de `commands.py`). Correr → PASA. Commit.

### Task 3: Freno de riesgo
**Files:** Modify `electron/screen-commands.mjs` (exportar `NEEDS_JUDGMENT`, `RETURN_SENDS`, `bare`); Create `electron/screen-pilot/risk.mjs`; Test `electron/screen-pilot/risk.node-test.mjs`
**Interfaces — Produces:** `riskOf(cmd, { app, title, elementLabel }) → "ok" | "ask"`.
- [ ] Prueba: clic sobre un elemento «Enviar», «Pagar», «Eliminar» o «Delete» → `ask`; `press return` con Mail, WhatsApp o Mensajes al frente → `ask`; `type` dentro de un campo seguro (rol AXSecureTextField) → `ask`; clic en «Abrir» → `ok`; `wait`, `say` y `done` → `ok`.
- [ ] Correr → FALLA. Implementar reutilizando las reglas exportadas. Correr → PASA, y `node --test electron/screen-commands*.node-test.mjs` sigue en verde. Commit.

### Task 4: Pantalla en vivo
**Files:** Create `electron/screen-pilot/frames.mjs`; Test `electron/screen-pilot/frames.node-test.mjs`
**Interfaces — Consumes:** Task 1. **Produces:** `createFrameRing({ capture, toGrid, gate, fps = 4, heartbeatMs = 2000, now, sleep }) → { start(), stop(), newest(): Frame | null, waitChangeAfter(t, timeoutMs = 1500): Promise<Frame> }` con `Frame = { seq, at, jpeg, width, height, window: { pid, window_id, app, title }, elements: [{ n, token, label, role, frame }] }`. `capture()` lo arma `pilot.mjs` sobre `screen("get_window_state", { pid, window_id, tree_format: "elements", include_screenshot: true })` de la ventana del frente (`frontWindow` de `screen-commands.mjs`, exportada).
- [ ] Prueba con captura y reloj falsos: una pantalla fija produce una imagen por latido, no cuatro por segundo; un cambio produce una imagen nueva en ≤ 250 ms; `waitChangeAfter` resuelve con la imagen cambiada y, sin cambios, resuelve con la última a los 1500 ms; si cambia la ventana del frente se emite una imagen aunque los píxeles coincidan; los `n` de elementos se renumeran en cada imagen.
- [ ] Correr → FALLA. Implementar. Correr → PASA. Commit.

### Task 5: Ejecutor
**Files:** Create `electron/screen-pilot/execute.mjs`; Test `electron/screen-pilot/execute.node-test.mjs`
**Interfaces — Consumes:** Task 2, Task 4. **Produces:** `executeCommand(cmd, frame, screen) → Promise<string>` (texto corto de lo hecho).
- [ ] Prueba con un `screen` falso que anota las llamadas: `click #3` → `click` con el `element_token` del elemento 3 y la ventana de la imagen; `click 412 300` → `click {x,y}` en coordenadas de la ventana; `type` → `type_text`; `press cmd+s` → `hotkey`; `press return` → `press_key`; `scroll` → `scroll` con `by:"line"`; `drag` → `drag`; `#99` inexistente → lanza «no hay elemento 99 en esta pantalla»; siempre `delivery_mode: "foreground"`.
- [ ] Correr → FALLA. Implementar. Correr → PASA. Commit.

### Task 6: El ciclo
**Files:** Create `electron/screen-pilot/pilot.mjs`, `electron/screen-pilot/pilot.d.mts`; Test `electron/screen-pilot/pilot.node-test.mjs`
**Interfaces — Consumes:** Tasks 2–5. **Produces:** `runScreenPilot({ task, confirmed?: string, plan: (turn: { task, frame, history, notes }) => AsyncIterable<string>, frames, screen, stopped: () => boolean, cursorMoved: () => Promise<boolean>, maxActions = 200, maxMs = 120000 }) → Promise<{ status: "done" | "ask" | "stopped" | "paused" | "limit" | "failed", said: string[], did: string[], ask?: string }>`.
- [ ] Pruebas con un planificador falso que entrega líneas con pausas:
  - la primera acción se ejecuta antes de que el planificador termine de escribir;
  - una línea rechazada descarta las siguientes del mismo turno, y el turno siguiente recibe en `history` el motivo;
  - `done` termina, y lo escrito después no se ejecuta;
  - una línea con riesgo `ask` detiene el ciclo y devuelve `{ status: "ask", ask }`; con `confirmed` igual a esa línea, esa línea sí se ejecuta una vez;
  - `stopped()` verdadero o `cursorMoved()` verdadero entre líneas no deja ejecutar ninguna más (`stopped` / `paused`);
  - 201 acciones → `limit` con 200 hechas;
  - tras una acción que cambia algo se espera `waitChangeAfter` y el turno siguiente usa esa imagen.
- [ ] Correr → FALLA. Implementar (un solo despachador en orden, como `loop.py`). Correr → PASA. Commit.

### Task 7: Plan en el servidor
**Files:** Create `server/screen-pilot-plan.ts`, `server/screen-pilot-prompt.ts`; Modify la tabla de rutas del servidor (sin pasar el tope de `server/index.ts`); Test `server/screen-pilot-plan.test.ts`
**Interfaces — Produces:** `POST /api/screen-pilot/plan` con `{ botId, task, image: base64 jpeg, elements, history, notes }` que responde `text/plain` en flujo, una orden por línea. Usa el modelo del agente: motor compatible con OpenAI → streaming con la imagen; motor ACP (Codex) → `runAcpOneShot` y entrega el texto entero. `screenPilotPrompt({ task, elements, history, notes, language })` lista los verbos de Task 2 y pide una orden por línea y `done` al terminar.
- [ ] Prueba con un servidor OpenAI falso que manda SSE por trozos: la respuesta llega en trozos antes del final; con un motor ACP falso llega entera; un `botId` desconocido → 404; sin computadora prestada → 409; la clave del modelo no aparece en la respuesta.
- [ ] Correr `./node_modules/.bin/vitest run server/screen-pilot-plan.test.ts` → FALLA. Implementar. Correr → PASA; `tsc -p tsconfig.server.json --noEmit` en 0. Commit.

### Task 8: Herramienta para los agentes y paso a la Mac
**Files:** Modify `server/shared-computers.ts` (acción `screen_pilot` en `sharedComputerOperation` y en `sharedComputerScopeRefusal`, igual que `computer_call`), `server/computer-tool-list.ts`, `server/lent-screen-guidance.ts`, `electron/shared-computer-access.mjs` (rama `screen_pilot` → `runScreenPilot` con el `screen` de cua, privacidad y notas igual que `computer_call`), `server/tts/speech-text.ts` (`screen_pilot` → «lo hago en tu pantalla»); Tests junto a cada archivo, más `server/screen-pilot.e2e.test.ts` con una computadora falsa.
**Interfaces — Produces:** herramienta `screen_pilot({ computer_id, task, confirmed? })` → texto con lo hecho, o la pregunta a hacerle a la persona.
- [ ] Pruebas: la herramienta aparece solo si la pantalla está prestada; sin préstamo devuelve el mismo aviso que `computer_call`; e2e: el agente falso llama `screen_pilot` con «abre Safari y busca el clima», la Mac falsa recibe `launch_app` y `type_text` en orden y la respuesta lista lo hecho; un `ask` vuelve como pregunta y una segunda llamada con `confirmed` lo hace; la guía le dice al agente que use `screen_pilot` cuando la persona pide por voz algo en su pantalla.
- [ ] Correr → FALLA. Implementar. Correr → PASA; tsc y oxlint en 0. Commit.

### Task 9: Comprobación real
- [ ] Seguir `docs/verification/README.md` (habilidad `verify-omb`) con un fixture aislado: app de la Mac armada contra un servidor de prueba, encargo hablado «abre Notas y escribe hola» sobre una cuenta de prueba, y comprobar los tiempos medidos desde el fin de la frase (metas tomadas de BENCHMARKS.md de Freefall, mediana): fin de frase detectado ≤ 550 ms; primera respuesta visible o hablada («voy») ≤ 900 ms; orden rápida hecha ≤ 900 ms; primera acción con el modelo ≤ 2,5 s. Con el encargo temprano de la Task 11, la acción puede empezar antes de que termine la frase.
- [ ] Anotar lo medido en el diario del vault.

### Task 10: Habla como una persona mientras trabaja
Lo más importante para Yuny: que el agente converse por voz en vivo mientras maneja la pantalla, con su propia voz (la elegida, sin cambiarla) y sin servicios de pago en vivo.
**Files:** Modify `server/screen-pilot-plan.ts` (el prompt pide `say` cortos y naturales al empezar, ante cada cambio importante y al terminar), la rama `screen_pilot` del servidor (cada `say` se publica en el hilo del agente como avance hablado mientras la herramienta sigue), `src/lib/spoken-reply-stream.ts` (los avances se leen con la voz del agente por `/api/tts/speak`, frase a frase); Tests `server/screen-pilot-voice.e2e.test.ts`, `src/lib/spoken-reply-stream.test.ts`.
**Interfaces — Consumes:** Task 6 (`said`), Task 8.
- [ ] Prueba e2e: durante un encargo, el primer `say` llega al hilo antes de que termine la herramienta; la app lo pide a `/api/tts/speak` con la voz del agente; si la persona habla (interrupción del turno), la voz se calla y el piloto se detiene antes de la siguiente línea (`stopped`), y lo nuevo que dijo pasa a ser el encargo siguiente; nada se dice dos veces.
- [ ] Correr → FALLA. Implementar. Correr → PASA. Commit.

### Task 11: Entender la voz más rápido (como Freefall)
Medido en el código: Freefall cierra la frase con 500 ms de silencio (`audio/vad.py`, por debajo cortaba palabras), transcribe ya en esa pausa (`audio/early.py`) y, mientras la persona sigue hablando, revisa cada 1 s el texto parcial (mínimo 4 palabras) con el modelo rápido (pregunta `intent_complete`, umbral 0,7) para empezar a actuar antes de que termine (`audio/voice.py`); el texto final llega después y corrige el rumbo. Unelora hoy: el ayudante de voz de la Mac ya da textos parciales (`shouldReportPartialResults`), pero en modo llamada espera 900 ms de silencio (`--endpoint-ms 900`) y el agente solo arranca con el texto final.
**Files:** Modify `electron/talk-main.mjs` y quien pase `endpointMs: 900` (bajar a 500), `electron/speech-transcript.mjs`; Create `electron/early-intent.mjs` (decide sobre el parcial: primero las órdenes rápidas locales de `quick-commands.mjs`, si no, el modelo rápido del servidor); Modify `electron/talk-session.mjs` (manda el encargo provisional en cuanto el parcial está completo y la corrección con el final); Tests `electron/early-intent.node-test.mjs`, `electron/talk-session.node-test.mjs`.
**Interfaces — Produces:** `createEarlyIntent({ decide, minWords = 4, everyMs = 1000, threshold = 0.7 }) → { partial(text, at): Promise<string | null>, final(text): { same: boolean } }`.
- [ ] Pruebas: «abre Safari y busca el clima de Miami» como parcial dispara el encargo antes del texto final; «abre» solo (menos de 4 palabras) no dispara; si el final dice otra cosa («… no, mejor Chrome»), se manda la corrección y el piloto, que ya empezó, la recibe como encargo nuevo (`stopped` y vuelta a empezar); una orden rápida reconocida localmente no espera al modelo; el fin de frase llega a los 500 ms de silencio, no a los 900.
- [ ] Correr → FALLA. Implementar. Correr → PASA. Medir en el fixture de la Task 9: del fin de la frase a la primera acción, antes y después.

### Task 12: Con los lentes
Yuny quiere usarlo con sus lentes DM-01. VisionClaude no sirve para ellos (solo trae el SDK de Meta), así que se usa la conexión que ya tiene la app de Unelora del iPhone (rama `iphone-37`: `GlassesCommand.swift`, `CallVoice.swift`, audio por Bluetooth). Las reglas siguen: los lentes no toman fotos por su cuenta, solo cuando Yuny lo pide, y la voz elegida no cambia.
**Files:** Modify la llamada con el agente del iPhone (`ios/Sources/…/CallVoice.swift` y donde se arma la llamada) para que lo dicho por el micrófono de los lentes llegue al mismo agente con el parcial temprano de la Task 11 (reconocimiento en el iPhone), y para que los avances hablados de la Task 10 suenen en los lentes; Tests en `ios/Tests` con un lente falso.
- [ ] Pruebas: un encargo dicho por los lentes («en la Mac, abre MetaTrader») llega como `screen_pilot` del mismo agente; el primer avance hablado suena por la salida de audio de los lentes; hablarle encima calla la voz y detiene el piloto; ningún paso pide una foto a los lentes salvo que Yuny diga «toma una foto».
- [ ] Correr → FALLA. Implementar. Correr → PASA. La instalación en el iPhone se hace solo con su OK (corta llamadas).

### Task 13: Visión en vivo de los lentes, como la de la Mac
Medido en el código (`iphone-37`): los DM-01 no dan video en vivo. Su SDK (`QCSDKCmdCreator.h`) solo toma fotos y videos que se guardan en los lentes y se bajan por su Wi-Fi. La app ya tiene «vista en vivo» (`ios/App/GlassesLook.swift`): se enciende solo cuando Yuny dice «mira» y se apaga con «deja de mirar» (`LensAgent.swift`). Pide una foto, la baja, espera 1 s fijo y repite; cada foto va a `PhoneSight` en el teléfono y la más nueva acompaña lo que Yuny dice. Lo que falta para que se parezca a la Mac (Freefall): que la imagen llegue lo antes posible y que al agente solo le llegue cuando cambió.
**Files:** Modify `ios/App/GlassesLook.swift` (pedir la foto siguiente apenas llega la anterior, sin la pausa fija de 1 s, con los mismos frenos de batería y fallos de `LiveLook`); Create `ios/Sources/CompanionCore/FrameGate.swift` (copia de `app/Sources/FreefallClient/FrameGate.swift` de Freefall con su atribución MIT); Modify quien manda la foto al agente para que, durante una conversación con la vista encendida, el agente reciba la imagen nueva solo si cambió (o cada 10 s si no cambió) y siempre la más nueva con cada cosa que Yuny dice; Tests `ios/Tests/CompanionCoreTests/FrameGateTests.swift`, `GlassesLookTests`.
- [ ] Pruebas: dos fotos iguales → la segunda no se manda al agente; una foto con algo nuevo → se manda; sin cambios durante 10 s → se manda una; «deja de mirar» detiene el ciclo antes de la foto siguiente; con la vista apagada no se toma ninguna foto (regla del dueño); poca batería apaga la vista y lo dice.
- [ ] Correr → FALLA. Implementar. Correr → PASA. Medir en los lentes reales, con OK de Yuny para instalar, los segundos por foto antes y después (el registro `live view: photo N took X s`).
