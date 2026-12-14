> Esta guía describe la integración anterior. Para la versión actual consulta [Lentes Unelora](lentes-unelora.md).

# Meta Ray-Ban glasses in Unelora

The iOS and Android companion apps can take a photo with Meta Ray-Ban glasses and
send it with the message to a bot, so Unelora sees what the person sees. The
reply is spoken by the voice the app already has.

## 1. Register the app with Meta

Only the person can do this, with their Meta account, in the Wearables Developer
Center (https://wearables.developer.meta.com):

- iOS: bundle id `com.unelora.mobile`, Team ID `M3BE3Z63JE`.
- Android: package `com.unelora.companion` and the signing key's SHA-1.
- Accept the Wearables Developer Terms, create the project and its release
  channel, and add the Meta account as a test user.
- Copy the Application ID and Client Token.

## 2. iOS

`ios/project.yml` carries two placeholder build settings:

- `MWDAT_META_APP_ID`
- `MWDAT_CLIENT_TOKEN`

Set them (edit `project.yml` or pass them to xcodebuild) before building. The
Info.plist derives the `MWDAT` dictionary and Bluetooth usage strings from them.
The target now requires iOS 17.2 (the minimum of the Meta SDK 0.9.0).

The chat's + sheet has **Gafas Meta Ray-Ban**: the first tap starts the Meta AI
registration/permission flow, and the next one captures a frame and attaches it
as `Glasses.jpg`.

## 3. Android

Put the credentials in `android/gradle.properties` (or pass them with `-P`):

```
mwdat_application_id=...
mwdat_client_token=...
```

The manifest reads them as `${mwdat_application_id}` and `${mwdat_client_token}`.
The chat has a **Gafas** button beside the composer: the first tap opens Meta AI
registration/camera permission, and the next one attaches and sends the photo.

## Continuous conversation, live camera and glasses display

iOS: in Walkie, choose Unelora and tap the infinity button. The glasses camera
streams with an on-screen live preview; the phone listens, detects the end of
your sentence, sends it with the latest glasses frame as `Glasses.jpg`, reads
the answer aloud, shows it on the glasses display (MWDATDisplay) and listens
again. The same button stops it. The glasses display also shows replies from a
hold-to-talk message.

Android: in the chat with Unelora, **Continuo** keeps the glasses camera open
with a live preview and saves a frame for each spoken turn; **Gafas** takes a
photo. Answers are spoken through the glasses Bluetooth audio and shown on the
glasses display (text only, 5 seconds).

## Quick actions with the glasses

In iOS the + sheet and in Android the row above the composer:

- **Leer / Traducir / Resumir**: capture a frame and send it with the
  instruction already written.
- **Stock / Proveedor / Precio**: look at the product in vendoto, search CJ
  suppliers or compare prices.
- **Publicar / Cotizar / Pedido / Inventario / Comprobante**: create a social
  post, a quote, a Vendoto order, count inventory or register a receipt.
- **Guardar persona** and **¿Quién es?**: store a consented face and name, and
  send the current frame with the saved photos so Unelora says who it is. In
  continuous mode the saved people are sent with every turn so the name comes
  first when one matches. Only people registered with their permission;
  strangers are not identified.
- **Mi ubicación**, **Abrir mapa**, **Ruta**, **Compartir ubicación**, **Casas y
  terrenos**, **Clientes y entregas**, **Sitios** and **Aviso por zona**: ask
  for the phone's location permission (only for map, nearby places and routes)
  and send coordinates to Unelora; iOS shows a native MapKit sheet and Android
  opens the phone's maps app.
- **Emergencia**: asks Unelora to share the location and alert Cristina at
  +1 614 956 8339.
- **Casa**: ask Unelora to review connected cameras and sensors.
- **Modo transmisión**: put Unelora in live-assistant mode for YouTube,
  Instagram, TikTok and Keeloke (comments, viewers, replies, orders, summary).

## Pending outside the repository

- Meta Wearables Developer Center registration (Application ID and Client
  Token) by Yuny: without it the glasses SDK cannot connect on a real phone.
- Platform sessions (TikTok, Instagram, YouTube, Keeloke) started in Unelora's
  browser for the live mode.
- Photos and names of the consented people to register.
- The live call remains audio-only.
