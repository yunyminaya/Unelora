# Interactive views in the chat

A bot can answer with a small interactive view instead of text: a form to fill, a picker, a calculator, a chart. It
writes HTML with inline CSS and JavaScript in a fenced block marked `unelora-ui`, and the app draws it inside the
message. Nothing needs a new release: each view is written by the bot as it replies.

```unelora-ui
<button onclick="unelora.reply('Blue')">Blue</button>
<button onclick="unelora.reply('Green')">Green</button>
```

## What a view can and cannot do

- It runs in a sealed frame: an opaque origin with no access to the app, its storage, its cookies or your files.
- It loads and sends nothing: no network requests, form posts, popups, downloads or navigation. Everything it needs
  must be inline (images as `data:` addresses).
- `unelora.reply(text)` puts text (up to 2,000 characters) in your message box. It never sends: you read it and press
  Send.
- The frame grows to fit its content, up to 720 pixels. A view over 200 KB is not drawn.
- Phones, Slack and other channels show the block as code.

Known limit: Chromium's content policy does not cover WebRTC, so a view could still leak what you type into it through
a STUN request. It never sees anything else.
