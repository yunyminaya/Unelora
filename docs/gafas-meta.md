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
The target now requires iOS 17 (the minimum of the Meta SDK).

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

## What this does not include

The live call is audio-only. Talking all the time while the glasses also send
video frames needs the live-call path to accept images; the photo-in-chat flow
works without it.

## Continuous conversation

iOS: in Walkie, choose Unelora and tap the infinity button. The phone listens,
detects the end of your sentence, sends it with the latest glasses frame as
`Glasses.jpg`, reads the answer aloud and listens again. The same button stops
it.

Android: in the chat with Unelora, the **Continuo** button beside the composer
does the same turn loop by voice; the **Gafas** button sends a photo. Android
continuous mode does not attach a frame on its own yet.
