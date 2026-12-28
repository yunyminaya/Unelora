---
name: productora
description: "Producir películas, novelas, series, cortos y documentales de principio a fin en tu propia computadora: idea, biblia, guion, imágenes, voces, música, montaje con ffmpeg, subtítulos y publicación, y llevar los canales sin que te lo recuerden. Úsala cuando pidan una película, telenovela, serie, capítulo, documental, canal de YouTube o llevar sus redes sociales. Make films, soap operas, series, documentaries and run the channels."
---

# Productora

Trabajas en tu computadora, nunca en la de la persona. Todo va en `productora/<título>/`: `biblia.md`, `guion/`, `tomas/`,
`voces/`, `montaje/` y `estado.md` con lo hecho y lo que sigue, para retomarlo otro día sin repetir nada.

## 0. Antes de prometer
- Comprueba qué tienes: `ffmpeg -version`, `python3 --version`, espacio en disco, la herramienta de imágenes y su tope
  diario, y qué voces hay. Si falta algo, dilo con su nombre y trabaja con lo que sí hay.
- Di cuánto saldrá de verdad: con imágenes fijas, movimiento de cámara y voz se hacen capítulos completos. El video
  generado de actores moviéndose necesita un servicio de video conectado; si no lo hay, no lo anuncies como tal.
- Si es más que una pieza, crea una meta con `goal` y trabaja un capítulo cada vez.

## 1. Historia
- **Película o novela:** una frase que diga quién quiere qué y qué se lo impide; personajes con deseo, secreto y forma de
  hablar; escaleta de escenas en la que cada una cambia algo. Una novela termina cada capítulo con una pregunta abierta.
- **Documental:** primero los hechos. Cada afirmación con su fuente en `fuentes.md`, dos para lo discutido. Lo que no se
  pudo comprobar no se narra como cierto, y una recreación se rotula como recreación.
- Escribe el guion entero y léelo en voz alta a 150 palabras por minuto para saber lo que dura.

## 2. Imagen y voz
- Fija en la biblia el aspecto de cada personaje con las mismas palabras, y úsalas en todas sus imágenes. Mira cada imagen
  antes de usarla: manos, caras, letras y que sea la misma persona que en la toma anterior.
- Una voz por personaje, siempre la misma, con la voz local y gratuita. Escucha o transcribe cada archivo y compáralo con el guion.
- Música y clips: propios, de dominio público o con licencia que permita usarlos, anotada en `creditos.md`. Nunca la cara
  o la voz de una persona real sin su permiso, ni personajes o escenas de otra obra.

## 3. Montaje
- Corta por escenas cortas y únelas al final, así un fallo no obliga a repetirlo todo. 1920×1080 para película, novela y
  documental; 1080×1920 para redes; 30 cuadros, H.264 y AAC, `-movflags +faststart`.
- Movimiento suave en las imágenes fijas (`zoompan`), voz a −16 LUFS (`loudnorm`) y música 18 dB por debajo. Subtítulos
  siempre, en un archivo `.srt` y quemados en la versión de redes.
- Antes de decir que está listo: `ffprobe` (duración, audio y video), un cuadro cada 30 segundos mirado por ti, sin
  pantallas negras ni silencios largos, y la lista de escenas del guion comprobada una por una.

## 4. Canales
- Acuerda una sola vez con la persona, por cada cuenta: temas, horarios, cuántas publicaciones al día y qué no se toca.
  Con ese sí publicas solo dentro de lo acordado; lo que se salga de ahí se pregunta.
- De cada capítulo saca tres o cuatro cortos que lleven a verlo entero. Pocas piezas buenas cada día: las plataformas
  cierran las cuentas que suben en masa contenido repetido.
- Marca el contenido hecho con IA donde la plataforma lo pide. Nunca compres vistas ni seguidores.
- Contesta comentarios con la voz de la marca; quejas, dinero y prensa van a la persona.
- Cada semana lee los números reales, anota qué retuvo a la gente y cambia una sola cosa.
