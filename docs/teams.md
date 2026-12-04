# Microsoft Teams with your own bot

`connector/teams/bridge.ts` lets people on a list talk to one bot from Microsoft Teams. Teams sends each message
to the bridge over HTTPS, so the bridge must be reachable from the internet at a public HTTPS address (a reverse
proxy or a tunnel in front of its port). It needs Node.js 24.

1. In the Azure portal, create an **Azure Bot** (single or multi tenant). Note its **Microsoft App ID**, make a
   **client secret**, and set its messaging endpoint to `https://<your address>/api/messages`. Under Channels, add
   **Microsoft Teams**.
2. Make a Teams app for that bot (Teams Developer Portal → Apps → New app → App features → Bot, with the App ID) and
   install it for the people who will use it.
3. In Bot settings, switch on **Bot API** and copy its address and key.
4. Run `node connector/teams/bridge.ts` with these in the environment:

| Name | Value |
|---|---|
| `TEAMS_APP_ID` | the bot's Microsoft App ID |
| `TEAMS_APP_PASSWORD` | the bot's client secret |
| `TEAMS_TENANT_ID` | the tenant id for a single-tenant bot; leave unset for a multi-tenant one |
| `TEAMS_ALLOWED_USERS` | Entra object ids of the people who may write to the bot, separated by commas |
| `TEAMS_PORT` | the port it listens on (default 3978) |
| `UNELORA_BOT_URL` | the bot's Bot API address |
| `UNELORA_BOT_KEY` | the bot's Bot API key |
| `UNELORA_TEAMS_STATE` | an absolute path for the list of conversations (no messages or keys are kept) |

Every request must carry a token Microsoft signed for this bot and for the Teams service it came from; anything
else is refused before it is read. The bridge sends its own sign-in only to Bot Framework addresses over HTTPS.

A message goes through the [Bot API](bot-api.md), so it runs confined and nobody in Teams can answer an approval.
**Leave "acts as owner" off for this key**: with it on, everyone on the list works at the bot's own level. In a
channel, people write `@<bot name>`; in a chat with the bot, any message. Replies are plain text. Each person keeps
their own conversation with the bot.
