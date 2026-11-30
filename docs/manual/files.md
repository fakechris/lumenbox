<!-- doc: files
     title: Giving an agent a file
     family: manual
     status: current
     covers: file-in-conversation
     audience: user
     updated: 2026-11-30
-->
# Giving an agent a file

How to hand an agent a document, a picture or any other file in its conversation, and where the file goes.

## What it is

A file you give an agent is **copied into its sandbox**, into the conversation's inbox folder, and goes
with your next message. The agent is told where each file is, what kind it is and how big, so it can
open it straight away. A picture can be looked at by the agent, the same way it looks at any picture
in its sandbox.

Giving a file is not connecting a folder: a given file is a copy that lives in the sandbox from then
on; a [connected folder](this-computer.md) is read where it is, on this computer. In an organisation
the sandbox is on the server, and giving a file is how a file gets there.

## How to do it

### In the app

- **Choose a file:** press `+` beside the message field → *Upload a file…*.
- **Drop it:** drag files from your desktop onto the conversation. The conversation says *Drop to give
  … these files* while a file is over it. Text or a link dragged across is left alone.
- **Paste it:** paste a copied file or a screenshot into the message field. Words pasted with a picture
  stay words.

Each file shows as a small chip above the message field with its name and size. It uploads at once;
while it does, the chip shows how far it has got, and × cancels it. Type a message, or none, and press
*Send*: the files go with it. While the agent is working and you have chosen files, the button is
*Send*, not *Stop*: the message waits its turn and shows *not read yet*, like any other.

### In a chat

Send the file in the Feishu, DingTalk or Telegram chat, with or without words. It lands in the same
place, and the agent is told where it is.

### From the command line

There is no command. A script or the phone app uploads with `POST /api/v1/uploads` and sends the upload's
`id` in `attachmentIds` with the message; see [docs/106](../106-stable-surface-and-client-api.md).

## Where to see the result

- In the conversation: your message shows the files it carried. A picture shows as a thumbnail; any
  other file as a card. Press one to open or download it.
- In the sandbox: the screen panel's *Files* tab, under `chats/<conversation>/inbox/`.

## Limits

- A picture may be 10 MB (PNG, JPEG, GIF, WebP or HEIC); a voice note or any other file 20 MB. A message
  carries at most 10 files. A file over a limit, or of a kind that is not taken (a video, for example),
  is said on its chip before anything is sent.
- The sandbox has to be running. When it is not, the chip says so and, for whoever may start it, a
  *Start* button is beside it; the file goes up once the sandbox runs.
- You can give a file to an agent you may message, in a sandbox you may enter. A member of an
  organisation cannot put a file in another member's personal sandbox.
- The file keeps the name you gave it, made safe: no folders, no hidden name, no invisible
  characters. A second file of the same name is saved beside the first as `name-2`.
- A file is never opened or run on the way in: it is stored as you sent it, and the agent opens it
  when it reads it.
- A chosen file stays ready for 24 hours; after that, choose it again.

## Next

- [Sandbox](box.md): where the file lives.
- [This computer](this-computer.md): let an agent read a folder on this Mac instead of a copy.
- [Tasks and records](tasks-and-records.md): files the agent hands back to you.
