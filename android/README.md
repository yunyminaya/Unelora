# Unelora companion (Android, tablet and Wear OS)

Your bots keep running on the computer. This is the Android phone or tablet you
watch them from, answer their approvals on, and send them the next thing, plus a
Wear OS watch app for the quick answers. It mirrors the iOS app and Apple Watch
app in [`ios/`](../ios/README.md) and talks to the same server API.

## Status

Phase one, built in CI and not yet tried on a device:

- Pairing by QR code (`unelora pair --phone android`), by an `unelora://pair` or
  `https://<host>/pair#code=…` link, or by typing an address and code.
- The roster of bots, their open threads and rooms, a paged chat with live
  replies streaming in, and a composer.
- Approvals and questions answered with one tap, in the chat and in Updates
  (what waits on you, what is working, what to review).
- A two-pane layout on tablets and unfolded foldables.
- The Wear OS app: the asks waiting on you with their choices, each agent with
  whether it is working, a dictated message to one agent or to everyone.
- The screen pilot (Android 11 and later): asked by voice, the bot sees the
  phone's screen and its named views, and its orders run while it is still
  writing them. It asks before sending, paying or deleting, and before Enter
  in a chat or mail app.

Not yet: the end-to-end encrypted relay for reaching the computer from anywhere,
push notifications, attachments and sharing, widgets, the computer and browser
view, live calls, and dictation on the phone.

## Security

The phone keeps its bearer token in the Android Keystore (AES-GCM, key never
leaves the Keystore) and refuses any route that would send it unencrypted. It
connects only over HTTPS or over Tailscale to a `*.ts.net` MagicDNS name, which
WireGuard already encrypts. Home-network (LAN or Bonjour) addresses in a
pairing link are skipped, and the app says why instead of trying them. The
network security config allows cleartext only to `ts.net` as a second guard.

The watch never holds the token. It reads a small snapshot the phone puts on
the Wearable Data Layer (agents, and asks with their choices, no transcripts)
and sends commands back that the phone runs. The phone checks that an answer is
one of the choices the ask still offers before sending it.

## Layout

| Module | What it is |
| --- | --- |
| `core` | Plain Kotlin: models, pairing and route policy, the REST and event-stream client, state folding, Updates, and the watch protocol. Tested on the JVM against the fixtures in `ios/Tests/CompanionCoreTests/Fixtures`. |
| `app` | Phone and tablet app, Jetpack Compose. |
| `wear` | Wear OS app, Compose for Wear OS. Same application id as `app`, which the Data Layer requires. |

## Build

Needs JDK 17 and the Android SDK (platform 35).

```sh
cd android
./gradlew :core:test :app:assembleDebug :wear:assembleDebug
```

The debug APKs land in `app/build/outputs/apk/debug/` and
`wear/build/outputs/apk/debug/`. The `Android` workflow builds both on every
pull request that touches `android/` and keeps them as an artifact. Install the
phone APK on the phone and the wear APK on the watch, both from the same build,
so they share a signing key.
