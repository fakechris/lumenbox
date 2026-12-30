import assert from "node:assert/strict";

/** Exercise the real renderer synchronously, before the browser can deliver unrelated fixture events. */
export async function checkLiveStream(page, where) {
  const got = await page.evaluate(() => {
    const view = $("view");
    const previous = { live: chat.live, entries: chat.entries, forks: chat.forks };
    const agentId = chat.agentId;
    try {
      chat.entries = [{ kind: "text", role: "user", text: "Compare the samples." }];
      chat.forks = [{ id: "job", child: "fork/sample", agentId, title: "Compare", status: "running" }];
      const intro = "## Notes\n\n" + "Stable paragraph.\n\n".repeat(35);
      chat.live = { text: intro + "First", turnId: "stream", doing: "" };
      render();
      scrollToEnd(view);
      // Hold the DOM fixed so that only the transition into a tool pause can move it.
      const stream = chat.live;
      const position = view.scrollTop;
      for (const phase of [null, stream, null, stream]) {
        chat.live = phase;
        scrollToEnd(view);
        if (Math.abs(position - view.scrollTop) > 1) throw Error("tool pause moved the reading position");
      }
      const live = () => view.querySelector("[data-live-bubble]");
      const first = live().querySelector("h2"), earlier = view.querySelector(".thread .msg-me");
      const link = "[source](https://example.org/" + "docs/".repeat(48) + ")";
      const answer = (" item " + link + "\n\n- **First**\n- Second\n\n").repeat(4) + "End.";
      let back = 0, exposed = false, old = view.scrollTop;
      for (let i = 0; i < answer.length; i += 11) {
        chat.live.text += answer.slice(i, i + 11);
        patchLiveInPlace();
        exposed ||= live().textContent.includes("https://example.org/");
        back = Math.max(back, old - view.scrollTop);
        old = view.scrollTop;
      }
      const same = live().querySelector("h2") === first;
      const matches = live().innerHTML === bubble({ role: "assistant", text: chat.live.text }, true).innerHTML;
      view.scrollTop -= 320;
      syncChatScrollMode(view);
      const reading = view.scrollTop, start = first.getBoundingClientRect().top;
      chat.live.text += "\n\nMore text.";
      patchLiveInPlace();
      handleForkEvent({ type: "tool_start", agentId, conversation: "fork/sample", tool: "Read" });
      handleForkEvent({ type: "fork_update", agentId, conversation: chat.conversation,
        fork: { ...chat.forks[0], status: "done", lastAt: "2026-01-01T00:00:00Z" } });
      const updated = !!view.querySelector('.fork-chip[data-fork-id="job"][data-status="done"]');
      const kept = updated && earlier.isConnected && first.isConnected && Math.abs(first.getBoundingClientRect().top - start) <= 1 && chatScroll.mode === "reading";
      if (!kept) throw Error(JSON.stringify({ reading, now: view.scrollTop, start, position: first.getBoundingClientRect().top,
        mode: chatScroll.mode, connected: first.isConnected, earlier: earlier.isConnected, updated }));
      // An insertion before a long answer changes its document position while the
      // live row gives way to the recorded message. Keep the same reading offset.
      const offset = live().getBoundingClientRect().top;
      chat.entries.push({ role: "assistant", kind: "text", text: "Earlier step.", turnId: "stream" });
      chat.entries.push({ role: "assistant", kind: "text", text: chat.live.text, turnId: "stream", finishing: true });
      chat.live = null;
      render();
      const last = Array.from(view.querySelectorAll(".msg[data-turn=stream]")).at(-1);
      const landed = last && Math.abs(last.getBoundingClientRect().top - offset) <= 1;
      // The next transcript read adds a durable id and may include earlier steps.
      chat.entries.at(-1).finishing = false;
      chat.entries.at(-1).messageId = "answer";
      chat.entries.splice(1, 0, { kind: "text", role: "assistant", text: "Recorded step.", turnId: "stream" });
      render();
      const saved = view.querySelector('[data-entry-key="m:answer"]');
      const stable = saved && Math.abs(saved.getBoundingClientRect().top - offset) <= 1;
      const cases = [
        "Intro\n\n1. One\n\n2. Two\n\nEnd.",
        "Intro\n\n```js\nlet i = 1;\n\nconsole.log(i);\n```\n\nEnd.",
        "## Heading\n\n|A|B|\n|---|---|\n|one|two|\n\nEnd.",
        "[Label][ref]\n\nNext.\n\n[ref]: https://example.org/"
      ];
      const formats = cases.map(sample => {
        const draft = { text: "" };
        let node;
        for (const ch of sample) { draft.text += ch; node = streamBubble(draft); }
        return node.innerHTML === bubble({ role: "assistant", text: sample }, true).innerHTML;
      });
      return { back, same, matches, exposed, kept, landed, stable, formats };
    } finally {
      Object.assign(chat, previous);
      render();
    }
  });
  assert.deepEqual(got, { back: 0, same: true, matches: true, exposed: false, kept: true, landed: true, stable: true, formats: [true, true, true, true] }, where);
}
