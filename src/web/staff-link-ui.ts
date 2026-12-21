/** A new staff member and an additional login for an existing member are distinct choices. */
export const STAFF_LINK_JS = `$("setpadd").onclick = function () {
  var chosen = $("setperson").value;
  var person = people.find(function (p) { return p.id === chosen; });
  var name = person ? person.name : $("setpname").value.trim();
  var identity = $("setpid").value.trim();
  if (!name || !identity || (chosen && !person)) { $("setpeoplestatus").textContent = "{{ui.app.a-person-needs-a-name}}"; return; }
  if (people.some(function (p) { return p.identity === identity || (!chosen && p.id === identity); })) {
    $("setpeoplestatus").textContent = "{{ui.app.login-taken}}"; return;
  }
  people.push({ id: chosen || identity, name: name, role: person ? person.role : $("setprole").value, identity: identity });
  $("setpname").value = ""; $("setpid").value = "";
  renderPeople();
  savePeople();
};`;
