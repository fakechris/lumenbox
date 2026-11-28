/** A client's desktop ticket at the socket's gate (INV-2214): one use, in time, for its desktop, and through the relay only for its own device. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { CLIENT_TICKET_PREFIX, ClientDesktopTickets } from "./desktops.ts";

test("a client's ticket opens its own desktop's view-only stream once, in time; the relay is held to a ticket of its own device; the page's sockets are not this gate's", () => {
  let now = 1_000_000;
  const tickets = new ClientDesktopTickets(() => now), live = () => true;
  const issue = () => tickets.issue({ personId: "dee", credentialId: "dev_1", agentId: "a1", boxId: "default", display: 3 }).ticket;
  const first = issue();
  assert.ok(first.startsWith(CLIENT_TICKET_PREFIX));
  const opened = tickets.admit("/desktop/3/websockify", `?ticket=${first}&x=1`, undefined, live, "default");
  assert.ok(opened !== undefined && !("refused" in opened));
  assert.equal(opened.upstream, "/vnc-ro/3/websockify?x=1", "the view-only stream, and the ticket goes no further");
  assert.deepEqual(tickets.admit("/desktop/3/websockify", `?ticket=${first}`, undefined, live, "default"), { refused: "ticket-used" });
  assert.deepEqual(tickets.admit("/desktop/4/websockify", `?ticket=${issue()}`, undefined, live, "default"), { refused: "ticket-other-desktop" });
  assert.deepEqual(tickets.admit("/desktop/b/other/3/websockify", `?ticket=${issue()}`, undefined, live, "default"), { refused: "ticket-other-desktop" });
  const late = issue();
  now += 60_001;
  assert.deepEqual(tickets.admit("/desktop/3/websockify", `?ticket=${late}`, undefined, live, "default"), { refused: "ticket-expired" });
  assert.deepEqual(tickets.admit("/desktop/3/websockify", `?ticket=${issue()}`, undefined, () => false, "default"), { refused: "ticket-other-person" }, "its holder may no longer watch");
  // Through the relay: a ticket is asked for, and it is its own device's.
  assert.deepEqual(tickets.admit("/vnc-ro/3/websockify", "", "dev_1", live, "default"), { refused: "ticket-missing" });
  assert.deepEqual(tickets.admit("/vnc-ro/3/websockify", `?ticket=${issue()}`, "dev_2", live, "default"), { refused: "ticket-other-person" });
  const relayed = tickets.admit("/vnc-ro/3/websockify", `?ticket=${issue()}`, "dev_1", live, "default");
  assert.ok(relayed !== undefined && !("refused" in relayed) && relayed.upstream === "/vnc-ro/3/websockify" && relayed.via === "device:dev_1");
  // A page's own ticket, or none, from a socket that is not the relay: the page's gate answers it.
  assert.equal(tickets.admit("/desktop/3/websockify", "?ticket=pagesown", undefined, live, "default"), undefined);
  assert.equal(tickets.admit("/desktop/3/websockify", "", undefined, live, "default"), undefined);
});
