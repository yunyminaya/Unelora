# Telegram

Let a bot answer the people who write to a Telegram bot of yours. It uses Telegram's official Bot API, so there is no
risk to your own Telegram account. To talk to the bot yourself, use the Unelora app on your computer or phone.

## Set it up

1. In Telegram, open **@BotFather**, send `/newbot`, and choose a name and a username ending in `bot`.
2. Copy the token @BotFather sends you.
3. Open a bot's **Settings** in Unelora, find **Telegram**, paste the token and press **Link Telegram**.

Telegram checks the token, and the card shows the Telegram bot's username. Share that username (or the link
`t.me/<username>`) with your customers.

- Each contact gets a conversation of their own, which you can read in Unelora. After a day without messages from
  them, their next message starts a new one.
- `/start`, which Telegram sends when someone opens the bot, reaches the bot as a greeting.
- Groups and channels are never read or answered.
- Each contact can start at most 30 replies an hour; more messages are left unanswered.
- Long replies arrive in several messages.

**Unlink** stops answering and deletes the token from this server. If you revoke the token in @BotFather, the card says
Telegram no longer accepts it; paste the new one. Deleting a bot unlinks it.

## Whose request it is

Whoever writes is a stranger, so each contact's conversation is fenced and confined, the same as on WhatsApp
([whatsapp.md](whatsapp.md)) or a phone line ([phone-lines.md](phone-lines.md)): the bot asks before every action, with
none of its saved allowances, and nothing a contact writes acts as you. When a step needs your approval, the contact is
told once that the bot is checking, and the reply goes out when you answer the card in Unelora.

## What protects it

- Only the owner and admins can link or unlink. Teammates and paired phones cannot.
- The token is kept in `telegram/links.json` under the data folder (mode 600). It is never shown in the app again,
  never logged, and only ever sent to Telegram.
- Unelora asks Telegram for new messages (long polling), so nothing on this server has to be reachable from the
  internet.
