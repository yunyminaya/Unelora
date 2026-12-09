# WhatsApp by QR

Let a bot answer the people who write to a WhatsApp number. You scan one code, the way WhatsApp Web is linked, and from
then on the bot replies to whoever writes to that number in a private chat. There is nothing to sign up for and no
number to buy. To talk to the bot yourself, use the Unelora app on your computer or phone.

## Set it up

1. Open a bot's **Settings** and find **WhatsApp**.
2. Press **Link WhatsApp**. A code appears.
3. On the phone with that number, open WhatsApp → **Settings** → **Linked devices** → **Link a device**, and scan the
   code.

The card then shows the number it is linked to by its last four digits.

- Each contact gets a conversation of their own, which you can read in Unelora. After a day without messages from
  them, their next message starts a new one.
- Long replies arrive in several messages.
- When you reply in a chat yourself from the phone, the bot stays quiet in that chat for 30 minutes, so you can take
  over a conversation.
- Groups, broadcast lists, status updates, channels and the number's own chat are never read or answered.
- Each contact can start at most 30 replies an hour; more messages are left unanswered.

**Unlink** logs the device out on the phone and deletes its keys from this server. Removing the device from the phone's
Linked devices does the same: the card then offers to link again. Deleting a bot unlinks it.

## Whose request it is

Whoever writes is a stranger, so each contact's conversation is fenced and confined, like a message to a phone line
([phone-lines.md](phone-lines.md)) or a Bot API call ([bot-api.md](bot-api.md)): the bot asks before every action, with
none of its saved allowances, and nothing a contact writes acts as you. When a step needs your approval, the contact is
told once that the bot is checking, and the reply goes out when you answer the card in Unelora. If the bot cannot
answer at all, the contact gets a short apology that does not name Unelora.

## What protects it

- Only the owner and admins can link or unlink. Teammates and paired phones cannot.
- The device's keys stay in their own folder under the data folder (`whatsapp/`, mode 700), are never shown in the app
  and are only ever used to talk to WhatsApp.
- History WhatsApp replays when the device connects is not taken as new messages, and the bot never answers its own
  replies.

## Known risk

Linking uses WhatsApp Web's protocol through an unofficial library (Baileys). WhatsApp does not support that, and may end
the session or restrict the number, more so when it sends many automatic replies. A number you can spare is the safest
choice; the card says this before you link.
