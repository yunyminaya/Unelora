# Piloto de pantalla en vivo (como Freefall), por voz

## Para qué
Yuny le habla a Unelora y el agente maneja la Mac viendo la pantalla en vivo y actuando mientras piensa, con la rapidez de Freefall (github.com/yunyminaya/freefall, MIT). Hoy cada paso es una vuelta completa: captura, el modelo piensa, un clic, otra captura.

## Qué se toma de Freefall (leído en su código, commit 67d3757)
- Pantalla en vivo: hasta 4 imágenes por segundo; se manda solo lo que cambió (cuadrícula de luminancia de 256x160, umbral de 6) y, si nada cambia, una cada 1 o 2 s; reducida a 1280 px, JPEG 0,7 (`Capture.swift`, `FrameGate.swift`).
- Ejecución por línea: el modelo escribe una orden por línea y cada línea va a una cola en cuanto está completa; un solo despachador la pasa por la seguridad y la ejecuta en orden; una línea rechazada descarta las siguientes; `done` termina el turno (`brain/loop.py`).
- Esperar a que la pantalla reaccione después de cada acción que cambia algo, con un tope de 1,5 s, y empezar el turno siguiente con la imagen más nueva.
- Modelo rápido para decisiones pequeñas y riesgo (umbral 0,6, tiempo máximo 2,5 s); lo que no mueve nada no se consulta.

## Objetivos
- Por voz: lo que Yuny dice en la app de la Mac (y desde el iPhone o los lentes) llega al piloto.
- Una herramienta para todos los agentes: «haz esto en la pantalla».
- Con el modelo elegido en Unelora, sin servicios en vivo de terceros.
- Topes: 200 pasos, Esc dos veces para todo, tocar el mouse lo pausa, el modo privado se respeta, y enviar, borrar, pagar o escribir contraseñas se pregunta por voz.

## Fuera de alcance
- El modo Live de Gemini u OpenAI Realtime (voz y pantalla en la nube).
- Windows y Linux en esta primera entrega: después, con el mismo protocolo.

## Enfoques considerados
- A (elegido por Yuny): piloto propio dentro de la app de la Mac. Comparte memoria y agentes y usa las herramientas que ya existen para manejar la Mac.
- B: meter Freefall en Python tal cual. Se tiene antes, pero es otro programa y no comparte memoria.

## Decisiones mías (corregibles)
- El piloto vive en el proceso principal de la app de la Mac, donde está la pantalla; las capturas no salen de la Mac salvo la imagen de cada turno al modelo.
- La captura se hace con lo que la app ya usa para manejar la Mac, con el filtro de cambios portado a JS; si el ritmo no alcanza, se agrega una ayuda nativa con ScreenCaptureKit.
- Las órdenes son las de Freefall en texto (`click`, `type`, `press`, `scroll`, `drag`, `wait`, `say`, `done`) más clic sobre elementos de accesibilidad (`click #7`).
- El modelo se llama en flujo (streaming) a través del servidor de Unelora, que ya tiene los modelos configurados; las claves no viajan a la Mac.
- Atribución MIT en cada archivo adaptado, como en `screen-commands.mjs`.

## Para el constructor
Formato exacto del flujo entre el servidor y la app, la ayuda nativa si hace falta, y las pruebas con una pantalla falsa (fixture aislado, nunca contra la Mac real).
