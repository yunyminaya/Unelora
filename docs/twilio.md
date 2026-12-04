# A phone number for your bot (Twilio)

`connector/twilio/bridge.ts` gives one bot a phone number: people text it (SMS or WhatsApp) or call it, and the bot
answers. A business can use it for its customers. Twilio sends each message and call to the bridge over HTTPS, so the
bridge must be reachable at a public HTTPS address (a reverse proxy or a tunnel in front of its port). It needs
Node.js 24.

1. In the Twilio console, buy or pick a number. Under its **Messaging** configuration, set "A message comes in" to
   `https://<your address>/sms` (HTTP POST); under **Voice**, set "A call comes in" to `https://<your address>/voice`
   (HTTP POST). For WhatsApp, point the WhatsApp sender's incoming-message webhook at the same `/sms` address.
2. In Bot settings, switch on **Bot API** and copy its address and key. **Leave "acts as owner" off**: the people who
   text or call are strangers.
3. Run `node connector/twilio/bridge.ts` with these in the environment:

| Name | Value |
|---|---|
| `TWILIO_ACCOUNT_SID` | the account SID (`AC…`) |
| `TWILIO_AUTH_TOKEN` | the account's auth token |
| `TWILIO_PUBLIC_URL` | the bridge's public `https://` address, exactly as entered in Twilio, without a path |
| `TWILIO_ALLOWED_FROM` | `*` to let anyone reach the bot, or the numbers that may (`+15551234567`), separated by commas |
| `TWILIO_LANGUAGE` | the language calls are heard and spoken in, such as `es-US`, `es-MX` or `en-US` |
| `TWILIO_GREETING` | what the bot says when it picks up (optional) |
| `TWILIO_MAX_PER_HOUR` | how many messages or calls one number may make an hour (default 30) |
| `TWILIO_PORT` | the port it listens on (default 3979) |
| `UNELORA_BOT_URL` | the bot's Bot API address |
| `UNELORA_BOT_KEY` | the bot's Bot API key |
| `UNELORA_TWILIO_STATE` | an absolute path for the list of conversations (no messages or keys are kept) |

What it checks: every request must carry Twilio's signature for the configured address and your account, or it is
refused before it is read; a request's own Host is never trusted. Each number has its own conversation with the bot,
shared between its texts and calls, and an hourly limit, because every message and minute is paid for. Logs show only
the last four digits of a number.

On a call, the bot greets, listens (Twilio turns speech into text), says "one moment" while the bot thinks, and speaks
the reply, then listens again; it hangs up after silence or if a reply takes more than about a minute. Messages go
through the [Bot API](bot-api.md), so they run confined and nobody can answer an approval. Twilio charges for the
number, each message and each minute.
