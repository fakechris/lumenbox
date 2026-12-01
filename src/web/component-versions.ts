/** Component identities are observations, not an assertion that independent releases must match. */
import { buildInfo } from "../host/build-info.ts";
import { BOXD_PROTOCOL } from "../protocol/index.ts";
import { API_VERSION } from "./client-api/schema.ts";
export const COMPONENT_VERSIONS_JS = `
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
function componentVersions(state, machines, meta) {
  var section = el("section", "setting");
  section.appendChild(el("h2", "group", t("ui.versions.title")));
  section.appendChild(fact(t("ui.versions.page"), buildLabel(pageBuild)));
  section.appendChild(fact(t("ui.versions.server"), buildLabel(state.build)));
  var matches = sameBuild(pageBuild, state.build), known = knownBuild(pageBuild) && knownBuild(state.build);
  section.appendChild(el("p", known && !matches ? "needbox" : "why", t(!known ? "ui.versions.unknown" : matches ? "ui.versions.same" : "ui.versions.reload")));
  section.appendChild(fact(t("ui.versions.api"), meta ? meta.api + " · " + t("ui.versions.pageApi") + " " + pageApi : t("ui.versions.unknown")));
  (machines || []).forEach(function (box) {
    var identity = box.connected ? box.identity : undefined, build = identity && identity.build;
    var protocol = identity && identity.protocol;
    var status = typeof protocol !== "number" ? "unknown" : typeof (state.protocols && state.protocols.box) !== "number" ? "unknown" :
      protocol !== state.protocols.box ? "incompatible" : sameBuild(build, state.build) ? "same" :
      knownBuild(build) && knownBuild(state.build) ? "compatible" : "unknown";
    section.appendChild(fact(box.name, buildLabel(build)));
    if (identity && identity.observedAt) section.appendChild(fact(t("ui.versions.observed"), identity.observedAt));
    section.appendChild(el("p", "why", t("ui.versions." + status) + " · " + t("ui.versions.protocol") + " " + (protocol === undefined ? "?" : protocol)));
  });
  section.appendChild(el("p", "why", t("ui.versions.clients")));
  return section;
}
`;
