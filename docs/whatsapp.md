# WhatsApp by QR

Talk to a bot from your own WhatsApp. You scan one code, the way WhatsApp Web is linked, and from then on you write to
the bot in your **Message yourself** chat and it answers there. There is nothing to sign up for and no number to buy.

## Set it up

1. Open a bot's **Settings** and find **WhatsApp**.
2. Press **Link WhatsApp**. A code appears.
3. On your phone, open WhatsApp → **Settings** → **Linked devices** → **Link a device**, and scan the code.

The card then shows the number it is linked to by its last four digits. Write to the bot in your **Message yourself**
chat (in WhatsApp, the chat with your own name). Its replies start with 🤖 and its name.

- Send `/new` (or `/nuevo`) to start another conversation; until then each line goes on in the same one.
- Long replies arrive in several messages.
- When the bot asks for an ordinary permission (run a command, edit files, send something), it says what it wants to
  do; reply **yes** (or **sí**) to allow it or **no** to deny it, as pressing Allow or Deny in the app would. A card the
  app holds for you in person (team setup, MCP servers, app settings, access to your computer, routines, skills) is
  answered in Unelora: the chat says so, and the reply arrives in WhatsApp once you have.
- Each line opens or continues a conversation you can also read in Unelora.

**Unlink** logs the device out on your phone and deletes its keys from this server. Removing the device from your
phone's Linked devices does the same: the card then offers to link again. Deleting a bot unlinks it.

## Whose request it is

A line in your Message yourself chat can only have been written on a phone signed in to your WhatsApp, so it is your
own request, and the bot works on it at its own level with its own tools, as it does when you write in the app. This is
the same as a Bot API key that acts as the owner ([bot-api.md](bot-api.md)), and it is allowed where that is: on a server
one person uses. Elsewhere (a team's Cloud, a shared or hosted workspace) the card says so and the bot answers nothing
from WhatsApp.

## What it never reads

Only the Message yourself chat is read. Messages anyone else sends you, your groups, and what you write to other people
are never read, answered or stored, and the bot never writes to anyone but you.

## What protects it

- Only the owner and admins can link or unlink. Teammates and paired phones cannot.
- The device's keys stay in their own folder under the data folder (`whatsapp/`, mode 700), are never shown in the app
  and are only ever used to talk to WhatsApp.
- History WhatsApp replays when the device connects is not taken as new requests, and the bot never answers its own
  replies.

## Known risk

Linking uses WhatsApp Web's protocol through an unofficial library (Baileys). WhatsApp does not support that, and may end
the session or restrict the number. A number you can spare is the safest choice; the card says this before you link.
