# Phone numbers for bots (Twilio)

Give any bot a Twilio number. People text it (SMS or WhatsApp) or call it, and that bot answers. Each bot can
have its own numbers, several bots can each have one, or none need one: it is chosen per bot.

## Set it up

1. Open a bot's **Settings** and find **Phone number**.
2. The first time, paste your Twilio **account SID** and **auth token** and press **Connect Twilio**. This is done
   once for the whole server.
3. Choose one of the account's numbers, say who may reach it (a list of numbers, or empty for anyone), add a
   greeting for calls if you like, and press **Give this number**.

Unelora points the number's messages and calls at this server for you; there is nothing to set in Twilio's console.
**Take back** frees the number, and **Disconnect Twilio** frees every number and forgets the account.

The server needs a public https address for its webhooks (your own domain, `--tunnel` or `OMB_WEBHOOK_PUBLIC_URL`):
Twilio cannot reach a server that only this computer can open.

## What protects it

- Only the owner and admins can connect an account or give a number. Teammates and paired phones cannot.
- The auth token is kept in `phone-lines.json` (mode 600) on this server, is never shown in the app again, and is
  only ever sent to `api.twilio.com`.
- Every message and call must carry Twilio's signature for this server's own address and this account. Anything
  else is refused before it is read.
- A bot answering a phone works like the Bot API from outside: it is told the message came from outside, runs
  without a shell or tools of its own, and anything that needs an approval waits for you in the app. A phone caller
  never acts as you.
- Each caller has a conversation of their own with the bot, and may reach a number at most 30 times an hour.
- Choose who may reach each number; a number not on the list is ignored, and its calls are rejected.
- Deleting a bot takes back its numbers.
