/**
 * What a press leads to, on the rebuilt page: the button on an inbox row that goes where the row is dealt with, and what
 * each button of a card waiting on the person does, as its title (INV-2422). The paragraph under the buttons that used to
 * say it is gone: a button that needs a paragraph to be used is misnamed, so the buttons were renamed instead.
 */
export const UI_NEXT_PRESS: Record<string, readonly [string, string]> = {
  "ui.next.card.actionLine": ["[Action {name} on card {id}{context}]", "[Action {name} on card {id}{context}]"],
  "ui.next.card.pressed": ["选择已发送", "Choice sent"],
  "ui.next.card.unknown": ["无法确认是否已送达，请先核对会话再重试。", "Delivery is uncertain. Check the conversation before trying again."],
  "ui.next.inbox.go": ["去{place}处理", "Go to {place}"],
  // Pressing an item under "Needs you" lands on its message (INV-2739): beside it, the way to its card, else to its work.
  "ui.next.land.answer": ["在这里回应", "Answer it"],
  "ui.next.land.open": ["打开这项工作", "Open the work"],
  "ui.next.land.report": ["报告", "the report"],
  // Which agent answers a person's direct messages in a chat channel, and the press that makes it this one (INV-2221).
  "ui.next.member.homeUnavailable": ["请用有操作权限的成员账号登录，再选择该账号能访问的智能体接手私聊。", "Sign in as a member with driver access and choose an agent available to that account for direct messages."],
  "ui.next.member.makeHome": ["让它接手我的私聊", "Have it answer my direct messages"],
  "ui.next.member.isHome": ["你在聊天渠道里的私聊，不 @ 名字时由它接手。", "It answers your direct messages in a chat channel, when you name nobody."],
  "ui.next.member.homeSet": ["以后你的私聊由它接手。", "It answers your direct messages from now on."],
  "ui.next.agent.home": ["回答你的私聊", "Answers your DMs"],
  // A request for words is answered by replying in the conversation (INV-2384).
  "ui.next.need.replyBelow": ["在下面回复", "Reply below"],
  // A card answered in words, and the answer shown as the person's (INV-2379).
  "ui.next.state.answered": ["已答复，等它接着做", "Answered, its move"],
  "ui.next.need.reply": ["回复", "Reply"],
  "ui.next.receipt.answeredSaid": ["已答复：{text}", "Answered: {text}"],
  "ui.next.receipt.returnedSaid": ["已打回修改：{text}", "Sent back: {text}"],
  "ui.next.chat.answeredOn": ["回复「{title}」", "Reply on “{title}”"],
  "ui.next.chat.returnedOn": ["打回「{title}」", "Sent back “{title}”"],
  "ui.next.adjust.title": ["放手程度和要等的工作", "How far it goes alone, and what it waits on"],
  "ui.next.act.leaveOff": ["不用再开了", "Leave it off"],
  "ui.next.act.markDone": ["算它完成了", "Count it as done"],
  "ui.next.panel.markDoneFailed": ["未能结束这项工作。请查看面板里的最新状态，再决定是否继续或停止。", "Couldn't close this work. Check its latest status in the panel before deciding whether to continue or stop it."],
  "ui.next.need.answerThere": ["去对话里回答", "Answer in its conversation"],
  "ui.next.need.notNeeded": ["不需要了", "No longer needed"],
  "ui.next.need.nobodys": ["这个请求等的人已不是这里的成员，没有人能回答它。作为管理员，你可以关闭这项工作。", "The person this waits on is no longer a member here, so nobody can answer it. As an administrator you can close this work."],
  "ui.next.need.closeNobodys": ["关闭这项工作", "Close this work"],
  "ui.next.need.notYours": ["这个请求在等提出这项工作的人回答。你可以在对话里补充，不能替对方回答或推迟。", "This waits on the person the work is for. You can add to the conversation; answering or putting it off is theirs."],
  "ui.next.need.title.notNeeded": ["结束这件事：{name}不再做它，也不再等你。", "Ends this: {name} stops working on it and stops waiting for you."],
  "ui.next.need.waited": ["已经等了{n}天。如果答案已经不重要，可以选“不需要了”。", "Waiting for {n} days. If the answer no longer matters, choose No longer needed."],
  "ui.next.done.markedDone": ["已算作完成", "Counted as done"],
  "ui.next.panel.footHint": ["“算它完成了”：这件事到此结束，{name}不再做它，也不再等你。要停止它，在“…”里：先说清会停下什么。", "“Count it as done” closes it: {name} stops working on it and nothing waits on you. To stop it instead, use “…”: it says first what stopping cuts off."],
  "ui.next.panel.footHintWorking": ["{name}正在做这件事，交付后它自己结束。要停止它，在“…”里：先说清会停下什么。", "{name} is working on this, and it ends by itself once delivered. To stop it, use “…”: it says first what will stop."],
  "ui.next.need.next": ["下一件", "Next"],
  // The card above the box you type in, folded to its title and buttons, and what each button does next (INV-2422).
  "ui.next.need.more": ["展开", "Show more"],
  "ui.next.need.less": ["收起", "Show less"],
  "ui.next.later.lead": ["选个时间，到时它会回来：", "Pick when it comes back:"],
  "ui.next.need.title.done": ["告诉{name}你已经做好了，它接着往下做", "Tells {name} you did it, and it carries on"],
  "ui.next.need.title.reply": ["你在下面写的话就是对这件事的回答", "What you type below answers this"],
  "ui.next.need.title.replyBelow": ["你在下面发的下一条消息就是答复", "Your next message below is the answer"],
  "ui.next.need.title.later": ["选个时间，这条提示到时会回来", "Pick a time; this comes back then"],
  "ui.next.need.title.yes": ["{name}照做，只这一次", "{name} goes ahead, this once"],
  "ui.next.need.title.no": ["{name}不做；可以附一句理由", "{name} doesn't; you can add a reason"],
  "ui.next.need.title.accept": ["这件事到此结束", "Ends this work here"],
  "ui.next.need.title.changes": ["带着你的意见退回给{name}继续做", "Returns it to {name} with what you write"],
};
