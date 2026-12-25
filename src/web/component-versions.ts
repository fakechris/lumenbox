/** Component identities are observations, not an assertion that independent releases must match. */
import { buildInfo } from "../host/build-info.ts";
import { boxCompatibility, BOXD_PROTOCOL } from "../protocol/index.ts";
import { API_VERSION } from "./client-api/schema.ts";
export const COMPONENT_VERSIONS_JS = `
var assessBoxProtocol = ${boxCompatibility.toString()};
var pageBuild = ${JSON.stringify(buildInfo())}, pageApi = ${JSON.stringify(API_VERSION)}, pageBoxProtocol = ${BOXD_PROTOCOL};
function knownBuild(build) {
  return !!(build && build.version && build.version !== "unknown" && build.commit && /^[a-f0-9]{7,40}$/i.test(build.commit));
}
function sameBuild(left, right) {
  return knownBuild(left) && knownBuild(right) && left.version === right.version &&
    (left.commit.indexOf(right.commit) === 0 || right.commit.indexOf(left.commit) === 0);
}
function buildLabel(build) {
  return build ? [build.version || "?", build.commit || "?"].join(" · ") : t("ui.versions.unknown");
}
function observedText(value) {
  var at = Date.parse(value);
  return isNaN(at) ? String(value) : new Date(at).toLocaleString();
}
function componentVersions(state, machines, meta) {
  var section = el("section", "setting");
  section.appendChild(el("h2", "group", t("ui.next.system.runtimeTitle")));
  if (state && state.provider) section.appendChild(fact(t("ui.next.system.model"), String(state.provider)));
  section.appendChild(fact(t("ui.versions.page"), buildLabel(pageBuild)));
  section.appendChild(fact(t("ui.versions.server"), buildLabel(state.build)));
  var matches = sameBuild(pageBuild, state.build), known = knownBuild(pageBuild) && knownBuild(state.build);
  section.appendChild(el("p", known && !matches ? "needbox" : "why", t(!known ? "ui.versions.unknown" : matches ? "ui.versions.same" : "ui.versions.reload")));
  section.appendChild(fact(t("ui.versions.api"), meta ? meta.api + " · " + t("ui.versions.pageApi") + " " + pageApi : t("ui.versions.unknown")));
  (machines || []).forEach(function (box) {
    var identity = box.identity, build = identity && identity.build;
    var protocol = identity && (identity.selectedProtocol ?? identity.protocol);
    var host = state.protocols || {};
    var decision = assessBoxProtocol(identity, host.boxMin === undefined ? host.box : host.boxMin, host.box);
    var status = decision === "unknown" ? "unknown" : decision === "upgrade-app" ? "upgradeApp" :
      decision === "upgrade-box" ? "incompatible" : sameBuild(build, state.build) ? "same" :
      knownBuild(build) && knownBuild(state.build) ? "compatible" : "unknown";
    var conn = typeof box.connected === "boolean" ? t(box.connected ? "ui.next.box.on" : "ui.next.box.off") + " · " : "";
    section.appendChild(fact(box.name, conn + buildLabel(build)));
    if (identity && identity.observedAt) section.appendChild(fact(t("ui.versions.observed"), observedText(identity.observedAt)));
    section.appendChild(el("p", "why", t("ui.versions." + status) + " · " + t("ui.versions.protocol") + " " + (protocol === undefined ? "?" : protocol)));
  });
  section.appendChild(el("p", "why", t("ui.versions.clients")));
  return section;
}
`;
