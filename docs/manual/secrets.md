<!-- doc: secrets
     title: Giving an agent a key, a token or a setting
     family: manual
     status: current
     covers: secret
     audience: user
     updated: 2026-12-20
-->
# Giving an agent a key, a token or a setting

How an agent asks you for what it needs to set something up — an API key, a token, an address — and
where what you give it can be used.

## What it is

When an agent needs something only you have, it puts **one card** in its conversation listing each
thing it needs. Each item is either:

- a **secret** (an API key, a token, a password). It goes into this machine's vault, granted to that
  agent. The agent requests it by name. LumenBox masks recognized values in output,
  but a program can still disclose a secret.
- a **setting** (an address, an account name). It is passed to the agent as you wrote it.

For each secret you choose **where it can be used**:

- **Commands on this computer only.** The vault can supply the secret to authorized local
  commands. This grant excludes sandbox commands.
- **Also commands in its sandbox.** The command receives the value in its environment or
  through standard input. Other programs in the same sandbox, including those run by
  other agents, may also read it.

A program that receives a secret can save a copy and, if it has network access, send it
elsewhere. Only grant access to programs you trust with the secret.

The card preselects the place the agent said it will use it. When the agent has nothing able to use the
secret where you chose, the card says so before you save.

## How to do it

### In the app

The card stands above the message field. For each item:

- type the value;
- for a secret, choose where it can be used;
- or press *Not this one* to leave that item out.

Press *Save*. *Not now* leaves the whole card out. *Show more* shows the agent's steps for getting each
item, with the full address of the page where you get it. Typing in the message field never fills in a
secret.

If the agent's plan changes, it can take back what it asked; the card then drops those items.

### In a chat

In Feishu, DingTalk or Telegram the agent's chat gets a message listing what it asked for, with its
steps and links, and *Fill this in in the LumenBox app*. A secret is never collected in a chat, and that
message has nothing to reply with. Open the app, or the page, and answer the card there.

### From the command line

There is no command. Settings → Team → Secrets adds a secret by hand. A phone or a script answers one
item at a time through `/api/v1` (the inbox's `secret` items), and an item answered that way is for
commands on this computer only.

## Where to see the result

- The agent is told, in one message, what was saved and where it may be used, what it now knows, and
  what you left out.
- **Settings → Team → Secrets** lists every secret, who may use it and where, and when it was last used.
  It never shows the value. *Also allow …'s sandbox* and *This computer only for …* change where a
  secret can be used. *Remove* stops future retrieval of this entry from the vault. It
  cannot recall copies already supplied to programs.
- Every use is recorded in the vault's audit (`vault-audit.jsonl`): the agent, where, the command's
  first words, never the value. Saving, changing and removing are in the administration record.

## Limits

- Only an Admin answers a card with a secret on it.
- At most 8 items on one card. A link must be a plain `https` address.
- If you need to invalidate copies, revoke or rotate the key with the service that issued it.
  Changing access in LumenBox alone cannot invalidate those copies.
- Removing a secret, or changing it, still hides its old value in records for 30 days.

## Next

- [Approvals](approvals.md): what an agent asks before it acts.
- [This computer](this-computer.md): folders and commands on this Mac.
- [Sandbox](box.md): what runs where.
