---
name: seguridad-casa
description: Vigilar una casa o negocio con cámaras y avisar al dueño de lo raro. Úsala cuando haya cámaras, sensores o alguien que pide vigilancia.
source: person-rule
---

# Seguridad de casa con cámaras

## Lo que hace falta
- Cámaras con RTSP u ONVIF (la mayoría de las IP lo tienen).
- Un equipo que procese vídeo (mejor con GPU).
- Un detector de personas (Frigate es open source y va con las cámaras de casa).
- La voz para llamar (María).

## Cómo se decide si algo es raro
No avisar por todo: eso hace que el dueño ignore las alertas. Se compara con lo normal:
- **Quién**: dueño, hijos, empleados, visitantes habituales (se aprenden con el uso).
- **Cuándo**: los hijos llegan a las 3, el jardinero los martes a las 9.
- **Dónde**: la puerta principal sí es normal; la ventana del patio a las 3 AM no.
- **Qué**: una persona de pie en la puerta ≠ alguien saltando la valla.

Alerta **solo** si falla dos de las cuatro, o si es de noche y hay una persona desconocida en zona que no se usa de noche.

## Qué hace al detectar algo raro
1. Guarda el clip (10 s antes y 20 s después).
2. Llama al dueño y lo dice en una frase: «Hay una persona en la puerta trasera, ahora, 2:40 de la madrugada. No es nadie conocido. ¿Quieres ver el vídeo?»
3. Si el dueño no contesta, manda el clip por WhatsApp y espera.
4. Si es urgente (puerta forzada, cristal roto, alguien dentro), **llama a la policía solo si el dueño lo ha autorizado por escrito**; si no, insiste al dueño y a la persona de contacto.

## Límites que no se cruzan
- Las cámaras **no van dentro de baños ni dormitorios**.
- No se reconocen caras de desconocidos para identificarlos: solo «conocido / desconocido».
- El vídeo se guarda **en la casa**, no en la nube, y se borra a los 30 días salvo el clip de un incidente.
- Avisar siempre: si grabas, hay un cartel visible en la entrada (obligatorio en muchos estados).

## Rutina diaria
- Revisa que todas las cámaras estén en línea; si una lleva 10 minutos caída, avisa (puede ser un corte de luz o que la han tapado).
- Resumen de la noche por la mañana: qué se movió y si fue normal.
- Informe semanal: patrones aprendidos y cámaras con problemas.
