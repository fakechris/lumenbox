/**
 * A person's sign-ins on the rebuilt Settings → Team pane (INV-2352), moved from the classic page (PR #799): each
 * sign-in a person holds — the door it comes through and its id — and Revoke… on one of them, asked in the page before
 * it is sent to `POST /api/principals/revoke-sign-in`. The person stays a member; only that way in ends.
 *
 * Which sign-ins are offered is the classic page's reading of the roster `GET /api/channels` lists (each person's
 * usable and retired sign-ins): one that no longer works for signing in, or any one of several — for the only Admin,
 * only while another usable one remains. A person's only sign-in is taken away by removing the person. Whether the
 * revocation happens is the server's (people-routes.ts): an Admin only, never the last sign-in, never the only Admin's
 * last usable one; a refusal is shown as the server words it.
 */
export const NEXT_SET_SIGN_INS_JS = `
var signIns = { byId: null, reading: false, open: "", asking: "" };

/** The roster with usable and retired sign-ins, read each time a person's list is opened and after each revocation. */
function loadSignIns(afterWrite) {
  if (signIns.reading && afterWrite !== true) return;
  signIns.reading = true;
  readLatest(slotIn(signIns, "slot"), "/api/channels", function (got) {
    signIns.byId = {};
    (got.principals || []).forEach(function (person) {
      signIns.byId[person.id] = { usable: person.usableSignIns || [], retired: person.retiredSignIns || [] };
    });
  }, function () { signIns.byId = signIns.byId || {}; }).then(function (outcome) {
    if (outcome === "old") return;
    signIns.reading = false;
    if (teamPaneOpen()) render();
  });
}

/** Whether Revoke… is offered on one sign-in: the classic page's rule; the server decides whether it happens. */
function signInRevocable(person, identity) {
  var known = (signIns.byId || {})[person.id] || { usable: [], retired: [] };
  if (known.retired.indexOf(identity) >= 0) return true;
  var others = (person.identities || []).filter(function (other) { return other !== identity; });
  if (!person.lastAdmin) return others.length > 0;
  return others.some(function (other) { return known.usable.indexOf(other) >= 0; });
}

/** The door a sign-in comes through, by the name the Doors pane uses. */
function signInDoor(identity) {
  var door = String(identity).split(":")[0];
  return door === "web" ? t("ui.next.team.door.web") : door;
}

function signInRevoke(person, identity, sure) {
  sure.disabled = true;
  postJson("/api/principals/revoke-sign-in", { principalId: person.id, identity: identity }).then(function () {
    signIns.asking = ""; signIns.byId = null; loadSignIns(true);
    toast(t("ui.next.team.signIns.revoked", { name: person.name, identity: identity }));
    loadPeople();
  }, function (error) {
    signIns.asking = ""; signIns.byId = null; loadSignIns(true); failed(error); loadPeople();
  });
}

function signInRow(person, identity) {
  var row = el("div", "fact"), what = el("span", ""), known = (signIns.byId || {})[person.id] || { retired: [] };
  what.appendChild(el("span", "", signInDoor(identity) + " "));
  what.appendChild(el("code", "", identity));
  if (known.retired.indexOf(identity) >= 0) what.appendChild(el("span", "why", " · " + t("ui.next.team.signIns.retired")));
  row.appendChild(what);
  if (signIns.byId === null || !signInRevocable(person, identity)) return row;
  var key = person.id + "\\n" + identity;
  if (signIns.asking !== key) {
    var revoke = el("button", "act", t("ui.next.team.signIns.revoke"));
    revoke.addEventListener("click", function () { signIns.asking = key; render(); });
    row.appendChild(revoke);
    return row;
  }
  var ask = el("div", "needbox"), both = el("div", "acts");
  var sure = el("button", "act-danger", t("ui.next.team.signIns.revokeSure")), keep = el("button", "act", t("ui.next.team.keep"));
  ask.appendChild(el("div", "", t("ui.next.team.signIns.revokeAsk", { name: person.name, identity: identity })));
  sure.addEventListener("click", function () { signInRevoke(person, identity, sure); });
  keep.addEventListener("click", function () { signIns.asking = ""; render(); });
  both.appendChild(sure); both.appendChild(keep); ask.appendChild(both);
  var whole = el("div", ""); whole.appendChild(row); whole.appendChild(ask);
  return whole;
}

/** "N sign-ins" under a person, opened on a press; null for somebody with none. */
function signInsLine(person) {
  var identities = person.identities || [];
  if (!identities.length) return null;
  var box = el("div", ""), toggle = el("button", "act", t("ui.next.team.signIns.count", { n: identities.length }));
  toggle.addEventListener("click", function () { signIns.open = signIns.open === person.id ? "" : person.id; signIns.asking = ""; signIns.byId = null; render(); });
  box.appendChild(toggle);
  if (signIns.open !== person.id) return box;
  if (signIns.byId === null) loadSignIns();
  identities.forEach(function (identity) { box.appendChild(signInRow(person, identity)); });
  var none = signIns.byId !== null && !identities.some(function (identity) { return signInRevocable(person, identity); });
  if (none) box.appendChild(el("div", "why", t(person.lastAdmin ? "ui.next.team.signIns.onlyAdmin" : "ui.next.team.signIns.only")));
  return box;
}
`;
