# Slack with your own app

`connector/slack/bridge.ts` lets people on a list talk to one bot from Slack. It opens the connection itself
(Socket Mode), so nothing has to be reachable from the internet. It needs Node.js 24.

1. Create a Slack app with Socket Mode on. Bot scopes: `app_mentions:read`, `im:history`, `chat:write`. Events:
   `app_mention`, `message.im`. Make an app-level token with `connections:write` and install the app.
2. In Bot settings, switch on **Bot API** and copy its address and key.
3. Run `node connector/slack/bridge.ts` with these in the environment:

| Name | Value |
|---|---|
| `SLACK_APP_TOKEN` | `xapp-…` |
| `SLACK_BOT_TOKEN` | `xoxb-…` |
| `SLACK_ALLOWED_USERS` | Slack member ids, separated by commas |
| `UNELORA_BOT_URL` | the bot's Bot API address |
| `UNELORA_BOT_KEY` | the bot's Bot API key |
| `UNELORA_SLACK_STATE` | an absolute path for the list of conversations (no messages or keys are kept) |

A message goes through the [Bot API](bot-api.md), so it runs confined and nobody in Slack can answer an approval.
**Leave "acts as owner" off for this key**: with it on, everyone on the list works at the bot's own level.
Replies are text only. Messages sent while the bridge is off are not answered.
