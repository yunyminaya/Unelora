# Los lentes como cámara de Unelora

Elige en tu chat un agente que pueda analizar imágenes. En iPhone toca **+ → Estado de las gafas**. **Puente listo** indica que se recibió un nivel de batería válido. En Android toca **Lentes Unelora → Batería**.

## Primera prueba

1. Pon un papel con una palabra delante de la cámara. Abre la pantalla de voz y toca **∞** en iPhone o **Continuo** en Android.
2. Di «Une, mira esto y lee la palabra». El agente recibirá una foto nueva junto con la petición. Comprueba que leyó correctamente.
3. Cambia el papel y di «Une, vuelve a mirar». Comprueba que la respuesta cambió.
4. Detén el modo continuo. Si empezaste una grabación en los lentes, detenla por separado.

| Di | Acción |
| --- | --- |
| Une, foto | Solicita guardar una foto en los lentes |
| Une, graba | Inicia un video |
| Une, para de grabar | Detiene el video |
| Une, graba audio | Inicia la grabación de sonido |
| Une, detén el audio | Detiene la grabación de sonido |
| Une, batería | Consulta la carga |
| Une, archivos | Consulta cuántas fotos, videos y audios hay |
| Une, versión | Consulta el firmware |
| Une, modo traductor | Traduce al español las frases reconocidas por turnos |
| Une, para de traducir | Sale del modo traductor |
| Une, mira esto y traduce el letrero | Solicita al agente que traduzca una imagen nueva |

En modo traductor se procesan las frases sin decir «Une» cada vez. El reconocimiento depende del idioma del teléfono. El modo de voz usa fotos a petición y no transmite video continuo.

## Mapa y pantalla

En **Ruta** o **Navegar a pie** escribe un destino y activa las indicaciones en Apple Maps o Google Maps.

Cuando el teléfono detecta una pantalla de presentación compatible, Unelora muestra un menú con órdenes de voz. Para ver también respuestas habladas y traducciones, activa la opción de pantalla externa en el teléfono. La conexión de audio Bluetooth por sí sola no permite mostrar texto.

Se probaron el menú del chat en el simulador de iPhone y el arranque y el menú en una pantalla externa simulada de Android. Quedan por verificar la cámara, el micrófono y la pantalla física. Los paquetes de Android y Wear OS son compilaciones de desarrollo.

El [SDK para Android](https://github.com/ebowwa/HeyCyanSmartGlassesSDK/tree/f76a8bf40928d96387d1cc28984e7a29a9cd7ad1/android) tiene el identificador de archivo Git 179925cb9bdceb8d697744684f9f9eaa2c4c601f.
