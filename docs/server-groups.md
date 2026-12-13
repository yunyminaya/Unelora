# Server groups

A server group joins the coordinators of two or more of the owner's own servers, for example one server per company
("Tapicería Pedro", "Pescadería María"), so they can talk to each other. It is for one owner's servers only. A client's
install is never joined to the owner's, and nothing in a group reaches the owner's repository.

Open it under **Settings → Advanced → Server groups**. Admins only, like the routes.

## Joining two servers

1. On the first server choose **Open a group** and type the group's name and this server's name. It makes a code.
2. On the second server choose **Join a group**, paste the code and type that server's name.

The second server calls the first once, at `/hooks/api/server-link` on its webhook receiver. Each side then makes a
key for its own coordinator and gives it to the other, and each adds the other's coordinator as a teammate on another
server ([remote teammates](bot-api.md)), named `<server name> · <group>`.

- **One use, 15 minutes.** A code is 32 random bytes. Only its hash is kept. It works once, and at most 20 are
  waiting at a time.
- **Encrypted only.** Both servers must be reachable over https or through Tailscale (`*.ts.net`). A server on a home
  network over plain http can't open or join a group. A bare `100.x` address isn't accepted, since internet providers
  use that range too.
- **Conversation only.** The key a group makes is a link key. It talks to that coordinator alone, works even when the
  coordinator's own Bot API is off, and never acts as the owner, even when the coordinator's own key is set to act as
  them. It can't continue or read a thread the owner started. No repository key, folder grant, terminal or other
  permission travels with it.
- **A server stays apart unless you join it.** Nothing is joined by default, and a server joins only the groups you
  open or join on it.
- **Leaving.** **Leave** on either server ends its key there and removes the other coordinator as a teammate. The other
  side's teammate then gets "wrong key" until it leaves too.

## A server at home

A server at home needs no open port and no public address. Install Tailscale on it and give its webhook receiver
its Tailscale name (`OMB_WEBHOOK_PUBLIC_URL=http://<name>.<tailnet>.ts.net:<port>`). Tailscale connects out on its own
and encrypts the traffic, so the other servers reach it without the router forwarding anything. A Mac works the same
way. A home server can open a group as well as join one.

## From the iPhone and the Apple Watch

- **iPhone:** Settings → Workspace → **Server groups** does the same as on the computer: open a group and copy its
  code, join with a code, leave, and the only-encrypted switch. Each linked server shows its name under its group.
  When this iPhone is paired with that server too, **Talk** switches to it, so you talk to its coordinator.
- **Apple Watch:** when the iPhone is paired with more than one server, the watch lists them under **Servers**. Tap
  one, then talk to its coordinator or any of its agents by voice, as before. Opening or joining a group stays on the
  iPhone or the computer, because a watch can't type or copy a code comfortably.

The phone sees only the other server's host name, never its key or address path.

## Only encrypted connections

**Only encrypted connections** refuses plain http to any teammate on another server, including ones added by hand
on a home network. https, Tailscale and this computer itself (`localhost`) still work.

- It is on for a new install.
- An install that already had teammates on other servers keeps working as before, with the switch off, until the
  owner turns it on.

## Not yet built

- Coordinators in a group warning each other about failures and security problems on their own.
- Turning such a warning into a task for the agent that fixes the repository. That stays on the admin's own install,
  as a draft pull request that nobody merges automatically.

The code is `server/server-links.ts`, link keys are in `server/bot-api.ts`, and the switch is in
`server/remote-teammates.ts`.
