<!-- doc: channels
     title: Channels
     family: manual
     status: current
     covers: channel
     audience: user
     updated: 2026-12-24
-->
# Channels

How people reach your agents from Feishu or DingTalk, and who is let in.

## What it is

A **channel** is one app on a chat platform — a Feishu app, a DingTalk app — that opens into
your sandbox. Once it is connected, a message in that chat is a message to an agent, and the
reply comes back in the same chat. A conversation there is a **group chat** or a private chat.
The same person is one person across every channel, so an approval given in one counts in
another.

A message in a group chat is not always an order: with the group rule *only when addressed*, a
message that names nobody is kept as context and not answered. Check the rule in Settings →
Channels.

## How to do it

### In the app

- **Connect a channel:** Settings → Channels → *Add channel*, choose `feishu` or `dingtalk`,
  and paste the app credentials from that platform's developer console. A channel with its
  credentials in place connects at once, without a restart.
- **Choose who answers:** each channel row has a default agent, the one that answers a message
  that names nobody, and a group rule: *groups: only when addressed* or *groups: answer all*.
- **Allow messages only:** In Settings → Channels, expand channel management and allow a
  contact to message this connection’s default agent. This requires a default agent in the
  connection’s shared sandbox. Revoke messaging there at any time. Contacts cannot sign in
  or answer approvals. To link your own account, use a code for your existing member.
- **Let people in:** Organisations use their configured sign-in channels by default. To issue codes,
  sign in again as an admin and choose Settings → Team → People → *Allow invite code sign-in*.
  Member codes work once and default to 15 minutes. Admin invitations and recovery use a
  16-character code shown once, valid on the web for 15 minutes. Turning codes off cancels
  pending codes for both web and chat. Turning them back on never restores those codes.
  Signed-in members stay signed in.
  People who wrote before they were let in wait under Settings → Channels → *Waiting to be let
  in*; one click lets them in.
- **Let an organisation's people in:** on an organisation installation, Settings → Team → People
  → *Directory* shows the departments synced from the channel, closed, with a head count each.
  *Sync the directory now* reads it again; it also refreshes daily. Open a department to see its
  people and where each stands: *Listed*, *Asked to join*, *Active* or *Left*. Choose a role and
  press *Activate* beside a person, or *Activate the N listed now* for a whole department, with
  its sub-departments if you tick that. The person is on the team at once: a message from them in
  the channel is theirs, their own sandbox is made with one assistant in it if their limit allows one (a
  few sandboxes start at a time when a department is activated), and they sign in through the
  channel whenever they come. When a sandbox made at their activation is ready, their assistant
  writes to them in the channel with the address to open; a sandbox made when they first open
  the page sends nothing, since they are already there. A department's press first says how many sandboxes it
  starts and how much memory that asks of the cluster, and starts nothing until you confirm.
  *Sandboxes made at activation* then counts them as ready, starting, queued and failed, with the
  platform's reason; *Retry* starts a failed one again, and *Tell them again* writes to somebody
  the channel could not reach. Somebody who signs in before being activated sees "Waiting for an admin to
  approve" and waits on the *Requests* page of Organisation admin. Each request shows their
  department and job title, whether the directory lists them, whether they were declined or
  removed before, and what access they would get; declining can carry a reason, which only Admins see. In DingTalk and Feishu a private message tells the
  Admins who asks to join, with a link to the page, and once more after a day if nobody answered; an Admin can turn
  private alerts off in Organisation admin. The person gets a message when they are approved or
  declined, and their waiting page changes by itself. Somebody the
  directory lists who writes to the channel directly before being activated is told the same and
  is the same request; somebody it does not list is told so, and makes none.
- **Connect a service:** Settings → Channels → Connectors → *Connect* links an outside service,
  such as Notion, for the agents to use.
- **Take one sign-in away:** Settings → Team → People → *Sign-ins (N)* under a person lists each way they
  sign in — the channel or the browser, and its id — with *Revoke…* on one that no longer works, or on any one
  of several. It asks "Remove <sign-in> from <name>? They remain a member." and *Revoke this sign-in* ends it:
  whatever that sign-in had open stops at once, and the person keeps their role and every other way in. A
  person's only sign-in goes by removing the person, and the only Admin keeps one that works. Admins only.

### In a chat

- `bind <code>` (or `绑定 <码>`) — join by direct message with a member code when enabled.
- `@name <message>` — talk to one agent you can reach; any other message goes to the default
  agent, or, in an organisation, a direct message goes to your own agent.
- `/help` — list every command this chat understands.
- `看板`, `团队`, `定时` — the board, the agents, and what runs by itself.

### From the command line

There is no channel command yet: channels are set up in Settings → Channels, which saves their
credentials in `~/.agentbox/config.json`.

## Where to see the result

- Settings → Channels: each channel and whether it is connected.
- The chat itself: in a Feishu group, the reply is a thread under your message.
- Settings → Team: each person and their role — viewer, driver or admin. On your personal
  installation, the desktop app on your computer, the one person is you, the Owner (机主).

## Limits

- When an agent takes what you asked in a chat to the background, it says so at once, and the
  result comes back to the same chat or topic when the work ends — LumenBox delivers it, whether or
  not the agent remembers to. That holds across a restart of LumenBox; if the restart lost the work
  itself, the chat is told so and you can ask again. An answer that needs no background work is
  not held up by a routine or by other work the agent has in progress.
- Being listed in the directory lets nobody in, and activating a department is done once, for
  the people it lists at that moment: somebody who joins it later is *Listed* until an Admin
  activates them.
- When a sync no longer lists somebody who was let in by activation, the sign-in through that
  channel ends and they are shown as *Left*. Somebody who also signs in another way keeps that
  and their role; somebody with no other way in can no longer sign in. Their sandboxes and files
  are kept until an Admin decides in the People list. People let in another way, and the only
  Admin, are never signed out by a sync.
- A sync that would end many sign-ins at once changes nobody: when it lists nobody, lists fewer
  than half the people the last one did, or would end more than 5 people and more than a tenth
  of those activated. The Directory block then says "The directory no longer lists N activated
  people; nothing was changed" with their names, and an Admin presses *They have left* or *The
  list is wrong; change nobody*.
- A department is activated as *Gives work* or *Watches*. An Admin is made one person at a time.
- A channel's id is chosen once; it becomes part of the name of everyone it lets in. Its
  display name and default agent can change at any time.
- *Add channel* offers Feishu and DingTalk.
- A diagram an agent draws in its reply shows on the LumenBox page only. A chat gets the diagram's
  title and description in words.
- Signing in with Feishu or DingTalk requires a public address (`AGENTBOX_PUBLIC_URL`).
  Only accounts on the roster can enter. A verified employee outside the roster sees a pending
  request in the browser or app and can sign in again after an Admin approves it. For Feishu,
  grant the app Contacts access to read employees and their department membership so it can
  verify applicants. DingTalk needs permission to read contact profiles and member information.
  Register `<public address>/auth/<channel id>/callback` as the login redirect address.
  WeCom has no channel yet.
- A personal installation has only you. Inviting a person, letting someone in who wrote,
  adding a person by hand and syncing a directory are all refused there, with the sentence
  "This is your personal installation; it has only you. To work with others, join or create
  an organisation." People are let in on an organisation's installation, where Admins
  (管理员) run them.
- Each Feishu app gives the same person a different id, so you are a new id in every Feishu app
  you talk to, and in DingTalk and each browser too. On a personal installation, Settings → Team
  → *Code for another account of mine* makes a code; send `bind CODE` from the other account, or
  sign in with it in a browser, and that account is you, the Owner. Nobody is added.
- A desktop installation from before personal installations may list you several times, once
  per app. Settings → Team then shows *See whether these are all me*: each entry with its
  channel and when it last wrote, and what a merge would change. Merge only if every one is
  you; the app restarts, and you are the Owner with every account. Nothing changes until you
  confirm.
- If they are not all you, answer *These are not all me*. Nothing changes and nobody is
  removed; Settings → Team then says that several people use the installation on this computer,
  and that people work together in an organisation installation, which runs on a server with its
  Admins. Moving is up to you; nothing is moved for you.
- In DingTalk, an approval arrives as a card only when a card template is set up. Without one,
  you answer by typing the reply word.
- What happens to an approval or a question already in a chat when it ends somewhere else
  (answered in the app, expired, or withdrawn with its work) depends on the chat app:

  | Chat app | The card after it ends | Limits |
  |---|---|---|
  | Feishu | Rewritten in place: grey, no buttons, and how it ended. | Feishu rewrites a card only for a limited time after it was sent. After that the card stays as it was. |
  | DingTalk, with a card template | Rewritten in place: the title and text say how it ended. The buttons disappear only if your template hides them when its `ended` variable is `true`. | Only approvals are cards; DingTalk keeps a card rewritable for a limited time. |
  | DingTalk without a template, Telegram, and any request sent as plain text | Cannot be rewritten. One short line follows in the same chat saying how it ended. | No line follows when it was answered in that same chat: the reply already said so. |

  When a rewrite fails, the card stays as it was sent, the failure is in the app's log, and a
  press on the old card is answered with "no longer waiting". The request itself has ended
  either way. This still holds after the app restarts.

## Next

- [Approvals](approvals.md): answering a request from a chat.
- [Tasks and records](tasks-and-records.md): what a chat request becomes.
- The [chat commands](reference-commands.md) reference: every command, generated from the code.
