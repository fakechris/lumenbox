/**
 * Connecting a phone: one icon beside the account, one panel, the code in it (docs/110 §4).
 *
 * The page asks the server for a code and shows what the answer calls for; it decides nothing itself.
 * A code (`POST /api/devices/pairing`) is replaced by a new one before it ends, for as long as somebody
 * is looking. `sign-in-again` comes with where to sign in and back to this panel (sign-in.ts
 * `signInAgainWays`). `phone-lan-off` asks the Owner once for local access. When a phone signs in, the
 * panel names it and offers to remove it.
 */

export const NEXT_PHONE_CODE_CSS = `
.acct-row { display: flex; align-items: stretch; gap: 6px; }
.acct-row .acct-btn { flex: 1; min-width: 0; }
.acct .phone-open { flex: none; width: 44px; display: grid; place-items: center; padding: 0; border-radius: 10px;
  border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; }
.acct .phone-open:hover, .acct .phone-open:focus-visible { border-color: var(--accent); background: var(--accent-soft); }
.phone-code { width: min(320px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); overflow-y: auto; box-sizing: border-box;
  margin: auto; padding: 16px 18px 18px; border: 1px solid var(--border-strong); border-radius: 14px; text-align: center;
  background: var(--surface); color: var(--text); box-shadow: 0 12px 36px rgba(0, 0, 0, .18); }
.phone-code::backdrop { background: rgba(0, 0, 0, .18); }
.phone-code-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; text-align: left; }
.phone-code-head h2 { margin: 0; font-size: 15px; font-weight: 650; }
.phone-code-close { width: 32px; height: 32px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--muted); font-size: 18px; cursor: pointer; }
.phone-code-close:hover { background: var(--rail); color: var(--text); }
.phone-code-frame { width: 212px; height: 212px; margin: 0 auto 12px; display: grid; place-items: center; border-radius: 12px; border: 1px solid var(--border); background: var(--rail); color: var(--muted); }
.phone-code-frame img { display: block; width: 200px; height: 200px; border-radius: 6px; background: #fff; }
.phone-code-frame[data-code] { background: #fff; }
.phone-code-frame[data-done] { color: var(--ok, var(--accent)); }
.phone-code p { margin: 0 0 8px; font-size: 13.5px; line-height: 1.55; overflow-wrap: anywhere; }
.phone-code p.why { color: var(--muted); font-size: 12.5px; white-space: normal; overflow: visible; }
.phone-code .act-primary { display: block; width: 100%; box-sizing: border-box; margin: 4px 0 10px; padding: 10px 12px; text-align: center; text-decoration: none; }
@media (min-width: 721px) {
.phone-code { margin: auto auto 18px 260px; }
body[data-side-collapsed="1"] .acct-row { flex-direction: column; align-items: center; }
body[data-side-collapsed="1"] .acct-row .acct-btn { width: 100%; flex: none; }
body[data-side-collapsed="1"] .acct .phone-open { width: 100%; height: 36px; }
body[data-side-collapsed="1"] .phone-code { margin-left: 76px; }
}
`;

/** The icon itself, drawn once: a code's three corners and a few of its squares. */
const CODE_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">`
  + `<rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1"/>`
  + `<path d="M14 14h2.5v2.5M20.5 14v2.5h-1.5M14 20.5v-1.5M17 20.5h3.5v-1.5" stroke-linecap="round"/></svg>`;

const DONE_ICON = `<svg viewBox="0 0 24 24" width="84" height="84" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"`
  + ` stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.8 2.8L16.5 9.5"/></svg>`;

export const NEXT_PHONE_CODE_BUTTON = `<button type="button" class="phone-open" id="phone-open" aria-haspopup="dialog" aria-label="{{ui.next.mine.connectPhone}}" title="{{ui.next.mine.connectPhone}}">${CODE_ICON}</button>`;

export const NEXT_PHONE_CODE_JS = `
/** Left open longer than this, the panel waits for a press: a screen nobody is at should not go on offering a sign-in. */
function phoneCodeUntil() { return Date.now() + 10 * 60000; }

function openPhoneCode() {
  if (phones.panel) return;
  var dialog = el("dialog", "phone-code"), head = el("div", "phone-code-head"), body = el("div", "phone-code-body");
  var close = el("button", "phone-code-close", "×"), title = el("h2", "", t("ui.next.mine.connectPhone"));
  title.id = "phone-code-title"; dialog.id = "phone-code"; dialog.setAttribute("aria-labelledby", title.id);
  body.setAttribute("aria-live", "polite");
  close.type = "button"; close.setAttribute("aria-label", t("ui.next.phoneCode.close"));
  close.addEventListener("click", function () { dialog.close(); });
  dialog.addEventListener("click", function (event) { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", function () {
    clearTimeout(phones.panel.timer); clearTimeout(phones.panel.poll);
    phones.panel = null;
    dialog.remove();
    if (next.view === "settings") loadPhones();
  });
  head.appendChild(title); head.appendChild(close); dialog.appendChild(head); dialog.appendChild(body);
  document.body.appendChild(dialog);
  phones.panel = { dialog: dialog, body: body, timer: 0, poll: 0, known: null, until: phoneCodeUntil() };
  drawPhoneCode({ kind: "loading" });
  dialog.showModal();
  startPhoneCode(phones.panel);
}

/**
 * Which phones are signed in now, then the first code: a phone that is not among them later is the one that just
 * scanned, so no code is shown before that is known. Opened with the page, the panel is there before the page knows
 * who is signed in, and it names them.
 */
function startPhoneCode(mine) {
  Promise.all([phoneDevicesNow(mine), settings.me ? null
    : readLatest(slotIn(settings, "homeSlot"), "/api/me", function (got) { settings.me = got; }, function () {})]).then(function (read) {
    if (!samePhoneCode(mine)) return;
    if (mine.known) askPhoneCode(); else drawPhoneCode({ kind: "refused", error: read[0] });
  });
}

/** Whether the panel an answer was asked for is still the one that is open. */
function samePhoneCode(mine) { return !!mine && phones.panel === mine; }

/** Resolves with what went wrong, if anything did: the next look, or a retry, asks again. */
function phoneDevicesNow(mine) {
  return getJson("/api/devices").then(function (got) {
    if (!samePhoneCode(mine)) return;
    var devices = got.devices || [], known = mine.known;
    mine.known = devices.map(function (device) { return device.id; });
    var arrived = known && devices.filter(function (device) { return known.indexOf(device.id) < 0; })[0];
    if (arrived) phoneArrived(arrived);
  }, function (error) { return error; });
}

function askPhoneCode() {
  var mine = phones.panel;
  if (!mine || mine.done) return;
  clearTimeout(mine.timer);
  if (Date.now() >= mine.until) { drawPhoneCode({ kind: "paused" }); return; }
  // Until an answer says when to renew, the ten minutes still end: a slow one leaves no code up past them.
  mine.timer = setTimeout(askPhoneCode, mine.until - Date.now());
  if (document.hidden) return; // shown again: the visibility listener asks
  mine.asking = true;
  // Put away and asked for again, the panel may still owe an answer to the request before: only the last one counts.
  var asked = mine.asked = (mine.asked || 0) + 1;
  postJson("/api/devices/pairing", {}).then(function (got) {
    if (!samePhoneCode(mine) || mine.done || asked !== mine.asked) return;
    mine.asking = false;
    if (Date.now() >= mine.until) { drawPhoneCode({ kind: "paused" }); return; }
    drawPhoneCode({ kind: "code", code: got });
    clearTimeout(mine.timer);
    // Half a minute before it ends, so a code just scanned can still be confirmed on the phone; and never sooner than
    // five seconds, so a clock that disagrees with the server's cannot ask in a loop.
    mine.renewAt = Date.now() + Math.max(5000, Date.parse(got.expiresAt) - Date.now() - 30000);
    mine.timer = setTimeout(askPhoneCode, Math.min(mine.renewAt, mine.until) - Date.now());
    mine.watchUntil = Date.parse(got.expiresAt) + 5000;
    watchForPhone(mine);
  }, function (error) {
    if (!samePhoneCode(mine) || mine.done || asked !== mine.asked) return;
    mine.asking = false;
    clearTimeout(mine.timer);
    drawPhoneCode({ kind: "refused", error: error });
  });
}

function watchForPhone(mine) {
  clearTimeout(mine.poll);
  mine.poll = setTimeout(function () {
    if (!samePhoneCode(mine) || mine.done || Date.now() > mine.watchUntil) return; // no code out there still works
    phoneDevicesNow(mine).then(function () { if (samePhoneCode(mine) && !mine.done) watchForPhone(mine); });
  }, 2500);
}

function phoneArrived(device) {
  phones.panel.done = true;
  clearTimeout(phones.panel.timer); clearTimeout(phones.panel.poll);
  drawPhoneCode({ kind: "done", device: device });
}

/** The one way on from what the panel says: pressed, it cannot be pressed again until the answer is drawn. */
function phoneCodeAction(words, act) {
  var button = el("button", "act-primary", words);
  button.type = "button";
  button.addEventListener("click", function () { button.disabled = true; act(); });
  return button;
}

function askPhoneCodeAgain() {
  phones.panel.until = phoneCodeUntil();
  drawPhoneCode({ kind: "loading" });
  if (phones.panel.known) askPhoneCode(); else startPhoneCode(phones.panel);
}

/** The Owner's yes to local access, kept until it is turned off in Settings; then the code. */
function allowPhoneLan() {
  var mine = phones.panel;
  postJson("/api/devices/lan", { enabled: true }).then(function () { if (samePhoneCode(mine)) askPhoneCodeAgain(); },
    function (error) { if (samePhoneCode(mine)) drawPhoneCode({ kind: "refused", error: error }); });
}

function drawPhoneCode(what) {
  var mine = phones.panel, body = mine.body, frame = el("div", "phone-code-frame"), parts = [frame], action = null;
  mine.dialog.dataset.state = what.kind;
  frame.innerHTML = '${CODE_ICON.replace('width="20" height="20"', 'width="72" height="72"')}';
  if (what.kind === "code") {
    var image = el("img", "");
    image.src = "data:image/svg+xml;base64," + btoa(what.code.qrSvg);
    image.alt = t("ui.next.mine.pairAlt");
    frame.replaceChildren(image); frame.dataset.code = "1";
    // An organisation's code holds the server's address, a personal one this computer's key (docs/110 §4).
    var organisation = what.code.link.indexOf("lumenbox://pair#server=") === 0, name = settings.me && settings.me.name;
    parts.push(el("p", "", organisation ? t("ui.next.phoneCode.scanOrganisation") : t("ui.next.phoneCode.scan")));
    if (organisation && name) parts.push(el("p", "", t("ui.next.phoneCode.signsInAs", { name: name })));
    parts.push(el("p", "why", t("ui.next.phoneCode.renews")));
  } else if (what.kind === "paused") {
    action = phoneCodeAction(t("ui.next.phoneCode.show"), askPhoneCodeAgain);
    parts.push(el("p", "", t("ui.next.phoneCode.paused")), action);
  } else if (what.kind === "done") {
    frame.dataset.done = "1";
    frame.innerHTML = '${DONE_ICON}';
    action = phoneCodeAction(t("ui.next.phoneCode.finish"), function () { mine.dialog.close(); });
    var remove = el("button", "act", t("ui.next.phoneCode.remove"));
    remove.type = "button";
    remove.addEventListener("click", function () {
      remove.disabled = true;
      postJson("/api/devices/remove", { id: what.device.id }).then(function () {
        toast(t("ui.next.phoneCode.removed", { device: what.device.name })); if (samePhoneCode(mine)) mine.dialog.close();
      }, function (error) { remove.disabled = false; failed(error); });
    });
    parts.push(el("p", "", t("ui.next.phoneCode.connected", { device: what.device.name })), action, el("p", "why", t("ui.next.phoneCode.notYours")), remove);
  } else if (what.kind === "refused") {
    var error = what.error, data = error.data || {}, code = data.code;
    mine.dialog.dataset.state = code || "failed";
    if (code === "sign-in-again" && (data.signIn || []).length) {
      parts.push(el("p", "", t("ui.next.phoneCode.verifyWhy")));
      data.signIn.forEach(function (way) {
        var link = el("a", "act-primary", way.channel ? t("ui.next.phoneCode.verifyWith", { channel: way.channel }) : t("ui.next.mine.signInAgain"));
        link.href = way.href; parts.push(link); action = action || link;
      });
      parts.push(el("p", "why", t("ui.next.phoneCode.verifyThen")));
    } else if (code === "phone-lan-off") {
      action = phoneCodeAction(t("ui.next.mine.lanEnable"), allowPhoneLan);
      parts.push(el("p", "", t("ui.next.mine.lanAsk")), action);
    } else {
      var says = el("p", "", error.message || String(error));
      says.setAttribute("role", "alert");
      action = phoneCodeAction(t("ui.next.mine.phonesRetry"), code === "phone-lan-network" ? allowPhoneLan : askPhoneCodeAgain);
      parts.push(says, action);
    }
  } else parts.push(el("p", "why", t("ui.next.phoneCode.loading")));
  body.replaceChildren.apply(body, parts);
  if (action) action.focus();
}

(function wirePhoneCode() {
  var open = $("phone-open");
  if (open) open.addEventListener("click", openPhoneCode);
  // A code that ended while the page was out of sight is replaced as soon as it is looked at again.
  document.addEventListener("visibilitychange", function () {
    var mine = phones.panel;
    if (document.hidden || !mine || mine.done || mine.asking || !mine.known) return;
    if (mine.renewAt ? mine.dialog.dataset.state === "code" && Date.now() >= mine.renewAt : mine.dialog.dataset.state === "loading") askPhoneCode();
  });
  var address = new URL(location.href);
  if (address.searchParams.get("connect") !== "phone") return;
  // Back from the sign-in this panel asked for: taken out of the address, so a reload does not open it again.
  address.searchParams.delete("connect");
  history.replaceState(history.state, "", address.href);
  openPhoneCode();
})();
`;
