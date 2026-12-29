/**
 * A person's phones, in Settings → Mine (INV-2214, docs/110 §4): connect one with a QR code the phone app
 * scans, see which are signed in, remove a lost one — it is signed out at once and wipes what it kept.
 * The QR code is shown only after a sign-in in the last ten minutes (recent-sign-in.ts); an older session is
 * told to sign in again, as minting a token is (INV-2318). Above the list, the name phones show for this installation,
 * which the Owner or an Admin may change (INV-2751, installation-identity.ts).
 */
export const NEXT_SET_PHONES_JS = `
var phones = { devices: null, failed: "", pairing: null, again: "", timer: 0, identity: null, organisation: false, naming: false, relay: null, relayEditing: false, relayDraft: "", relayBusy: false, relayProblem: "" };
/** The platforms this page has a name for; one it does not know is shown as the server said it. */
var KNOWN_PLATFORMS = ["ios", "android", "macos", "windows", "linux"];

function loadPhoneDevices() {
  // A list that could not be read says so, with a way to ask again: never "no phone" when it does not know.
  readLatest(slotIn(phones, "devicesRead"), "/api/devices", function (got) {
    phones.lan = got.lan; phones.relay = got.relay || null; phones.devices = got.devices || []; phones.failed = ""; phones.needsPerson = false;
  }, function (error) {
    phones.devices = []; phones.failed = error.message || String(error);
    phones.needsPerson = error.data?.code === "token-needs-person";
    if (phones.needsPerson) phones.pairing = null;
  })
    .then(function (outcome) { if (outcome !== "old" && next.view === "settings") render(); });
}

function loadPhones() {
  loadPhoneDevices();
  // The name phones show for this installation (INV-2751); unread, the line is simply not there.
  readLatest(slotIn(phones, "identityRead"), "/api/installation", function (got) {
    phones.identity = got.identity || null; phones.organisation = !!got.installation && got.installation.mode === "organisation";
  }, function () { phones.identity = null; })
    .then(function (outcome) { if (outcome !== "old" && next.view === "settings") render(); });
}

/** "Your phones show this computer as …", and for the Owner or an Admin a way to give it another name or its own back. */
function installationNameLine(box) {
  var identity = phones.identity;
  if (!identity) return;
  var line = el("div", "fact");
  line.appendChild(el("span", "", t(phones.organisation ? "ui.next.mine.serverShownAs" : "ui.next.mine.computerShownAs", { name: identity.name })));
  box.appendChild(line);
  if (!canOperateInstallation()) return;
  if (!phones.naming) {
    var rename = el("button", "act", t("ui.next.mine.rename"));
    rename.addEventListener("click", function () { phones.naming = true; render(); });
    line.appendChild(rename);
    return;
  }
  var form = el("div", "acts"), input = el("input"), save = el("button", "act", t("ui.next.mine.saveName")), cancel = el("button", "act", t("ui.next.mine.cancelName"));
  var saveName = function (name) {
    writeLatest(slotIn(phones, "identityRead"), postJson("/api/installation/name", { name: name }), {
      whole: function (got) { phones.identity = got.identity; }, again: loadPhones, done: function () { phones.naming = false; render(); }, failed: failed });
  };
  input.value = identity.name; input.maxLength = 60; input.setAttribute("aria-label", t("ui.next.mine.nameLabel"));
  save.addEventListener("click", function () { saveName(input.value); });
  cancel.addEventListener("click", function () { phones.naming = false; render(); });
  form.appendChild(input); form.appendChild(save);
  if (identity.named) {
    var own = el("button", "act", t("ui.next.mine.defaultName"));
    own.addEventListener("click", function () { saveName(null); });
    form.appendChild(own);
  }
  form.appendChild(cancel);
  box.appendChild(form);
}

/** Optional self-hosted encrypted relay configuration for personal desktop owners. */
function customRelaySection(box) {
  var info = phones.relay;
  if (!info) return;
  var line = el("div", "fact");
  var stateKey = info.connected ? "ui.next.mine.relayConnected" : info.state === "error" ? "ui.next.mine.relayError" : "ui.next.mine.relayConnecting";
  var status = info.url ? t(stateKey) : t("ui.next.mine.relayUnset");
  line.appendChild(el("span", "", t("ui.next.mine.relayTitle") + " · " + (info.url || status) + (info.url ? " · " + status : "")));
  if (info.locked) {
    box.appendChild(line);
    if (info.url && !info.connected && info.error) {
      var lockedErr = el("p", "why", info.error);
      lockedErr.setAttribute("role", "alert"); box.appendChild(lockedErr);
    }
    box.appendChild(el("p", "why", t("ui.next.mine.relayLocked")));
    return;
  }
  function saveRelay(url) {
    // Reject private URL components before sending them. The server also checks loopback and QR size.
    if (url) {
      var parsed;
      try { parsed = new URL(url); } catch { parsed = null; }
      if (!parsed || !["wss:", "ws:"].includes(parsed.protocol) || parsed.username || parsed.password || /[?#]/.test(parsed.href)) {
        phones.relayProblem = t("ui.next.mine.relayFormat");
        render();
        return;
      }
    }
    phones.relayBusy = true; phones.relayProblem = ""; phones.pairing = null; render();
    postJson("/api/devices/relay", { url: url }).then(function (got) {
      phones.relayBusy = false; phones.relayEditing = false; phones.relayDraft = ""; phones.relay = got;
      loadPhones();
    }, function (error) {
      phones.relayBusy = false;
      if (error.data && error.data.code === "sign-in-again") phones.again = error.message;
      else phones.relayProblem = error.message || String(error);
      render();
    });
  }
  if (!phones.relayEditing) {
    var edit = el("button", "act", t(info.url ? "ui.next.mine.relayChange" : "ui.next.mine.relayEdit"));
    edit.disabled = !!phones.relayBusy;
    edit.addEventListener("click", function () {
      phones.relayEditing = true; phones.relayDraft = info.url || ""; phones.relayProblem = ""; render();
    });
    line.appendChild(edit);
    if (info.url) {
      var clear = el("button", "act", t("ui.next.mine.relayClear"));
      clear.disabled = !!phones.relayBusy;
      clear.addEventListener("click", function () { saveRelay(null); });
      line.appendChild(clear);
    }
    box.appendChild(line);
    if (info.url && !info.connected && info.error && !phones.relayProblem) {
      var connErr = el("p", "why", info.error);
      connErr.setAttribute("role", "alert"); box.appendChild(connErr);
    }
    if (phones.relayProblem) {
      var err = el("p", "why", phones.relayProblem);
      err.setAttribute("role", "alert"); box.appendChild(err);
    }
    return;
  }
  box.appendChild(line);
  box.appendChild(el("p", "why", t("ui.next.mine.relayNote")));
  var form = el("div", "acts"), input = el("input"), save = el("button", "act-primary", t("ui.next.mine.relaySave")), cancel = el("button", "act", t("ui.next.mine.cancelName"));
  input.type = "url"; input.value = phones.relayDraft; input.maxLength = 256;
  input.placeholder = t("ui.next.mine.relayPlaceholder");
  input.setAttribute("aria-label", t("ui.next.mine.relayLabel"));
  input.addEventListener("input", function () { phones.relayDraft = input.value; });
  save.disabled = !!phones.relayBusy;
  save.addEventListener("click", function () { saveRelay(phones.relayDraft.trim() || null); });
  cancel.disabled = !!phones.relayBusy;
  cancel.addEventListener("click", function () { phones.relayEditing = false; phones.relayProblem = ""; render(); });
  form.appendChild(input); form.appendChild(save); form.appendChild(cancel);
  box.appendChild(form);
  if (phones.relayProblem) {
    var problemLine = el("p", "why", phones.relayProblem);
    problemLine.setAttribute("role", "alert"); box.appendChild(problemLine);
  }
}

/** What a refusal for an old sign-in says, and where to sign in again. */
function signInAgainNotice(words) {
  var notice = el("div", "needbox"), link = el("a", "", t("ui.next.mine.signInAgain"));
  notice.setAttribute("role", "status");
  notice.appendChild(el("p", "", words));
  link.href = "/login";
  notice.appendChild(link);
  return notice;
}

function phonesBlock() {
  if (phones.devices === null) { phones.devices = []; loadPhones(); }
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var connect = el("button", "act", t("ui.next.mine.connectPhone")), row = el("div", "acts");
  left.appendChild(el("h2", "group", t("ui.next.mine.phones")));
  if (!phones.failed) left.appendChild(el("span", "chip", t("ui.next.mine.phoneCount", { n: phones.devices.length })));
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t(phones.lan === "off" ? "ui.next.mine.lanOff" : phones.lan === "offline" ? "ui.next.mine.lanOffline" : phones.lan === "on" ? "ui.next.mine.lanOn" : "ui.next.mine.phonesNote")));
  installationNameLine(box);
  customRelaySection(box);
  if (phones.relay?.url && !phones.refreshTimer && !phones.failed) {
    phones.refreshTimer = setTimeout(function () {
      phones.refreshTimer = 0;
      if (next.view !== "settings" || settings.pane !== "mine" || mine.tab !== "devices") return;
      if (!phones.relayBusy && !phones.relayEditing && !phones.naming && !phones.pairing) loadPhoneDevices();
    }, 5000);
  }
  if (phones.again) box.appendChild(signInAgainNotice(phones.again));
  if (phones.pairing) {
    // Shown for its two minutes, then taken away: the code in it works once and is stored nowhere it could be read back from.
    var shown = el("div", "needbox"), image = el("img", "pair-qr");
    image.src = "data:image/svg+xml;base64," + btoa(phones.pairing.qrSvg);
    image.alt = t("ui.next.mine.pairAlt");
    shown.appendChild(image);
    shown.appendChild(el("p", "", t("ui.next.mine.pairNote", { minutes: 2 })));
    box.appendChild(shown);
  }
  if (phones.failed) {
    var retry = el("button", "act", t("ui.next.mine.phonesRetry"));
    retry.addEventListener("click", loadPhones);
    box.appendChild(el("p", "why", t("ui.next.mine.phonesFailed", { error: phones.failed })));
    box.appendChild(retry);
    if (phones.needsPerson) {
      if (canOperateInstallation() && settings.setup?.bootstrapPending) {
        var link = el("a", "act", t("ui.channels.bootstrap-pending"));
        link.href = "/bootstrap"; box.appendChild(link);
      } else box.appendChild(el("p", "why", t("ui.next.mine.phoneSignIn")));
      return box;
    }
  } else if (!phones.devices.length) box.appendChild(el("p", "empty", t("ui.next.mine.noPhones")));
  phones.devices.forEach(function (device) {
    var line = el("div", "fact"), remove = el("button", "act", t("ui.next.mine.removePhone"));
    var when = device.lastUsedAt ? " · " + t("ui.next.mine.lastUsed", { when: new Date(device.lastUsedAt).toLocaleDateString() }) : "";
    line.appendChild(el("span", "", device.name + " · " + (KNOWN_PLATFORMS.indexOf(device.platform) >= 0 ? t("ui.next.mine.platform." + device.platform) : device.platform) + when));
    remove.addEventListener("click", function () { postJson("/api/devices/remove", { id: device.id }).then(loadPhones, failed); });
    line.appendChild(remove); box.appendChild(line);
  });
  function problem(error) {
    phones.busy = false; phones.pairing = null;
    if (error.data && error.data.code === "sign-in-again") phones.again = error.message;
    else phones.problem = error.message || String(error);
    loadPhones(); render();
  }
  function checkPaired(code) {
    if (phones.pairing !== code || next.view !== "settings") return;
    getJson("/api/devices").then(function (got) {
      if (phones.pairing !== code) return;
      if (got.devices.some(function (device) { return !phones.devices.some(function (known) { return known.id === device.id; }); })) {
        clearTimeout(phones.timer);
        phones.pairing = null; phones.devices = got.devices; render();
      } else setTimeout(function () { checkPaired(code); }, 2500);
    }, function () { /* The expiry timer reloads the list. */ });
  }
  function requestCode() {
    return postJson("/api/devices/pairing", {}).then(function (got) {
      phones.busy = false; phones.pairing = got;
      setTimeout(function () { checkPaired(got); }, 2500);
      clearTimeout(phones.timer);
      phones.timer = setTimeout(function () { phones.pairing = null; loadPhones(); }, Math.max(0, Date.parse(got.expiresAt) - Date.now()));
      render();
    });
  }
  function change(enabled) {
    phones.busy = true; phones.confirm = false; phones.problem = ""; phones.again = ""; phones.pairing = null; render();
    postJson("/api/devices/lan", { enabled: enabled }).then(function () {
      phones.lan = enabled ? "on" : "off";
      if (enabled) return requestCode();
      phones.busy = false; render();
    }).catch(problem);
  }
  if (phones.problem) {
    var notice = el("p", "why", phones.problem);
    notice.setAttribute("role", "alert"); box.appendChild(notice);
  }
  if (phones.confirm) {
    box.appendChild(el("p", "why", t("ui.next.mine.lanAsk")));
    var enable = el("button", "act-primary", t("ui.next.mine.lanEnable")), cancel = el("button", "act", t("ui.next.mine.cancelName"));
    enable.addEventListener("click", function () { change(true); });
    cancel.addEventListener("click", function () { phones.confirm = false; phones.problem = ""; render(); });
    row.appendChild(enable); row.appendChild(cancel);
  } else {
    connect.disabled = !!phones.busy;
    if (phones.problem || phones.lan === "offline") connect.textContent = t("ui.next.mine.phonesRetry");
    connect.addEventListener("click", function () {
      if (phones.lan === "off" || phones.lan === "offline") { phones.confirm = true; render(); return; }
      phones.problem = ""; phones.again = ""; phones.busy = true; render();
      requestCode().catch(problem);
    });
    row.appendChild(connect);
    if (phones.lan === "on" || phones.lan === "offline") {
      var disable = el("button", "act", t("ui.next.mine.lanDisable"));
      disable.disabled = !!phones.busy;
      disable.addEventListener("click", function () { change(false); });
      row.appendChild(disable);
    }
  }
  box.appendChild(row);
  return box;
}
`;
