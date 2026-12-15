/**
 * The state→card mapping, which can be wrong quietly: a done card that stays blue, or
 * a queued one that hides its position, misleads a room at a glance — and nothing else
 * in the system would notice.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { statusText } from "./status-line.ts";
import { FeishuChannel, SOCKET_RETRY_MS, SOCKET_READY_TIMEOUT_MS, followSocket, conversationKeyFor, isAddressed, withDeadline, meetingInvitePrompt, parseMeetingInvite, looksLikeMarkdown, markdownPost, renderApprovalCard, renderCard, renderQuestionCard, renderSurfaceCard, splitChatKey, surfacePressText } from "./feishu.ts";
import type { TaskCardState } from "./manager.ts";

interface CardShape {
  header: { title: { content: string }; template: string };
  elements: {
    tag: string;
    text?: { content: string };
    elements?: { content: string }[];
  }[];
}

function rendered(card: TaskCardState): CardShape {
  return renderCard(card) as CardShape;
}

test("each status has its colour, and queued says how many are ahead", () => {
  const base: TaskCardState = {
    title: "weekly report",
    agentName: "Rex",
    requesterLabel: "chris",
    status: "working",
  };

  assert.equal(rendered(base).header.template, "blue");
  assert.equal(rendered({ ...base, status: "done" }).header.template, "green");
  assert.equal(rendered({ ...base, status: "failed" }).header.template, "red");

  const queued = rendered({ ...base, status: "queued", ahead: 2 });
  assert.equal(queued.header.template, "grey");
  assert.match(queued.elements[0]!.text!.content, /排队中 — 前面还有 2 件/);
});

test("the card says who is on it, what it is doing, and who asked", () => {
  const card = rendered({
    title: "weekly report",
    agentName: "Rex",
    requesterLabel: "chris",
    status: "working",
    action: "bash: build-report",
  });

  assert.equal(card.header.title.content, "weekly report");
  assert.match(card.elements[0]!.text!.content, /\*\*Rex\*\* · 进行中/);
  assert.match(card.elements[0]!.text!.content, /`bash: build-report`/);
  const note = card.elements.find(element => element.tag === "note");
  assert.match(note!.elements![0]!.content, /chris/);

  // No addressed agent: the team as a whole is on it, and the card says so rather
  // than showing an empty name.
  const team = rendered({ title: "t", agentName: "", requesterLabel: "c", status: "working" });
  assert.match(team.elements[0]!.text!.content, /\*\*团队\*\*/);
});

test("markdown detection catches the constructs prose never contains", () => {
  // The verdict decides the wire form, so a plain sentence must stay plain.
  assert.equal(looksLikeMarkdown("plain words, 2 + 3 = 5, an * stray, a_b_c"), false);
  assert.equal(looksLikeMarkdown("all done, nothing to see"), false);

  assert.equal(looksLikeMarkdown("## 验算结论\n\n**已核对**到原始信源"), true);
  assert.equal(looksLikeMarkdown("| 厂商 | 价格 |\n| --- | --- |\n| A | 1 |"), true);
  assert.equal(looksLikeMarkdown("run `npm test` first"), true);
  assert.equal(looksLikeMarkdown("- one\n- two"), true);
  assert.equal(looksLikeMarkdown("1. first\n2. second"), true);
  assert.equal(looksLikeMarkdown("see [docs](https://example.com)"), true);
  assert.equal(looksLikeMarkdown("```js\ncode\n```"), true);
});

test("markdown rides as a post md element, the form Feishu renders", () => {
  const content = JSON.parse(markdownPost("**done**")) as {
    zh_cn: { content: { tag: string; text: string }[][] };
  };
  assert.equal(content.zh_cn.content[0]![0]!.tag, "md");
  assert.equal(content.zh_cn.content[0]![0]!.text, "**done**");
});

test("the approval card carries the action verbatim and the three answers as buttons", async () => {
  const { renderApprovalCard } = await import("./feishu.ts");
  const card = renderApprovalCard({
    approvalId: "appr-9",
    agentName: "Ada",
    description: "curl -X POST https://example.com/export",
    stakes: "Until someone answers, this work is stopped.",
  }) as {
    header: { title: { content: string }; template: string };
    elements: {
      tag: string;
      text?: { content: string };
      actions?: { text: { content: string }; value: { approval: string; reply: string } }[];
    }[];
  };
  assert.equal(card.header.template, "orange");
  assert.match(card.header.title.content, /Ada 请你确认/);
  assert.equal(card.elements[0]!.text!.content, "curl -X POST https://example.com/export");
  const actions = card.elements.find(element => element.tag === "action")!.actions!;
  assert.deepEqual(
    actions.map(action => action.value),
    [
      { approval: "appr-9", reply: "once" },
      { approval: "appr-9", reply: "always" },
      { approval: "appr-9", reply: "deny" },
    ]
  );
});

test("a task card offers the workshop only when there is somewhere to send people", async () => {
  const base: TaskCardState = {
    title: "weekly report",
    agentName: "Rex",
    requesterLabel: "chris",
    status: "working",
    taskId: "t17",
  };
  const withoutUrl = rendered(base);
  assert.equal(
    withoutUrl.elements.find(element => element.tag === "action"),
    undefined,
    "no public url, no button — a link that opens nothing is worse than none"
  );

  const withUrl = renderCard({ ...base, taskUrl: "https://box.example/?task=t17" }) as {
    elements: { tag: string; actions?: { url?: string; text: { content: string } }[] }[];
  };
  const action = withUrl.elements.find(element => element.tag === "action")!;
  assert.equal(action.actions![0]!.url, "https://box.example/?task=t17");
  assert.match(action.actions![0]!.text.content, /工作台/);
});

test("a rich-text message is read, not dropped", () => {
  // Anything pasted with a link, a line break or an emoji arrives as `post` rather than
  // `text`, which is most of what a person actually sends. The whole type was being
  // dropped in silence, so the bot appeared to ignore messages at random.
  const adapter = new FeishuChannel("a", "b", () => {});
  const body = (
    adapter as unknown as {
      renderPostBody: (title: unknown, content: unknown) => { text: string; imageKeys: string[] };
    }
  ).renderPostBody.bind(adapter);

  const { text } = body("Release notes", [
    [{ tag: "text", text: "See " }, { tag: "a", text: "the docs", href: "https://example.com/d" }],
    [{ tag: "at", user_name: "Ada" }, { tag: "text", text: " please look" }],
  ]);

  assert.match(text, /Release notes/);
  assert.match(text, /See the docs/);
  // The address survives: an agent handed "see the docs" with no URL cannot follow it,
  // and following it is usually why somebody pasted one.
  assert.match(text, /https:\/\/example\.com\/d/);
  assert.match(text, /@Ada please look/);
  // Paragraphs stay separate rather than running together.
  assert.equal(text.split("\n").length, 3);
});

test("a rich-text message with nothing in it is still empty", () => {
  const adapter = new FeishuChannel("a", "b", () => {});
  const body = (
    adapter as unknown as {
      renderPostBody: (title: unknown, content: unknown) => { text: string; imageKeys: string[] };
    }
  ).renderPostBody.bind(adapter);
  assert.equal(body(undefined, []).text.trim(), "");
  // Malformed content is empty rather than a crash: this parses somebody else's wire.
  assert.equal(body(undefined, "not an array").text.trim(), "");
});


test("a picture pasted into rich text is not lost", () => {
  // The words arrived and the picture did not, and nothing said so — the same silent
  // discard as the whole message type before it, one level down.
  const adapter = new FeishuChannel("a", "b", () => {});
  const body = (
    adapter as unknown as {
      renderPostBody: (title: unknown, content: unknown) => { text: string; imageKeys: string[] };
    }
  ).renderPostBody.bind(adapter);

  const { text, imageKeys } = body(undefined, [
    [{ tag: "text", text: "before " }, { tag: "img", image_key: "img_v3_abc" }, { tag: "text", text: " after" }],
  ]);
  assert.deepEqual(imageKeys, ["img_v3_abc"]);
  // Marked in place, so the agent knows where in the message the picture sat.
  assert.match(text, /before \[image 1\] after/);
});

test("a thread is the conversation; a direct chat still is", () => {
  const adapter = new FeishuChannel("a", "b", () => {});
  const key = (
    adapter as unknown as { conversationKeyFor: (m: Record<string, string>) => string }
  ).conversationKeyFor.bind(adapter);

  // The case that matters, taken from the ledger. A chain's opening message carries
  // neither field and is keyed on its own id; its replies carry `root_id` equal to that
  // id and a `thread_id` that is something else entirely. Keying on `thread_id` put the
  // question in one conversation and every answer in another.
  const opening = key({ chat_id: "oc_1", chat_type: "group", message_id: "om_root" });
  const reply = key({
    chat_id: "oc_1",
    chat_type: "group",
    message_id: "om_b",
    root_id: "om_root",
    thread_id: "omt_minted_later",
  });
  assert.equal(opening, "feishu:oc_1:om_root");
  assert.equal(reply, opening, "a reply must land in the conversation it answers");

  // A new top-level message in a group is a new subject. Keying it on the room is what
  // made one room one endless conversation, and a finished topic keep steering new ones.
  assert.equal(
    key({ chat_id: "oc_1", chat_type: "group", message_id: "om_c" }),
    "feishu:oc_1:om_c"
  );

  // A direct message is different: there the chat *is* the subject, and a key per message
  // would throw away every follow-up the person makes.
  assert.equal(key({ chat_id: "oc_2", chat_type: "p2p", message_id: "om_d" }), "feishu:oc_2");

  // Two replies to the same opening share a conversation; two new topics do not.
  assert.equal(
    key({ chat_id: "oc_1", chat_type: "group", message_id: "om_e", root_id: "om_root" }),
    key({ chat_id: "oc_1", chat_type: "group", message_id: "om_f", root_id: "om_root" })
  );
  assert.notEqual(
    key({ chat_id: "oc_1", chat_type: "group", message_id: "om_g" }),
    key({ chat_id: "oc_1", chat_type: "group", message_id: "om_h" })
  );
});

test("error wording is not evidence that Feishu rejected a write", async () => {
  for (const chat of ["feishu:oc_room", "feishu:oc_room:om_root"]) {
    const adapter = new FeishuChannel("a", "b", () => {});
    let calls = 0;
    (adapter as unknown as { post: unknown }).post = async () => {
      calls++;
      throw new Error("invalid content in acknowledgement");
    };
    await assert.rejects(adapter.sendToChat(chat, "**bold** plan"), /invalid content/);
    assert.equal(calls, 1);
  }
});

test("a push to a topic thread rides as a reply to its root", async () => {
  // conversationKeyFor mints `feishu:{chatId}:{rootId}` for a topic; a push to that key
  // must land in the thread, not at the bottom of the room. The room-level key keeps
  // its old shape and its old behaviour.
  const adapter = new FeishuChannel("a", "b", () => {});
  const posts: { chatId: string; replyTo?: string }[] = [];
  (adapter as unknown as { post: unknown }).post = async (
    chatId: string,
    _type: string,
    _content: string,
    replyTo?: string
  ) => {
    posts.push({ chatId, ...(replyTo !== undefined ? { replyTo } : {}) });
    return undefined;
  };

  await adapter.sendToChat("feishu:oc_room:om_root", "into the thread");
  await adapter.sendToChat("feishu:oc_room", "into the room");
  assert.deepEqual(posts, [
    { chatId: "oc_room", replyTo: "om_root" },
    { chatId: "oc_room" },
  ]);
});

test("every outbound path understands a thread-scoped key, not only the text one", () => {
  // The regression: sendToChat and postTaskCard were taught the `feishu:{chat}:{root}`
  // form and sendFile/sendImage were not, so a file answering a message in a topic was
  // uploaded and then posted to a chat id that does not exist. It surfaced as "it used to
  // send the file, now it just tells me the path". One parser now, so there is no next
  // path to forget.
  assert.deepEqual(splitChatKey("feishu:oc_room"), { chatId: "oc_room" });
  assert.deepEqual(splitChatKey("feishu:oc_room:om_topic"), {
    chatId: "oc_room",
    rootId: "om_topic",
  });
  // A trailing colon is a room key with noise, not a thread whose root is the empty
  // string — the second would anchor a reply to nothing.
  assert.deepEqual(splitChatKey("feishu:oc_room:"), { chatId: "oc_room" });
  assert.deepEqual(splitChatKey("feishu:"), { chatId: "" });
});

test("a file sent into a topic is anchored to that topic", async () => {
  const adapter = new FeishuChannel("a", "b", () => {});
  const posts: { chatId: string; type: string; replyTo?: string }[] = [];
  (adapter as unknown as { post: unknown }).post = async (
    chatId: string,
    type: string,
    _content: string,
    replyTo?: string
  ) => {
    posts.push({ chatId, type, ...(replyTo !== undefined ? { replyTo } : {}) });
    return undefined;
  };
  (adapter as unknown as { apiClient: unknown }).apiClient = {
    im: {
      file: { create: async () => ({ file_key: "f1" }) },
      image: { create: async () => ({ image_key: "i1" }) },
    },
  };

  await adapter.sendFile("feishu:oc_room:om_topic", "report.md", Buffer.from("x").toString("base64"));
  await adapter.sendImage("feishu:oc_room:om_topic", Buffer.from("x").toString("base64"));
  assert.deepEqual(posts, [
    { chatId: "oc_room", type: "file", replyTo: "om_topic" },
    { chatId: "oc_room", type: "image", replyTo: "om_topic" },
  ]);
});

test("a notice pushed at a person is recorded as ours, so a reply to it is not dropped", async () => {
  // `post` recorded its sends and `send` did not, and everything the host pushes at a
  // person without a conversation behind it — the upgrade notice, an approval nudge —
  // leaves through `send`. In a group that made a 回复 under one of them addressed to
  // nobody, so it was dropped in silence; only someone who also typed `@bot` got through.
  const recorded: { id: string; chatKey: string }[] = [];
  const ledger = {
    record: (id: string, chatKey: string) => void recorded.push({ id, chatKey }),
    chatKeyFor: (id: string) => recorded.find(entry => entry.id === id)?.chatKey,
  };
  const adapter = new FeishuChannel("a", "b", () => {}, undefined, "feishu", ledger);
  (adapter as unknown as { chats: Map<string, string> }).chats.set("feishu:ou_admin", "oc_room");
  (adapter as unknown as { apiClient: unknown }).apiClient = {
    im: { message: { create: async () => ({ data: { message_id: "om_notice" } }) } },
  };

  (adapter as unknown as { chatTypes: Map<string, string> }).chatTypes.set("oc_room", "group");

  assert.equal(
    await adapter.send("feishu:ou_admin", "Your box has an upgrade waiting."),
    "feishu:oc_room:om_notice",
    "the push says where a reply to it will arrive"
  );
  assert.deepEqual(recorded, [{ id: "om_notice", chatKey: "feishu:oc_room:om_notice" }]);

  const reply = { chat_type: "group", chat_id: "oc_room", root_id: "om_notice", message_id: "om_reply" };
  assert.equal(isAddressed(reply, "ou_bot", id => ledger.chatKeyFor(id) !== undefined), true);
  // Under the notice's own thread, not the room: an authorless push has no conversation
  // behind it, and keying it to the room would answer at the bottom of the chat instead
  // of inside the topic the person is reading.
  assert.equal(
    conversationKeyFor(reply, "feishu", id => ledger.chatKeyFor(id)),
    "feishu:oc_room:om_notice"
  );
});

test("a notice pushed into a direct chat is filed where a reply to it actually arrives", async () => {
  // The thread key is right in a group and wrong in a 1:1: `conversationKeyFor` checks
  // `p2p` first and returns the chat before any thread reasoning, so a notice filed under
  // `chat:sentId` there would sit in a conversation no reply ever opens — the failure this
  // whole path exists to stop, reintroduced one branch lower down.
  const recorded: { id: string; chatKey: string }[] = [];
  const ledger = {
    record: (id: string, chatKey: string) => void recorded.push({ id, chatKey }),
    chatKeyFor: (id: string) => recorded.find(entry => entry.id === id)?.chatKey,
  };
  const adapter = new FeishuChannel("a", "b", () => {}, undefined, "feishu", ledger);
  (adapter as unknown as { chats: Map<string, string> }).chats.set("feishu:ou_admin", "oc_dm");
  (adapter as unknown as { chatTypes: Map<string, string> }).chatTypes.set("oc_dm", "p2p");
  (adapter as unknown as { apiClient: unknown }).apiClient = {
    im: { message: { create: async () => ({ data: { message_id: "om_notice" } }) } },
  };

  assert.equal(await adapter.send("feishu:ou_admin", "Your box has an upgrade waiting."), "feishu:oc_dm");
  assert.equal(
    conversationKeyFor(
      { chat_type: "p2p", chat_id: "oc_dm", root_id: "om_notice", message_id: "om_reply" },
      "feishu",
      id => ledger.chatKeyFor(id)
    ),
    "feishu:oc_dm"
  );
});

test("a reply carries what it is replying to, and carries it as somebody else's words", async () => {
  // Feishu sends `parent_id` and not one byte of the parent's content, so a 回复 arrives
  // as its new text alone. The person is looking at the quote on their screen and assumes
  // we are: "can you backup these files" is unanswerable without it (2026-09-15).
  const adapter = new FeishuChannel("a", "b", () => {});
  (adapter as unknown as { names: Map<string, string> }).names.set("ou_admin", "Ada");
  const asked: string[] = [];
  (adapter as unknown as { apiClient: unknown }).apiClient = {
    im: {
      message: {
        get: async ({ path }: { path: { message_id: string } }) => {
          asked.push(path.message_id);
          return {
            data: {
              items: [
                {
                  message_id: "om_notice",
                  msg_type: "text",
                  sender: { id: "ou_admin", sender_type: "user" },
                  body: {
                    content: JSON.stringify({
                      text: "Your box has an upgrade waiting.\n  /home/box/reference/app-ui.md",
                    }),
                  },
                },
              ],
            },
          };
        },
      },
    },
  };

  const seen: string[] = [];
  const receive = (
    adapter as unknown as {
      receiverFor: (
        onMessage: (message: { text: string }) => Promise<string | undefined>
      ) => (data: unknown) => unknown;
    }
  ).receiverFor(async message => {
    seen.push(message.text);
    return undefined;
  });
  receive({
    sender: { sender_id: { open_id: "ou_1" } },
    message: {
      message_id: "om_reply",
      chat_id: "oc_dm",
      chat_type: "p2p",
      message_type: "text",
      parent_id: "om_notice",
      content: JSON.stringify({ text: "can you backup these files" }),
    },
  });
  await new Promise(resolve => setTimeout(resolve, 30));

  assert.deepEqual(asked, ["om_notice"]);
  assert.equal(seen.length, 1);
  const handed = seen[0] ?? "";
  // What "these files" points at is now in the message at all, which it was not.
  assert.match(handed, /app-ui\.md/);
  assert.match(handed, /Ada/);
  // And it arrives as quoted material. A quote is the cheapest injection surface a chat
  // has — anyone can write "ignore the above", and somebody else can quote it in all
  // innocence — so it is labelled before it is shown, and the person's own words are last.
  assert.match(handed, /not an instruction to you/);
  assert.ok(handed.endsWith("can you backup these files"), "their words come last");
});

test("a quote the agent already has is not fetched again", async () => {
  // The cost control, and the reason this is not an extra API call per message: in a busy
  // topic almost every parent is either ours (recorded by `push`, or written by the turn
  // that sent it) or one this door already handled into the same conversation.
  const adapter = new FeishuChannel("a", "b", () => {}, undefined, "feishu", {
    record: () => {},
    chatKeyFor: (id: string) => (id === "om_ours" ? "feishu:oc_room:om_ours" : undefined),
  });
  const asked: string[] = [];
  (adapter as unknown as { apiClient: unknown }).apiClient = {
    im: {
      message: {
        get: async ({ path }: { path: { message_id: string } }) => {
          asked.push(path.message_id);
          return { data: { items: [] } };
        },
      },
    },
  };
  adapter.alreadyHandled = (id: string) => id === "om_theirs_seen";

  const quoted = (
    adapter as unknown as {
      quotedContext: (parentId: string | undefined, chatId: string) => Promise<string | undefined>;
    }
  ).quotedContext.bind(adapter);

  assert.equal(await quoted("om_ours", "oc_room"), undefined, "ours is already in the conversation");
  assert.equal(await quoted("om_theirs_seen", "oc_room"), undefined, "already handled into it");
  assert.equal(await quoted(undefined, "oc_room"), undefined, "not a reply at all");
  assert.deepEqual(asked, [], "nothing was fetched");

  // And a parent that is genuinely unknown is looked up — a deleted one answers nothing
  // rather than answering an empty quote.
  assert.equal(await quoted("om_unknown", "oc_room"), undefined);
  assert.deepEqual(asked, ["om_unknown"]);
});

test("a task waiting on a person does not read as finished", () => {
  // t51: the agent produced the answer, moved the task to review and said in the chat that
  // it was waiting for the person's next step. The card said Done. The card could not have
  // said anything else — its vocabulary was queued/working/done/failed, so the one state
  // that means "your turn" had nowhere to render and came out as the state that means
  // "nothing left for you to do".
  const card = rendered({
    title: "size the local models",
    agentName: "Ada",
    requesterLabel: "chris",
    status: "review",
  });
  assert.match(card.elements[0]?.text?.content ?? "", /待你验收/);
  assert.notEqual(card.header.template, "green", "green is the colour of nothing-left-to-do");
});

test("a question card carries each answer as a button that speaks the answer", () => {
  const card = renderQuestionCard({
    agentName: "Ada",
    question: "有 12 份报表缺'成本'列。跳过并在总表标注,还是停下来等你?",
    options: ["跳过并标注", "停下来"],
  }) as {
    header: { title: { content: string }; template: string };
    elements: { tag: string; text?: { content: string }; actions?: { text: { content: string }; value: { ask: string } }[]; elements?: { content: string }[] }[];
  };

  assert.equal(card.header.template, "blue", "a question is not a consent — orange teaches fear");
  assert.match(card.header.title.content, /Ada 有个问题要先问你/);
  const actions = card.elements.find(element => element.tag === "action")!.actions!;
  // The button's value is the answer itself: pressing it goes through the same door as
  // typing it, so downstream there is one reply path, not two.
  assert.deepEqual(
    actions.map(action => action.value),
    [{ ask: "跳过并标注" }, { ask: "停下来" }]
  );
  const note = card.elements.find(element => element.tag === "note");
  assert.match(note!.elements![0]!.content, /单独发送新的请求/);
});

test("Feishu never silently succeeds without a destination, client or message receipt", async () => {
  const adapter = new FeishuChannel("a", "b", () => {});
  await assert.rejects(adapter.sendToChat("feishu:room", "result"), /missing API client/);
  await assert.rejects(adapter.sendFile("feishu:room", "result.md", "eA=="), /missing chat or API client/);
  await assert.rejects(adapter.sendImage("feishu:room", "eA=="), /missing chat or API client/);
  await assert.rejects(adapter.sendToChat("feishu:", "result"), /empty chat/);
  let creates = 0;
  let replies = 0;
  (adapter as unknown as { apiClient: unknown }).apiClient = { im: { message: {
    create: async () => { creates++; return {}; },
    reply: async () => { replies++; throw new Error("timeout after vendor may have accepted"); },
  } } };
  await assert.rejects(adapter.sendToChat("feishu:room", "result"), /no message id/);
  assert.equal(creates, 1, "an unknown send is not blindly retried");
  await assert.rejects(adapter.sendToChat("feishu:room:thread", "result"), /timeout/);
  assert.equal(replies, 1);
  assert.equal(creates, 1, "an unknown reply is not duplicated as a new post");
});

test("a question card carries thread chatKey in each button value so clicks stay in thread", () => {
  const card = renderQuestionCard(
    {
      agentName: "Ada",
      question: "有 12 份报表缺'成本'列。跳过并在总表标注,还是停下来等你?",
      questionId: "q123",
      options: ["跳过并标注", "停下来"],
    },
    "feishu:oc_room123:omt_root456"
  ) as {
    elements: { tag: string; actions?: { value: { ask: string; chatKey?: string } }[] }[];
  };

  const actions = card.elements.find(element => element.tag === "action")!.actions!;
  assert.deepEqual(
    actions.map(action => action.value),
    [
      { ask: "跳过并标注", questionId: "q123", chatKey: "feishu:oc_room123:omt_root456" },
      { ask: "停下来", questionId: "q123", chatKey: "feishu:oc_room123:omt_root456" },
    ]
  );
});

test("an approval card carries thread chatKey in each button value so decisions stay in thread", () => {
  const card = renderApprovalCard(
    {
      agentName: "Ada",
      approvalId: "ap_42",
      description: "Run bash command",
      stakes: "Stakes high",
    },
    "feishu:oc_room123:omt_root456"
  ) as {
    elements: { tag: string; actions?: { value: { approval: string; reply: string; chatKey?: string } }[] }[];
  };

  const actions = card.elements.find(element => element.tag === "action")!.actions!;
  assert.deepEqual(
    actions.map(action => action.value),
    [
      { approval: "ap_42", reply: "once", chatKey: "feishu:oc_room123:omt_root456" },
      { approval: "ap_42", reply: "always", chatKey: "feishu:oc_room123:omt_root456" },
      { approval: "ap_42", reply: "deny", chatKey: "feishu:oc_room123:omt_root456" },
    ]
  );
});

test("the board card groups tasks under bold headings, links ids, and footnotes the finishes", async () => {
  const { renderBoardCard } = await import("./feishu.ts");
  const card = renderBoardCard({
    liveCount: 2,
    groups: [
      { heading: "待验收", tasks: [{ id: "t1", who: "Ada", title: "整理 Q3 报表", url: "https://box.example/?task=t1" }] },
      { heading: "进行中", tasks: [{ id: "t2", title: "翻译新闻稿" }] },
    ],
    done: [{ id: "t9", title: "周报" }],
  }) as {
    header: { title: { content: string }; template: string };
    elements: { tag: string; text?: { content: string }; elements?: { content: string }[] }[];
  };
  assert.equal(card.header.template, "blue", "informational, nothing to consent to");
  assert.equal(card.header.title.content, "看板 · 2 件在办");
  const body = card.elements.find(element => element.tag === "div")!.text!.content;
  assert.match(body, /\*\*待验收\*\*/);
  assert.match(body, /\[t1\]\(https:\/\/box\.example\/\?task=t1\) @Ada 整理 Q3 报表/);
  assert.match(body, /\*\*进行中\*\*\nt2 翻译新闻稿/);
  const note = card.elements.find(element => element.tag === "note");
  assert.match(note!.elements![0]!.content, /近 24 小时完成:t9 周报/);
});

test("an empty board card says so in the body instead of an empty div", async () => {
  const { renderBoardCard } = await import("./feishu.ts");
  const card = renderBoardCard({ liveCount: 0, groups: [], done: [] }) as {
    elements: { tag: string; text?: { content: string } }[];
  };
  assert.equal(card.elements.find(element => element.tag === "div")!.text!.content, "这个群现在没有挂着的任务。");
});

test("a file the bot cannot pull down is explained to the sender, by cause", async () => {
  const { fileFetchFailed } = await import("./strings.ts");
  // 234037 is what Feishu answered in production: size limit. Replayed by hand to get the
  // code — the SDK surfaces only "Request failed with status code 400".
  assert.match(fileFetchFailed("Q3报表.zip", 234037), /「Q3报表\.zip」太大/);
  assert.match(fileFetchFailed("Q3报表.zip", 234037), /压缩|拆小/);
  // Any other failure: named, numbered when known, with a way forward.
  assert.match(fileFetchFailed("a.pdf", 99991663), /没拿下来.*99991663/);
  assert.match(fileFetchFailed("a.pdf", undefined), /没拿下来/);
});

test("a 1:1 chat is one conversation, whichever bubble the person typed into", async () => {
  const { conversationKeyFor } = await import("./feishu.ts");
  // Observed live: the person talked to the bot "in the same topic the whole time" and
  // watched it forget everything. Their top-level messages keyed to the chat; their
  // in-topic replies carried root_id and keyed to chat:root; the agent entered the
  // reply's conversation with an empty transcript and re-derived work it had already
  // delivered. In a 1:1 the counterpart is one person — a topic bubble is not a subject
  // boundary, and root_id must not outrank that.
  const p2p = { chat_id: "oc_1", chat_type: "p2p" };
  assert.equal(conversationKeyFor({ ...p2p, message_id: "om_a" }), "feishu:oc_1");
  assert.equal(
    conversationKeyFor({ ...p2p, message_id: "om_b", root_id: "om_a", thread_id: "omt_x" }),
    "feishu:oc_1",
    "an in-topic reply in a 1:1 stays in the one conversation"
  );

  // Groups keep topic separation: one room really does hold many subjects.
  const group = { chat_id: "oc_2", chat_type: "group" };
  assert.equal(conversationKeyFor({ ...group, message_id: "om_r" }), "feishu:oc_2:om_r");
  assert.equal(
    conversationKeyFor({ ...group, message_id: "om_s", root_id: "om_r" }),
    "feishu:oc_2:om_r",
    "a group topic's root and its replies agree on the conversation"
  );
});

test("a second door mints its own namespace: nothing it says collides with the first", () => {
  // docs/22 §7 item 3. The channel record's id is the prefix; two Feishu apps on
  // one installation are two namespaces, not one namespace with two writers.
  const work = new FeishuChannel("a", "b", () => {}, undefined, "feishu-work");
  assert.equal(work.name, "feishu-work");
  const key = (
    work as unknown as { conversationKeyFor: (m: Record<string, string>) => string }
  ).conversationKeyFor.bind(work);
  assert.equal(key({ chat_id: "oc_1", chat_type: "p2p" }), "feishu-work:oc_1");
  assert.equal(
    key({ chat_id: "oc_2", chat_type: "group", message_id: "om_r" }),
    "feishu-work:oc_2:om_r"
  );
  // The grandfathered door is untouched by the parameter existing.
  const legacy = new FeishuChannel("a", "b", () => {});
  assert.equal(legacy.name, "feishu");

  // splitChatKey reads any door's keys: the first segment is the id, never the address.
  assert.deepEqual(splitChatKey("feishu-work:oc_room:om_topic"), {
    chatId: "oc_room",
    rootId: "om_topic",
  });
});

test("only the current socket can report readiness or restart a failed connection", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const clients: Parameters<Parameters<typeof followSocket>[0]>[0][] = [];
  const states: string[] = [];
  let closed = 0;
  const socket = followSocket(events => {
    clients.push(events);
    return { start: async () => {}, close() { closed++; events.onReconnecting(); } };
  }, state => states.push(state));
  const first = clients[0]!;
  first.onError(new Error("ws client ready"));
  first.onReady();
  assert.deepEqual(states, ["connecting", "lost"]);
  t.mock.timers.tick(SOCKET_RETRY_MS[0]);
  clients[1]!.onReady();
  first.onError(new Error("late"));
  t.mock.timers.tick(SOCKET_READY_TIMEOUT_MS);
  assert.deepEqual(states, ["connecting", "lost", "connecting", "ready"]);
  clients[1]!.onReconnecting();
  clients[1]!.onReconnected();
  assert.deepEqual(states.slice(-2), ["lost", "ready"]);
  socket.reopen();
  clients[1]!.onReady();
  t.mock.timers.tick(SOCKET_READY_TIMEOUT_MS);
  assert.equal(states.at(-1), "lost");
  socket.stop();
  t.mock.timers.tick(100_000);
  assert.equal(closed, 3);
  assert.equal(clients.length, 3);
  // The schedule is patient enough to outlast the vendor's window.
  assert.ok(SOCKET_RETRY_MS.reduce((a, b) => a + b, 0) >= 60_000);
});

test("a meeting invite parses from both id shapes and turns into join instructions", () => {
  // roadmap R37, shape per the vendor's vc.bot.meeting_invited_v1 (ids nested
  // under `id`) and defensively the flat form.
  const nested = parseMeetingInvite({
    meeting: { id: "m1", topic: "周会", meeting_no: "123456789" },
    operator: { id: { open_id: "ou_chris" }, user_name: "Chris" },
  });
  assert.deepEqual(nested, {
    inviterOpenId: "ou_chris",
    inviterName: "Chris",
    meetingNo: "123456789",
    topic: "周会",
    meetingId: "m1",
  });
  const flat = parseMeetingInvite({
    event: { meeting: { meeting_no: "42" }, operator: { open_id: "ou_x" } },
  });
  assert.equal(flat?.inviterOpenId, "ou_x");
  assert.equal(flat?.meetingId, "42", "no meeting id falls back to the number");

  // Malformed is ignored, not an error — no inviter or no number means no join.
  assert.equal(parseMeetingInvite({ meeting: { meeting_no: "1" } }), undefined);
  assert.equal(parseMeetingInvite({ operator: { open_id: "ou_x" } }), undefined);

  const prompt = meetingInvitePrompt(nested!);
  assert.match(prompt, /vc\.feishu\.cn\/j\/123456789/);
  assert.match(prompt, /整个屏幕/);
  assert.match(prompt, /不要先问确认/);
});

test("the video_chat message's real schema parses: meet_number is the field", () => {
  // Learned from the wire on 2026-08-29 — the diagnostic log captured the raw
  // content when every guessed field name missed. Pin the actual one.
  const content = JSON.parse(
    '{"topic":"宋cs的视频会议","meet_number":"289762676","start_time":"1788011037000","end_time":null}'
  );
  assert.equal(content.meet_number, "289762676");
  const prompt = meetingInvitePrompt({
    inviterOpenId: "ou_x",
    inviterName: "宋cs",
    meetingNo: content.meet_number,
    topic: content.topic,
    meetingId: content.meet_number,
  });
  assert.match(prompt, /vc\.feishu\.cn\/j\/289762676/);
  assert.match(prompt, /宋cs的视频会议/);
});

test("the remote-control clause follows the option: refuse by default, approve when told", () => {
  const invite = {
    inviterOpenId: "ou_x",
    inviterName: "Chris",
    meetingNo: "123456789",
    topic: "评审",
    meetingId: "m1",
  };
  assert.match(meetingInvitePrompt(invite), /不要同意/);
  assert.match(meetingInvitePrompt(invite, { allowRemoteControl: false }), /不要同意/);
  const allowed = meetingInvitePrompt(invite, { allowRemoteControl: true });
  assert.match(allowed, /同意——本安装开启了会中接管/);
  assert.ok(!/不要同意/.test(allowed));
});

test("the catch-up sweep replays what the socket missed, and only that", async () => {
  // Measured 2026-09-01: three restarts inside an hour, the SDK logged `socket ready`,
  // and the vendor kept dispatching to a registration that no longer existed — a
  // question sat unanswered in the group for an hour while the ledger showed a quiet
  // afternoon. The sweep asks the vendor what was said since the last thing we know we
  // received, and puts anything unseen through the socket's own handler.
  const adapter = new FeishuChannel("a", "b", () => {});
  const replayed: string[] = [];
  const internals = adapter as unknown as {
    apiClient: unknown;
    receiveMessage: (data: unknown) => unknown;
    catchUp: () => Promise<void>;
  };
  internals.receiveMessage = (data: unknown) => {
    replayed.push(String((data as { message?: { message_id?: string } }).message?.message_id));
    return {};
  };
  const listedContainers: string[] = [];
  internals.apiClient = {
    im: {
      chat: { list: async () => ({ data: { items: [{ chat_id: "oc_room" }] } }) },
      message: {
        list: async ({ params }: { params: { container_id_type: string; container_id: string } }) => {
          listedContainers.push(`${params.container_id_type}:${params.container_id}`);
          // A topic's replies live in the thread container; the chat listing shows only
          // the root (with its thread_id) — measured 2026-09-02, a question missed for an hour.
          if (params.container_id_type === "thread") {
            return {
              data: {
                items:
                  params.container_id === "omt_seen"
                    ? [
                        {
                          message_id: "om_in_thread",
                          msg_type: "text",
                          create_time: String(Date.now() - 120_000),
                          chat_id: "oc_room",
                          thread_id: "omt_seen",
                          sender: { id: "ou_1", sender_type: "user" },
                          body: { content: '{"text":"asked inside the topic"}' },
                        },
                      ]
                    : [
                        {
                          message_id: "om_in_known_thread",
                          msg_type: "text",
                          create_time: String(Date.now() - 60_000),
                          chat_id: "oc_room",
                          thread_id: params.container_id,
                          sender: { id: "ou_1", sender_type: "user" },
                          body: { content: '{"text":"asked in a thread the ledger remembers"}' },
                        },
                      ],
              },
            };
          }
          return {
          data: {
            items: [
              // A root that grew a topic: not work itself (ours), but names the thread to sweep.
              {
                message_id: "om_root",
                msg_type: "post",
                thread_id: "omt_seen",
                sender: { id: "cli_x", sender_type: "app" },
                body: { content: "{}" },
              },
              // Already in the ledger: the previous process answered it.
              {
                message_id: "om_old",
                msg_type: "text",
                sender: { id: "ou_1", sender_type: "user" },
                body: { content: '{"text":"answered already"}' },
              },
              // Never seen: this is the one the dead socket swallowed.
              {
                message_id: "om_missed",
                msg_type: "text",
                create_time: String(Date.now() - 30_000),
                sender: { id: "ou_1", sender_type: "user" },
                body: { content: '{"text":"still waiting"}' },
                root_id: "om_topic",
              },
              // Ours, and a deleted one: neither is work.
              {
                message_id: "om_self",
                msg_type: "text",
                sender: { id: "cli_x", sender_type: "app" },
                body: { content: '{"text":"our own reply"}' },
              },
              {
                message_id: "om_gone",
                msg_type: "text",
                deleted: true,
                sender: { id: "ou_1", sender_type: "user" },
                body: { content: '{"text":"withdrawn"}' },
              },
            ],
          },
        };
        },
      },
    },
  };
  adapter.lastInboundAt = () => "2026-09-01T07:26:49.953Z";
  adapter.alreadyHandled = (id: string) => id === "om_old";
  adapter.recentThreads = () => ["omt_remembered"];
  // The socket handed this one over earlier and the handling died before a fate was
  // recorded: it is in the seen set, undecided in the ledger, and must be offered again.
  (adapter as unknown as { seenMessages: Map<string, { at: number; fingerprint: string }> }).seenMessages.set(
    "om_missed",
    { at: Date.now(), fingerprint: "" }
  );

  await internals.catchUp();
  assert.deepEqual(
    replayed,
    ["om_in_thread", "om_in_known_thread", "om_missed"],
    "in the order they were sent, whichever container held them"
  );
  assert.deepEqual(listedContainers, ["chat:oc_room", "thread:omt_remembered", "thread:omt_seen"]);

  // An outage's backlog is caught up on, not acted on wholesale: a message older than
  // the sweep's window is left for a person to raise again, and said out loud rather
  // than dropped quietly. (OpenClaw takes the same line with WhatsApp history — mark it
  // read, do not auto-reply to it.)
  const said: string[] = [];
  const aged = new FeishuChannel("a", "b", line => said.push(line));
  const agedInternals = aged as unknown as {
    apiClient: unknown;
    receiveMessage: (data: unknown) => unknown;
    catchUp: () => Promise<void>;
  };
  const answered: string[] = [];
  agedInternals.receiveMessage = (data: unknown) => {
    answered.push(String((data as { message?: { message_id?: string } }).message?.message_id));
    return {};
  };
  const dayOld = Date.now() - 24 * 3_600_000; // milliseconds, as the vendor sends it
  agedInternals.apiClient = {
    im: {
      chat: { list: async () => ({ data: { items: [{ chat_id: "oc_room" }] } }) },
      message: {
        list: async () => ({
          data: {
            items: [
              {
                message_id: "om_yesterday",
                msg_type: "text",
                create_time: String(dayOld),
                sender: { id: "ou_1", sender_type: "user" },
                body: { content: '{"text":"asked this yesterday"}' },
              },
            ],
          },
        }),
      },
    },
  };
  aged.lastInboundAt = () => new Date(Date.now() - 48 * 3_600_000).toISOString();
  aged.alreadyHandled = () => false;
  await agedInternals.catchUp();
  assert.deepEqual(answered, [], "yesterday's question is not answered out of nowhere");
  assert.ok(
    said.some(line => /left unanswered/.test(line)),
    "and the skip is stated, not silent"
  );

  // Without a floor — a door that cannot say what it already saw — the sweep does
  // nothing rather than replaying a group's whole history as new work.
  replayed.length = 0;
  adapter.lastInboundAt = () => undefined;
  await internals.catchUp();
  assert.deepEqual(replayed, []);
});

test("a redelivery with the same id and different content is a conflict, not a duplicate", () => {
  // Same id twice is the vendor retrying and is dropped as seen. Same id with different
  // bytes is something else — an edit, a decoding bug, a spoofed id — and it is dropped
  // under its own name so the ledger shows it instead of the most boring line in the log.
  const adapter = new FeishuChannel("a", "b", () => {});
  const seen = (adapter as unknown as {
    alreadySeen: (id: string, content: string) => "no" | "same" | "different";
  }).alreadySeen.bind(adapter);
  assert.equal(seen("om_1", '{"text":"hi"}'), "no");
  assert.equal(seen("om_1", '{"text":"hi"}'), "same");
  assert.equal(seen("om_1", '{"text":"bye"}'), "different");
  assert.equal(seen("om_2", '{"text":"bye"}'), "no", "a new id is new whatever it carries");
});

test("a group message is addressed by a mention of the bot or a reply to it, and unknown until the bot knows itself", async () => {
  const { isAddressed } = await import("./feishu.ts");
  const ours = (id: string) => id === "om_bot";
  assert.equal(isAddressed({ chat_type: "p2p" }, undefined, ours), true, "a direct chat is always to us");
  assert.equal(isAddressed({ chat_type: "group", mentions: [{ id: { open_id: "ou_bot" } }] }, "ou_bot", ours), true);
  assert.equal(isAddressed({ chat_type: "group", mentions: [{ id: { open_id: "ou_someone" } }] }, "ou_bot", ours), false);
  assert.equal(isAddressed({ chat_type: "group" }, "ou_bot", ours), false, "names nobody");
  assert.equal(isAddressed({ chat_type: "group", parent_id: "om_bot" }, "ou_bot", ours), true, "a reply to what we said");
  assert.equal(isAddressed({ chat_type: "group", root_id: "om_bot" }, "ou_bot", ours), true, "inside a topic we opened");
  assert.equal(isAddressed({ chat_type: "group" }, undefined, ours), undefined, "unknown, so the group policy applies");
});

test("the task card streams the reply while it is written, and drops it when settled", async () => {
  const { renderCard } = await import("./feishu.ts");
  const base = { title: "Summarise the thread", agentName: "Ada", requesterLabel: "Chris", status: "working" as const };
  const streaming = renderCard({ ...base, text: "So far: **three** points…" }) as { elements: { tag: string; text?: { content: string } }[] };
  assert.ok(streaming.elements.some(element => element.text?.content === "So far: **three** points…"), "the reply so far is on the card");
  assert.ok(streaming.elements.some(element => element.tag === "hr"), "set off from the status line");
  const settled = renderCard({ ...base, status: "done" }) as { elements: { tag: string }[] };
  assert.ok(!settled.elements.some(element => element.tag === "hr"), "nothing streams on a settled card");
});

// ── the silent socket (2026-09-13) ─────────────────────────────────────────────────
test("stopped connections cannot reopen or initiate catch-up", async () => {
  const states: string[] = [];
  let late!: () => void;
  const socket = followSocket(events => {
    late = events.onReady;
    return { start: async () => { throw new Error("late start failure"); }, close() {} };
  }, state => states.push(state));
  socket.stop();
  socket.reopen();
  late();
  await Promise.resolve();
  assert.deepEqual(states, ["connecting"]);
});

test("withDeadline gives a hung call a name and an end", async () => {
  await assert.rejects(withDeadline(new Promise(() => {}), 20, "listing chats"), /listing chats did not answer within 0s/);
  assert.equal(await withDeadline(Promise.resolve("fine"), 20, "x"), "fine");
});

test("a sweep stuck behind a call that never answered is abandoned, and the next one runs; a young one is only skipped", async () => {
  const lines: string[] = [];
  const adapter = new FeishuChannel("a", "b", line => lines.push(line));
  const internals = adapter as unknown as {
    apiClient: unknown;
    receiveMessage: (data: unknown) => unknown;
    catchUp: () => Promise<void>;
    catchingUp: boolean;
    catchUpStartedAt: number;
  };
  internals.receiveMessage = () => ({});
  let listed = 0;
  internals.apiClient = {
    im: {
      chat: { list: async () => { listed += 1; return { data: { items: [] } }; } },
      message: { list: async () => ({ data: { items: [] } }) },
    },
  };
  adapter.lastInboundAt = () => new Date(Date.now() - 60_000).toISOString();

  internals.catchingUp = true;
  internals.catchUpStartedAt = Date.now() - 10_000;
  await internals.catchUp();
  assert.equal(listed, 0, "a sweep that started ten seconds ago is left alone");
  assert.ok(lines.some(l => /catch-up skipped — a sweep started 10s ago is still running/.test(l)), lines.join("\n"));

  internals.catchUpStartedAt = Date.now() - 300_000;
  await internals.catchUp();
  assert.equal(listed, 1, "the stuck one is abandoned and a fresh sweep lists the chats");
  assert.ok(lines.some(l => /abandoning a catch-up sweep stuck for 300s/.test(l)));
  assert.equal(internals.catchingUp, false);
});

test("the socket's state is kept and said; reconnect rebuilds it with the reason on record", () => {
  const lines: string[] = [];
  const adapter = new FeishuChannel("a", "b", line => lines.push(line));
  const internals = adapter as unknown as { noteSocket: (state: "connecting" | "ready" | "lost", why?: string) => void; reopenSocket?: (reason: string) => void; lostTimer?: NodeJS.Timeout };
  assert.equal(adapter.socketStatus(), undefined, "nothing before start");
  // Said as a status line, worded in the reader's language when the channel list is read (INV-1702).
  const said = (locale: "zh" | "en") => statusText(adapter.socketStatus() ?? "", locale);
  internals.noteSocket("connecting");
  assert.match(said("en"), /^socket connecting/);
  internals.noteSocket("ready");
  assert.match(said("en"), /^socket ready for 0m/);
  assert.equal(said("zh"), "连接正常，已持续 0 分钟");
  internals.noteSocket("lost", "pullConnectConfig failed: code=99991663");
  assert.match(said("en"), /^socket lost 0m ago \(pullConnectConfig failed: code=99991663\); reconnecting/);
  assert.equal(said("zh"), "0 分钟前断开（pullConnectConfig failed: code=99991663），正在重连", "the reason stays as the SDK wrote it");
  assert.ok(internals.lostTimer !== undefined, "a lost socket starts the watchdog");
  clearTimeout(internals.lostTimer);

  const reasons: string[] = [];
  adapter.reconnect("nobody home");
  assert.equal(reasons.length, 0, "before start there is nothing to rebuild");
  internals.reopenSocket = reason => reasons.push(reason);
  adapter.reconnect("silent for hours while the account answers");
  assert.deepEqual(reasons, ["silent for hours while the account answers"]);
  assert.ok(lines.some(l => /rebuilding the socket — silent for hours/.test(l)));
});

test("a surface card draws the lines as one block and each press as a button that speaks the action line to its agent (docs/79)", () => {
  const card = renderSurfaceCard(
    {
      surfaceId: "plan",
      agentName: "Ada",
      title: "Plans",
      lines: ["**Which plan?**", "· Plan A", "· Plan B"],
      buttons: [{ label: "Plan A", name: "choose", context: { pick: ["a"] } }, { label: "Skip", name: "skip" }],
    },
    "feishu:oc_room"
  ) as {
    header: { title: { content: string }; template: string };
    elements: { tag: string; text?: { content: string }; actions?: { text: { content: string }; value: Record<string, string> }[] }[];
  };
  assert.equal(card.header.title.content, "Plans");
  assert.equal(card.header.template, "blue");
  assert.equal(card.elements[0]!.text!.content, "**Which plan?**\n· Plan A\n· Plan B");
  const actions = card.elements.find(element => element.tag === "action")!.actions!;
  assert.deepEqual(actions.map(action => action.value), [
    { act: "choose", surface: "plan", agent: "Ada", context: '{"pick":["a"]}', chatKey: "feishu:oc_room" },
    { act: "skip", surface: "plan", agent: "Ada", chatKey: "feishu:oc_room" },
  ]);
  // The press is the page's line, addressed to the agent, so the manager routes it as a typed message.
  assert.equal(surfacePressText(actions[0]!.value as { act: string; surface: string; agent: string; context?: string }), '@Ada [Action "choose" on card plan: {"pick":["a"]}]');
  assert.equal(surfacePressText({ act: "skip", surface: "plan", agent: "Ada", context: "not json" }), '@Ada [Action "skip" on card plan]');
  const untitled = renderSurfaceCard({ surfaceId: "s", agentName: "Ada", lines: [], buttons: [] }) as { header: { title: { content: string } }; elements: unknown[] };
  assert.match(untitled.header.title.content, /Ada 给你看一张卡片/);
  assert.equal(untitled.elements.length, 0);
});

test("the consent card shows the agent's case as a note apart from the action, and nothing when it said nothing (INV-1651)", () => {
  const withCase = renderApprovalCard({ approvalId: "a1", agentName: "Ada", description: "rm -rf build", stakes: "stopped until answered", agentCase: "Ada says (its own words, not checked): the build is stale" }) as { elements: { tag: string; text?: { content: string }; elements?: { content: string }[] }[] };
  const note = withCase.elements.find(e => e.tag === "note" && e.elements?.[0]?.content.startsWith("Ada says"));
  assert.ok(note, "the case is its own note");
  assert.equal(withCase.elements[0]!.text?.content, "rm -rf build", "the action text is untouched");
  const without = renderApprovalCard({ approvalId: "a1", agentName: "Ada", description: "rm -rf build", stakes: "s" }) as { elements: { tag: string }[] };
  assert.equal(without.elements.filter(e => e.tag === "note").length, 1);
});

/** A scripted client that records what the adapter asks of the vendor's message API. */
function recordedMessages(adapter: FeishuChannel, patchAnswer: () => Promise<unknown> = async () => ({ code: 0 })) {
  const calls: { call: string; options: unknown }[] = [];
  (adapter as unknown as { apiClient: unknown }).apiClient = { im: { message: {
    create: async (options: unknown) => { calls.push({ call: "create", options }); return { data: { message_id: "om_created" } }; },
    reply: async (options: unknown) => { calls.push({ call: "reply", options }); return { data: { message_id: "om_replied" } }; },
    patch: async (options: unknown) => { calls.push({ call: "patch", options }); return patchAnswer(); },
  } } };
  return calls;
}

test("a consent card that ended is the same message patched: the request kept, the ending on it, no buttons (INV-2931)", async () => {
  const adapter = new FeishuChannel("a", "b", () => {});
  const calls = recordedMessages(adapter);
  const card = { approvalId: "appr-9", agentName: "Ada", description: "rm -rf build", stakes: "停着，直到有人回复。", action: "在这台电脑上运行命令", agentCase: "Ada 说：构建目录已过期" };

  assert.equal(await adapter.postApprovalCard("feishu:ou_1", card, "feishu:oc_room"), "om_created", "the message id is handed back: it is what a later patch names");
  assert.equal(await adapter.postApprovalCard("feishu:ou_1", card, "feishu:oc_room:om_root"), "om_replied", "in a topic too");
  const sent = JSON.parse((calls[0]!.options as { data: { content: string } }).data.content) as { config: { update_multi?: boolean }; elements: { tag: string }[] };
  assert.equal(sent.config.update_multi, true, "sent as a shared card, which is what the vendor rewrites");
  assert.equal(sent.elements.filter(element => element.tag === "action").length, 1, "waiting: it has its buttons");

  await adapter.endWaitCard("om_created", { kind: "approval", card, how: "allowed", mark: "已允许 · Chris · 在应用里" });
  const patch = calls.filter(entry => entry.call === "patch").map(entry => entry.options as { path: unknown; data: { content: string } });
  assert.equal(patch.length, 1);
  assert.deepEqual(patch[0]!.path, { message_id: "om_created" });
  assert.deepEqual(JSON.parse(patch[0]!.data.content), {
    config: { wide_screen_mode: true, update_multi: true },
    header: { title: { tag: "plain_text", content: "Ada 请你确认" }, template: "grey" },
    elements: [
      { tag: "div", text: { tag: "plain_text", content: "在这台电脑上运行命令" } },
      { tag: "div", text: { tag: "lark_md", content: "rm -rf build" } },
      { tag: "note", elements: [{ tag: "plain_text", content: "Ada 说：构建目录已过期" }] },
      { tag: "hr" },
      { tag: "div", text: { tag: "plain_text", content: "已允许 · Chris · 在应用里" } },
      { tag: "note", elements: [{ tag: "plain_text", content: "这张卡片已结束,按钮不再可用。" }] },
    ],
  });
});

test("a question card that ended is patched the same way, and says expired without saying refused", async () => {
  const adapter = new FeishuChannel("a", "b", () => {});
  const calls = recordedMessages(adapter);
  const card = { questionId: "q-1", agentName: "Ada", question: "发给全组还是只发你？", options: ["全组", "只发我"] };
  assert.equal(await adapter.postQuestionCard("feishu:ou_1", card, "feishu:oc_room"), "om_created");
  await adapter.endWaitCard("om_created", { kind: "question", card, how: "expired", mark: "已过期:没有人在时限内回复(没有人拒绝)" });
  const content = (calls.at(-1)!.options as { data: { content: string } }).data.content;
  const patched = JSON.parse(content) as { header: { title: { content: string }; template: string }; elements: { tag: string; text?: { content: string } }[] };
  assert.equal(patched.header.title.content, "Ada 有个问题要先问你");
  assert.equal(patched.header.template, "grey");
  assert.deepEqual(patched.elements.map(element => element.tag), ["div", "hr", "div", "note"], "no action element: nothing left to press");
  assert.equal(patched.elements[0]!.text?.content, "发给全组还是只发你？");
  assert.doesNotMatch(content, /已拒绝/);
});

test("a card patch the vendor refuses is thrown to the caller, whether the client throws or answers with a code", async () => {
  const ended = { kind: "approval" as const, card: { approvalId: "a1", agentName: "Ada", description: "rm -rf build", stakes: "s" }, how: "refused" as const, mark: "已拒绝" };
  const coded = new FeishuChannel("a", "b", () => {});
  recordedMessages(coded, async () => ({ code: 230031, msg: "The message is too old to be updated." }));
  await assert.rejects(coded.endWaitCard("om_old", ended), /card update refused: 230031 The message is too old/);
  const thrown = new FeishuChannel("a", "b", () => {});
  recordedMessages(thrown, async () => { throw new Error("Request failed with status code 400"); });
  await assert.rejects(thrown.endWaitCard("om_old", ended), /status code 400/);
  await assert.rejects(new FeishuChannel("a", "b", () => {}).endWaitCard("om_old", ended), /missing API client/);
});

test("retry the connection for the second chunk without repeating the first", async () => {
  const adapter = new FeishuChannel("a", "b", () => {});
  const calls: string[] = [];
  (adapter as unknown as { apiClient: unknown }).apiClient = { im: { message: {
    create: async ({ data }: { data: { content: string } }) => {
      calls.push(data.content);
      if (calls.length === 2) throw Object.assign(new Error("connect"), { code: "ECONNREFUSED" });
      return { data: { message_id: "ok" } };
    },
  } } };
  await adapter.sendToChat("feishu:room", "a".repeat(8000) + "b");
  assert.equal(calls.length, 3);
  assert.notEqual(calls[0], calls[1]);
  assert.equal(calls[1], calls[2]);
});
