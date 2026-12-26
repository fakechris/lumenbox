import { COMPONENT_VERSIONS_JS } from "./component-versions.ts";
/**
 * The rebuilt page (INV-1825, docs/99 §6). Its main line is what a person remembers: which agent, on
 * which computer, they talked to. So it opens on the agents and the conversation with one of them;
 * that agent's work sits pinned in its conversation. What cuts across agents — everything that needs
 * the person, all work — is one click away and never the landing.
 *
 * It reads the endpoints the classic page reads and writes nothing new: no storage changed for it,
 * so the two pages can be switched between at will. It is the page a person gets; the classic one
 * is a link away at the foot of the side column.
 */
import { AGENT_TARGET_LOGIC_JS } from "./agent-target.ts";
import { ROW_ORDER_JS } from "./row-order.ts";
import { NEXT_LOGIC_JS } from "./next-logic-ui.ts"; import { FIRST_SCREEN_LOGIC_JS } from "./first-screen.ts"; import { FIRST_SCREEN_CSS, FIRST_SCREEN_JS } from "./first-screen-ui.ts";
import { NEXT_REMINDER_ENDS_JS } from "./next-reminder-ends-ui.ts";
import { NEXT_VIEWS_JS } from "./next-views-ui.ts";
import { NEXT_PANEL_JS } from "./next-panel-ui.ts";
import { NEXT_CHAT_JS } from "./next-chat-ui.ts";
import { NEXT_CHAT_PATH_LINKIFIER_JS } from "./next-chat-path-linkifier-ui.ts";
import { NEXT_DIAGNOSTICS_JS } from "./next-diagnostics-ui.ts";
import { NEXT_SCREEN_JS } from "./next-screen-ui.ts";
import { NEXT_RUN_CSS, NEXT_RUN_JS } from "./next-run-ui.ts";
import { NEXT_DELEGATE_JS } from "./next-delegate-ui.ts";
import { NEXT_FOLD_CSS, NEXT_FOLD_JS } from "./next-fold-ui.ts";
import { NEXT_BESIDE_CSS, NEXT_BESIDE_JS } from "./next-beside-ui.ts";
import { NEXT_SIDE_FIT_CSS, NEXT_SIDE_FIT_JS } from "./next-side-fit-ui.ts";
import { NEXT_PLACE_JS } from "./next-place-ui.ts";
import { NEXT_BESIDE_SAY_CSS, NEXT_BESIDE_SAY_JS } from "./next-beside-say-ui.ts";
import { NEXT_SESSION_CSS } from "./next-session-ui.ts";
import { NEXT_CONTEXT_VIEW_CSS, NEXT_CONTEXT_VIEW_JS } from "./next-context-view-ui.ts";
import { NEXT_WORK_TIMELINE_CSS, NEXT_WORK_TIMELINE_JS } from "./next-work-timeline-ui.ts";
import { NEXT_SIDE_TABS_CSS, NEXT_SIDE_TABS_JS } from "./next-side-tabs-ui.ts";
import { NEXT_READ_JS } from "./next-read-ui.ts";
import { NEXT_FILES_JS } from "./next-files-ui.ts";
import { NEXT_FILE_ICONS_JS } from "./next-file-icons-ui.ts";
import { NEXT_SETTINGS_JS } from "./next-settings-ui.ts";
import { NEXT_SETTINGS_WORKSPACE_CSS, NEXT_SETTINGS_WORKSPACE_JS } from "./next-settings-workspace-ui.ts";
import { NEXT_SIDEBAR_COLLAPSE_CSS, NEXT_SIDEBAR_COLLAPSE_JS } from "./next-sidebar-collapse-ui.ts";
import { NEXT_AGENT_DRAWER_CSS, NEXT_AGENT_DRAWER_JS } from "./next-agent-drawer-ui.ts";
import { NEXT_AUTO_JS } from "./next-auto-ui.ts";
import { NEXT_AUTO_HOOKS_CSS } from "./next-auto-hooks-ui.ts";
import { NEXT_REMINDER_JS } from "./next-reminder-ui.ts";
import { NEXT_THREAD_JS } from "./next-thread-ui.ts";
import { NEXT_RESULT_JS } from "./next-result-ui.ts";
import { NEXT_TOPICS_JS } from "./next-topics-ui.ts";
import { NEXT_AGENT_CONFIG_JS } from "./next-agent-config-ui.ts";
import { NEXT_AGENT_TOOLS_JS } from "./next-agent-tools-ui.ts";
import { NEXT_SHELF_JS } from "./next-shelf-ui.ts";
import { NEXT_TEAMS_JS } from "./next-teams-ui.ts";
import { NEXT_PANEL_MORE_JS } from "./next-panel-more-ui.ts";
import { NEXT_STOP_WORK_JS } from "./next-stop-work-ui.ts";
import { NEXT_ACTIVITY_JS } from "./next-activity-ui.ts"; import { NEXT_HISTORY_SEARCH_JS } from "./next-history-search-ui.ts";
import { NEXT_MANAGE_JS } from "./next-manage-ui.ts";
import { NEXT_TEACH_JS } from "./next-teach-ui.ts";
import { NEXT_SET_MINE_JS } from "./next-set-mine-ui.ts"; import { NEXT_SET_PHONES_JS } from "./next-set-phones-ui.ts";
import { NEXT_SET_MODEL_JS } from "./next-set-model-ui.ts";
import { NEXT_SET_DOORS_CSS, NEXT_SET_DOORS_JS } from "./next-set-doors-ui.ts";
import { NEXT_SET_CONNECTORS_CSS, NEXT_SET_CONNECTORS_JS } from "./next-set-connectors-ui.ts";
import { NEXT_SET_VAULT_CSS, NEXT_SET_VAULT_JS } from "./next-set-vault-ui.ts";
import { NEXT_SET_PERMISSIONS_CSS, NEXT_SET_PERMISSIONS_JS } from "./next-set-permissions-ui.ts";
import { NEXT_SET_DEVICES_CSS, NEXT_SET_DEVICES_JS } from "./next-set-devices-ui.ts";
import { NEXT_SET_CHAT_CHANNELS_CSS, NEXT_SET_CHAT_CHANNELS_JS } from "./next-set-chat-channels-ui.ts";
import { NEXT_SET_SKILLS_CSS, NEXT_SET_SKILLS_JS } from "./next-set-skills-ui.ts";
import { NEXT_SET_ORG_CONNECTORS_CSS, NEXT_SET_ORG_CONNECTORS_JS } from "./next-set-org-connectors-ui.ts";
import { NEXT_SET_TOPOLOGY_CSS, NEXT_SET_TOPOLOGY_JS } from "./next-set-topology-ui.ts";
import { NEXT_SET_SHARED_CATALOG_CSS, NEXT_SET_SHARED_CATALOG_JS } from "./next-set-shared-catalog-ui.ts";
import { NEXT_SET_TEAM_JS } from "./next-set-team-ui.ts"; import { NEXT_SET_DIRECTORY_CSS, NEXT_SET_DIRECTORY_JS } from "./next-set-directory-ui.ts";
import { NEXT_SET_ORG_SKILLS_CSS, NEXT_SET_ORG_SKILLS_JS } from "./next-set-org-skills-ui.ts";
import { NEXT_SET_LIMITS_JS } from "./next-set-limits-ui.ts";
import { NEXT_SET_HELP_HOOK_JS } from "./next-set-help-hook-ui.ts";
import { NEXT_SET_BOXES_JS } from "./next-set-boxes-ui.ts";
import { NEXT_SET_BOXES_MORE_JS } from "./next-set-boxes-more-ui.ts";
import { NEXT_SET_MEMORY_JS } from "./next-set-memory-ui.ts";
import { NEXT_SET_SUPERVISION_JS } from "./next-set-supervision-ui.ts"; import { NEXT_CALIBRATION_JS } from "./next-calibration-ui.ts";
import { NEXT_SET_GUESTS_JS } from "./next-set-guests-ui.ts"; import { NEXT_SET_ORGANISATION_CSS, NEXT_SET_ORGANISATION_JS } from "./next-set-organisation-ui.ts";
import { NEXT_LOCAL_CSS, NEXT_LOCAL_JS } from "./next-local-ui.ts";
import { NEXT_SET_SHELL_JS } from "./next-set-shell-ui.ts"; import { NEXT_SET_THIS_COMPUTER_CSS, NEXT_SET_THIS_COMPUTER_JS } from "./next-set-this-computer-ui.ts"; import { NEXT_SET_AUDIT_JS } from "./next-set-audit-ui.ts";
import { NEXT_SET_CLIENT_TOKENS_CSS, NEXT_SET_CLIENT_TOKENS_JS } from "./next-set-client-tokens-ui.ts";
import { INSTALLATIONS_JS } from "./installations-ui.ts";
import { NEXT_USAGE_CSS, NEXT_USAGE_HTML, NEXT_USAGE_JS } from "./next-usage-ui.ts";
import { NEXT_SPEND_CSS, NEXT_SPEND_JS } from "./next-spend-ui.ts";
import { NEXT_HEALTH_CSS, NEXT_HEALTH_JS } from "./next-health-ui.ts";
import { NEXT_COMPOSER_JS } from "./next-composer-ui.ts";
import { NEXT_STOP_JS } from "./next-stop-ui.ts";
import { NEXT_ATTACH_CSS, NEXT_ATTACH_JS } from "./next-attach-ui.ts";
import { NEXT_MEMBER_JS } from "./next-member-ui.ts";
import { NEXT_BOXES_JS } from "./next-boxes-ui.ts"; import { PERSONAL_BOX_DIALOG_JS } from "./personal-box-dialog-ui.ts";
import { NEXT_CARDS_CSS, NEXT_CARDS_JS } from "./next-cards-ui.ts";
import { NEXT_ASK_CSS, NEXT_ASK_JS } from "./next-ask-ui.ts";
import { NEXT_NEED_JS } from "./next-need-ui.ts";
import { NEXT_DELIVERED_JS } from "./next-delivered-ui.ts";
import { NEXT_COMMENTS_CSS, NEXT_COMMENTS_JS } from "./next-comments-ui.ts";
import { NEXT_DOCK_CSS, NEXT_DOCK_JS } from "./next-dock-ui.ts";
import { NEXT_FOCUS_CSS, NEXT_FOCUS_JS } from "./next-focus-ui.ts";
import { NEXT_REVIEW_CSS, NEXT_REVIEW_JS } from "./next-review-ui.ts";
import { NEXT_CONTROLS_CSS } from "./next-controls-ui.ts";
import { NEXT_DIAGRAM_CSS, NEXT_DIAGRAM_JS } from "./next-diagram-ui.ts";
import { NEXT_RECAP_CSS, NEXT_RECAP_JS } from "./next-recap-ui.ts";
import { NEXT_FORK_CSS, NEXT_FORK_JS } from "./next-fork-ui.ts";
import { NEXT_LINE_JS } from "./next-line-ui.ts";
import { NEXT_SYSTEM_JS } from "./next-system-ui.ts";
import { NEXT_EVENTS_JS } from "./next-events-ui.ts";
import { NEXT_ACCOUNT_CSS, NEXT_ACCOUNT_HTML, NEXT_ACCOUNT_JS } from "./next-account-ui.ts";
import { SIGN_IN_AGAIN_JS, STRIP_TOKEN_JS } from "./token-url-ui.ts"; import { FILL_WORDS_JS } from "../i18n/fill.ts";
const STYLE = `
:root {
  --sidebar: var(--rail); --radius-input: 8px;
  --bg: #fdfdfc; --rail: #f5f5f4; --surface: #ffffff; --border: #e6e6e4; --border-strong: #d4d4d2;
  --text: #222326; --soft: #46484e; --muted: #676971;
  --accent: #373855; --accent-soft: #e9e9f3; --blue: #2563bb; --blue-soft: #dbe7f7;
  --ok: #2f7d52; --ok-soft: #e4f0e8; --warn: #88510b; --warn-soft: #fff4e1; --bad: #b04545; --bad-soft: #fbe9e7;
}
html[data-theme="dark"] {
  --bg: #17181b; --rail: #131417; --surface: #202125; --border: #303136; --border-strong: #45474e;
  --text: #e6edf5; --soft: #c2cfde; --muted: #aaadb7;
  --accent: #cbccef; --accent-soft: #333447; --blue: #6aa5f8; --blue-soft: rgba(59,130,246,.18);
  --ok: #4ecb86; --ok-soft: rgba(34,197,94,.15); --warn: #f0b34a; --warn-soft: rgba(245,158,11,.14); --bad: #f08a8a; --bad-soft: rgba(240,90,90,.14);
}
html[data-theme="dark"] .brand .logo { background: #e6edf5; color: #17181b; border-color: #e6edf5; }
html[data-theme="dark"] .act-primary { color: #17181b; } html[data-theme="dark"] .act { --btn-border: #56657a; }
html[data-theme="dark"] .agent:hover { background: rgba(255,255,255,.04); }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { font: 14px/1.55 "IBM Plex Sans", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; color: var(--text); background: var(--bg); display: flex; }
button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; padding: 0; }
a { color: inherit; }
[hidden] { display: none !important; }
.side { width: 248px; flex: none; background: var(--rail); border-right: 1px solid var(--border); display: flex; flex-direction: column; padding: 14px 10px; gap: 6px; min-height: 0; }
.brand { font-size: 16px; letter-spacing: -.025em; display: flex; align-items: center; gap: 10px; font-weight: 600; padding: 0 6px 8px; }
.brand .logo { width: 26px; height: 26px; border-radius: 7px; background: var(--text); color: var(--bg); display: grid; place-items: center; font-weight: 700; font-size: 13px; }
.brand-home { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; color: inherit; text-decoration: none; }
a.brand-home:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 8px; }
.needs { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; justify-content: space-between; padding: 8px 10px; border-radius: 10px; background: var(--warn-soft); color: var(--warn); font-size: 13px; font-weight: 500; }
.agents { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 2px; }
.agent { display: flex; align-items: center; gap: 10px; padding: 8px; border-radius: 10px; text-align: left; width: 100%; }
.agent:hover { background: rgba(31,26,23,.04); }
.agent[aria-current="true"] { background: var(--surface); box-shadow: 0 0 0 1px var(--border); }
.agent .body { line-height: 1.3; }
.agent .role { color: var(--muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--blue); flex: none; }
.count { min-width: 18px; height: 18px; border-radius: 9px; background: var(--accent); color: #fff; font-size: 11px; line-height: 18px; text-align: center; padding: 0 5px; flex: none; }
.side-links { display: flex; flex-direction: column; gap: 2px; border-top: 1px solid var(--border); padding-top: 8px; }
.side-links button, .side-links a { padding: 8px 10px; border-radius: 8px; font-size: 14px; color: var(--soft); text-align: left; text-decoration: none; }
.side-foot { display: flex; align-items: center; gap: 2px; }
.side-foot a { margin-left: auto; font-size: 12px; color: var(--muted); text-align: right; }
.side-foot button { white-space: nowrap; flex: none; }
.side-links [aria-current="true"] { background: var(--surface); box-shadow: 0 0 0 1px var(--border); }
main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
header.bar { min-height: 56px; display: flex; align-items: center; gap: 12px; padding: 0 24px; border-bottom: 1px solid var(--border); flex: none; }
header.bar h1 { font-size: 17px; letter-spacing: -.015em; font-weight: 600; margin: 0; }
header.bar .hint { color: var(--muted); font-size: 13px; }
header.bar .tools { margin-left: auto; display: flex; gap: 6px; }
.seg { padding: 4px 12px; border-radius: 8px; font-size: 13px; color: var(--muted); }
.seg[aria-pressed="true"] { background: var(--surface); color: var(--text); box-shadow: 0 0 0 1px var(--border); }
.view { flex: 1; overflow: auto; padding: 20px 24px 40px; }
#work-tools { align-items: center; flex-wrap: wrap; min-width: 0; max-width: 100%; }
#work-tools .seg { white-space: nowrap; flex: none; }
#work-tools #work-find { flex: 1 1 130px; min-width: 100px; }
@media (max-width: 1000px) {
  body[data-view="work"] header.bar { flex-wrap: wrap; padding-block: 10px; gap: 8px; }
  #work-tools { width: 100%; gap: 3px; }
  #work-tools .seg { padding-inline: 8px; }
}
.side-links > button[data-nav]:hover, .side-need-item:hover { background: var(--surface); color: var(--text); }
#thread-more, #screen-toggle:not([aria-pressed="true"]) { background: transparent; border-color: transparent; color: var(--soft); }
#thread-more:hover, #screen-toggle:hover { background: var(--rail); }
body:not([data-side-collapsed="1"]) .agent:has(.role-warn) .chip-need {
  width: 7px; height: 7px; padding: 0; background: var(--warn); font-size: 0; overflow: hidden;
}
#view > .list { max-width: 1080px; margin-inline: auto; }
#view > .list > h2.group { font-size: 13px; letter-spacing: 0; margin-bottom: 4px; padding: 6px 10px; }
#view > .list > .row { padding: 13px 10px; margin: 0; border: 0; border-bottom: 1px solid var(--border); border-radius: 0; background: transparent; }
#view > .list > .row:is(:hover,:focus-within) { background: var(--rail); }
#view > .list > .row .title { font-weight: 550; line-height: 1.55; }
#view > .list > .row .why { margin-top: 2px; }
@media (max-width: 600px) {
  #view > .list > .row { padding-inline: 2px; gap: 8px; }
  #view > .list > .row .title { white-space: normal; overflow-wrap: anywhere; text-wrap: balance; }
  #view > .list > .row .open { gap: 9px; }
  .thread > .msg-me { max-width: 92%; }
}
.list { max-width: 880px; }
h2.group { font-size: 12px; font-weight: 600; color: var(--muted); letter-spacing: .04em; margin: 22px 0 10px; }
h2.group:first-child { margin-top: 0; }
.row { display: flex; align-items: center; gap: 14px; padding: 12px 16px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; margin-bottom: 8px; }
.row:hover { border-color: var(--border-strong); }
.row .open { flex: 1; min-width: 0; text-align: left; display: flex; align-items: center; gap: 14px; }
.who { width: 28px; height: 28px; border-radius: 50%; background: var(--accent-soft); color: var(--accent); display: grid; place-items: center; font-weight: 600; font-size: 12px; flex: none; }
.body { flex: 1; min-width: 0; }
.title { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.why { color: var(--muted); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.when { color: var(--muted); font-size: 12px; flex: none; }
.meter { height: 3px; border-radius: 2px; background: var(--border); margin-top: 6px; max-width: 260px; }
.meter i { display: block; height: 100%; border-radius: 2px; background: var(--blue); }
.chip { display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px; font-size: 12px; background: var(--rail); color: var(--soft); flex: none; }
.chip.need, .chip-need { background: var(--warn-soft); color: var(--warn); }
.chip-need { display: inline-flex; padding: 2px 8px; border-radius: 999px; font-size: 11px; flex: none; }
.agent .title-row { display: flex; align-items: baseline; min-width: 0; }
.home-mark { margin-left: 6px; font-size: 11px; font-weight: 400; color: var(--soft); flex: none; }
.chip.run, .chip-run { background: var(--blue-soft); color: var(--blue); }
.chip-run { display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px; font-size: 12px; flex: none; }
.chip.done { background: var(--ok-soft); color: var(--ok); }
.chip.stuck { background: var(--bad-soft); color: var(--bad); }
/* Three tiers, so what can be pressed is never read as a label (INV-2189): filled accent for the one answer the card
   expects, a raised outline for the others, red outline for what cannot be undone. Chips stay flat and borderless. */
.act, .act-primary, .act-danger { padding: 6px 14px; border-radius: 8px; border: 1px solid var(--btn-border, var(--border-strong)); background: var(--surface); color: var(--text); }
.act, .act-primary, .act-danger { font-size: 13px; font-weight: 500; flex: none; cursor: pointer; box-shadow: none; }
.act:hover { background: var(--rail); border-color: var(--soft); } .act-danger:hover { background: var(--bad-soft); }
.act-primary { background: var(--accent); color: #fff; border-color: var(--accent); } .act-primary:hover { filter: brightness(.92); }
.act-danger { color: var(--bad); border-color: var(--bad); } .act:disabled, .act-primary:disabled { opacity: .5; cursor: default; }
.acts { display: flex; gap: 6px; flex: none; }
.empty { color: var(--muted); padding: 48px 0; text-align: center; max-width: 880px; }
.board { display: grid; grid-template-columns: repeat(4, minmax(220px, 1fr)); gap: 14px; align-items: start; }
.col { background: var(--rail); border-radius: 14px; padding: 12px; }
.col h2.group { margin: 0 0 10px; }
.card { display: block; width: 100%; text-align: left; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 12px; margin-bottom: 8px; }
.card .title { white-space: normal; margin: 6px 0 2px; }
.card .why { white-space: normal; }
.card .foot { display: flex; align-items: center; gap: 8px; margin-top: 8px; color: var(--muted); font-size: 12px; }
.thread { max-width: 780px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
.pin { display: flex; align-items: center; gap: 12px; padding: 9px 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); width: 100%; text-align: left; }
.thread > .msg, .thread > .msg-me { font-size: 15px; line-height: 1.75; }
.msg, .msg-me { max-width: 100%; overflow-wrap: anywhere; align-self: flex-start; }
.msg { padding: 5px 0; }
.msg > .msg-time { text-align: left; }
.msg :is(h1,h2,h3,h4) { line-height: 1.4; margin: 1.1em 0 .5em; font-weight: 600; }
.msg :is(h1,h2,h3,h4):first-child { margin-top: 0; }
.msg h1 { font-size: 1.35em; } .msg h2 { font-size: 1.2em; } .msg h3 { font-size: 1.08em; }
.msg :is(ol,ul) { padding-inline-start: 1.55em; margin-block: .5em; }
.msg li + li { margin-top: .3em; }
.msg :not(pre) > code { background: var(--rail); padding: .12em .32em; border-radius: 4px; }
.msg-me .why { color: inherit; opacity: .7; font-size: 12px; }
.msg-me { max-width: 84%; align-self: flex-end; padding: 10px 16px; border-radius: 18px 18px 5px 18px; white-space: pre-wrap;
  color: var(--text); background: color-mix(in srgb, var(--text) 6%, var(--bg)); }
html[data-theme="dark"] .msg-me { background: #2b2c32; }
.msg-time { display: block; margin-top: 6px; font-size: 12px; line-height: 1.4; color: var(--muted); text-align: right; white-space: nowrap; }
.msg-time > summary { cursor: pointer; font-weight: inherit; }
.msg-time > summary:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; border-radius: 3px; }
.admin-alert { color: inherit; background: var(--bg, Canvas); border: 1px solid; border-radius: 14px; width: min(40rem, 92vw); max-height: 85vh; overflow: auto; overflow-wrap: anywhere; }
.admin-alert::backdrop { background: #0006; }
.admin-alert .alert-text { white-space: pre-line; }
.admin-alert .act { margin: 6px 8px 8px 0; }
.call-records { max-width: min(34rem, 72vw); text-align: left; overflow-wrap: anywhere; white-space: normal; }
.context-bar { display:flex; height:6px; margin:6px 0; overflow:hidden; border-radius:4px; }
.context-bar span { background:#aa6337; }
.context-bar span:nth-child(2) { background:#5a8e9c; }
.context-bar span:nth-child(3) { background:#87837d; }
.msg-time[open]:has(.call-card) { opacity: 1; }
.call-records .call-card { font-size: 13px; line-height: 1.5; }
.call-records .why { display: block; white-space: normal; overflow-wrap: anywhere; }
.call-card pre.raw { color: var(--text); background: var(--bg); }
.call-card { padding: 8px 0; border-bottom: 1px solid currentColor; }
.call-card summary { cursor: pointer; font-weight: 600; }
.call-activity { margin: 6px 0; padding: 6px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); }
.call-activity summary { font-weight: 400; }
.call-activity .call-steps { margin: 4px 0 0; }
.call-text { margin: 2px 0 4px; color: var(--text); }
.call-text-body { margin-top: 2px; white-space: pre-wrap; overflow-wrap: anywhere; }
.msg-time-exact { display: block; margin-top: 2px; }
.msg-me.unread { position: relative; opacity: .6; margin-bottom: 18px; } /* room for its mark: two in a row never touch (INV-2398) */
.msg-me.msg-folded .msg-body { max-height: 11.5em; overflow: hidden; -webkit-mask-image: linear-gradient(180deg, #000 62%, transparent); mask-image: linear-gradient(180deg, #000 62%, transparent); }
.msg-more { display: inline-block; margin-top: 6px; font-size: 12.5px; font-weight: 600; color: inherit; opacity: .88; text-decoration: underline; text-underline-offset: 3px; }
.msg-more:hover { opacity: 1; }
.msg-scheduled-hint { align-self: flex-start; display: flex; align-items: center; gap: 8px; max-width: 100%; padding: 2px 0; color: var(--muted); font-size: 12.5px; line-height: 1.3; }
.msg-scheduled-hint .msg-routine-summary { white-space: nowrap; }
.msg-scheduled-hint .msg-more { flex: none; min-height: 24px; margin: 0; }
.msg-scheduled-hint:not(.msg-folded) { align-items: flex-start; flex-direction: column; width: 100%; max-width: 82%; }
.msg-scheduled-hint:not(.msg-folded) .msg-body { order: 1; width: 100%; white-space: pre-wrap; overflow-wrap: anywhere; }
.msg-scheduled-hint:not(.msg-folded) .msg-more { order: 2; }
.unread-mark { position: absolute; top: calc(100% + 2px); right: 4px; color: var(--text); font-size: 11px; line-height: 12px; white-space: nowrap; } /* in the gap below the bubble: nothing moves when it goes (INV-2386) */
.send-now { margin-inline-start: 4px; min-height: 24px; padding: 0 4px; border: 0; background: none; color: var(--accent); font: inherit; text-decoration: underline; }
.send-now:disabled { color: var(--muted); text-decoration: none; cursor: default; }
.msg p { margin: 0 0 8px; } .msg p:last-child { margin-bottom: 0; }
.msg pre { background: var(--rail); padding: 14px 16px; border-radius: 8px; overflow: auto; font-size: 12.5px; }
.msg code { font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 12.5px; }
.msg table { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 14px; }
.msg td, .msg th { border-bottom: 1px solid var(--border); padding: 7px 12px; vertical-align: top; }
.msg th { background: var(--rail); text-align: start; font-weight: 600; }
.aside { color: var(--muted); font-size: 13px; align-self: flex-start; max-width: 82%; overflow-wrap: anywhere; }
.fold { color: var(--muted); font-size: 13px; align-self: flex-start; max-width: 100%; }
.fold summary { cursor: pointer; }
.fold ul { list-style: none; margin: 6px 0 0; padding: 0 0 0 14px; border-left: 2px solid var(--border); }
.fold li { padding: 2px 0; overflow-wrap: anywhere; }
.fold li.bad { color: var(--bad); }
.fold b { color: var(--soft); font-weight: 500; }
.livebar { display: flex; align-items: center; gap: 10px; color: var(--muted); font-size: 13px; align-self: flex-start; padding-inline: 8px; }
@keyframes live-shimmer { 0% { background-position: 120% 0; } 100% { background-position: -120% 0; } }
.livebar .live-text { background: linear-gradient(90deg, var(--muted) 0%, var(--text) 45%, var(--muted) 90%); background-size: 220% 100%; }
.livebar .live-text { -webkit-background-clip: text; background-clip: text; color: transparent; animation: live-shimmer 2.4s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) { .livebar .live-text { animation: none; background: none; color: var(--soft); } }
.composer { flex: none; padding: 10px 24px 16px; }
.composer form {
  max-width: 780px; margin: 0 auto; padding: 4px 9px 9px; border-radius: 21px;
  background: var(--surface); border: 1px solid var(--border);
  box-shadow: 0 2px 4px rgb(31 26 23 / 5%), 0 0 0 4px color-mix(in srgb, var(--text) 3%, transparent);
}
.composer form:focus-within {
  border-color: color-mix(in srgb, var(--text) 24%, var(--surface));
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--text) 5%, transparent);
}
#composer-text {
  display: block; width: 100%; min-height: 58px; max-height: min(180px, 30dvh); field-sizing: content; resize: none;
  padding: 10px 9px; border: 0; background: transparent; color: var(--text); font: inherit; font-size: 16px; line-height: 1.5;
}
#composer-text:focus-visible { outline: none; }
#composer-text::placeholder { color: var(--muted); opacity: 1; }
.composer-tools { display: flex; gap: 6px; align-items: center; }
#chat-model {
  flex: 0 1 auto; min-width: 0; width: auto; max-width: 100%; text-overflow: ellipsis; cursor: pointer;
  height: 36px; padding-left: 11px; border: none; border-radius: 18px; color: var(--soft); background-color: transparent;
}
#chat-model:hover, #composer-plus:hover, #chat-model:focus-visible { background-color: var(--bg); color: var(--text); }
#composer-plus:focus-visible { outline: 2px solid var(--accent); }
#composer-capture { flex: none; border: 0; border-radius: 18px; background: transparent; color: var(--soft); font-size: 13px; padding: 0 8px; min-height: 36px; }
#composer-capture::before { content: ""; display: inline-block; width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid currentColor; margin-right: 5px; }
#composer-capture:is(:hover,:focus-visible,[aria-pressed="true"]) { color: var(--accent); background: var(--bg); }
#composer-capture[aria-pressed="true"]::before { background: currentColor; }
#composer-capture[aria-disabled="true"] { color: var(--muted); cursor: help; }
@supports (appearance: base-select) {
  #chat-model, #chat-model::picker(select), #task-control, #task-control::picker(select) { appearance: base-select; }
  #chat-model { align-items: center; field-sizing: content; white-space: nowrap; overflow: hidden; }
  #chat-model::picker-icon { display: none; }
  #chat-model > button { min-width: 0; overflow: hidden; padding: 0; border: none; background: transparent; color: inherit; font: inherit; }
  #chat-model selectedcontent { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #chat-model::picker(select), #task-control::picker(select) {
    padding: 5px; margin-block: 6px; border-radius: 15px; border: 1px solid var(--border);
    min-width: min(230px, 85vw); max-width: min(380px, 90vw); max-height: min(320px, 55dvh);
    background: var(--surface); color: var(--text); box-shadow: 0 6px 24px rgb(0 0 0 / 12%);
  }
  #chat-model option, #task-control option { padding: 9px 12px; border-radius: 10px; font-size: 14px; overflow-wrap: anywhere; white-space: normal; }
  #chat-model option:is(:hover, :focus-visible), #task-control option:is(:hover, :focus-visible) { background: var(--rail); color: var(--text); }
  #chat-model option::checkmark, #task-control option::checkmark { order: 1; margin-left: auto; color: var(--muted); }
}
#composer-send {
  margin-left: auto; height: 36px; min-height: 36px; padding: 0 13px; border-radius: 20px; border: none;
  display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; box-shadow: none;
}
#composer-send:not(.stop) { width: 36px; padding: 0; font-size: 0; background: var(--text); color: var(--surface); }
#composer-form:has(#composer-text:placeholder-shown) #composer-send:not(.stop) { background: var(--muted); }
#composer-send:not(.stop)::before {
  content: ""; width: 20px; height: 20px; background: currentColor;
  clip-path: polygon(12% 44%, 50% 6%, 88% 44%, 81% 51%, 55% 25%, 55% 94%, 45% 94%, 45% 25%, 19% 51%);
}
@media (pointer: coarse) {
  #composer-plus, #composer-send:not(.stop), #composer-send.stop, #chat-model { min-height: var(--ctrl-lg); min-width: var(--ctrl-lg); }
}
@media (forced-colors: active) {
  #composer-send:not(.stop) { width: auto; padding: 0 12px; font-size: 14px; }
  #composer-send:not(.stop)::before { display: none; }
  #composer-text:focus-visible { outline: 2px solid Highlight; }
}
.composer-quote {
  position: relative; width: fit-content; max-width: min(728px, calc(100% - 52px)); box-sizing: border-box; margin: 0 auto 8px max(0px, calc((100% - 780px) / 2 + 52px)); padding: 3px 4px 3px 12px;
  display: flex; align-items: center; gap: 6px; border: 1.5px solid var(--accent); border-radius: 999px; background: var(--bg); color: var(--accent);
}
.composer-quote::after { content: ""; position: absolute; top: 100%; left: 20px; width: 1.5px; height: 8px; margin-top: 1.5px; background: var(--accent); }
.msg-me.has-quote::before { content: ""; position: absolute; bottom: 100%; right: 22px; width: 1.5px; height: 9.5px; background: var(--accent); }
.composer-quote[hidden] { display: none; }
.composer-quote-copy { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 6px; }
.composer-quote-author { flex: none; font-size: 12px; font-weight: 600; }
.composer-quote-text { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12.5px; }
.composer-quote-clear { flex: none; width: 22px; height: 22px; border-radius: 50%; color: inherit; }
.msg-me.has-quote { position: relative; margin-top: 36px; }
.msg-quote {
  position: absolute; right: 0; bottom: 100%; margin-bottom: 9.5px; width: max-content; max-width: min(520px, 72vw); box-sizing: border-box; padding: 3px 12px;
  border: 1.5px solid var(--accent); border-radius: 999px; background: var(--bg); color: var(--accent); font-size: 12.5px; line-height: 1.5;
  overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
}
.composer textarea:disabled, .composer button:disabled { opacity: .45; cursor: not-allowed; } /* a viewer: shut, and looking it (INV-2047) */
.ask { align-self: flex-start; max-width: 82%; background: var(--warn-soft); border-radius: 14px; padding: 10px 14px; }
.ask .acts { margin-top: 8px; flex-wrap: wrap; }
.ask .question-answer { display: flex; gap: 8px; margin-top: 8px; }
.ask .question-answer textarea { flex: 1; min-width: 180px; min-height: 50px; padding: 7px 10px; border: 1px solid var(--border-strong); border-radius: 8px; font: inherit; }
.plan { align-self: stretch; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); padding: 9px 14px; font-size: 13px; }
.plan summary { cursor: pointer; font-weight: 500; }
.plan ul { list-style: none; margin: 8px 0 2px; padding: 0; }
.plan li { padding: 2px 0 2px 20px; position: relative; }
.plan li::before { content: "○"; position: absolute; left: 0; color: var(--muted); }
.plan li.todo-done { color: var(--muted); } .plan li.todo-done::before { content: "✓"; color: var(--ok); }
.plan li.todo-doing { font-weight: 500; } .plan li.todo-doing::before { content: "●"; color: var(--blue); }
.plan li.todo-blocked::before { content: "!"; color: var(--bad); }
header.bar select { font: inherit; font-size: 13px; padding: 4px 8px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); max-width: 260px; }
.tabs { display: flex; gap: 2px; background: var(--bg); border-radius: 9px; padding: 2px; }
.diag-note { background: var(--bg); border-radius: 10px; padding: 10px 12px; color: var(--muted); font-size: 13px; margin-bottom: 14px; }
.diag { width: 100%; border-collapse: collapse; font: 12.5px/1.5 "IBM Plex Mono", ui-monospace, monospace; }
.diag td { padding: 6px 8px; border-top: 1px solid var(--border); vertical-align: top; overflow-wrap: anywhere; }
.diag tr.step td { white-space: nowrap; overflow-wrap: normal; width: 1%; } .diag tr.step td:nth-child(3) { white-space: normal; overflow-wrap: anywhere; width: auto; }
.diag tr.step { cursor: pointer; } .diag tr.step:hover { background: var(--bg); }
.diag .bad { color: var(--bad); }
.raw { background: #26211e; color: #f4efe8; border-radius: 8px; padding: 10px 12px; margin: 4px 0 10px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 320px; overflow: auto; font: 12px/1.5 "IBM Plex Mono", ui-monospace, monospace; }
.ids { font: 12px/1.6 "IBM Plex Mono", ui-monospace, monospace; color: var(--muted); overflow-wrap: anywhere; }
#screen-toggle { margin-left: auto; }
header.bar { position: relative; }
.menu { position: absolute; right: 14px; top: 46px; z-index: 5; display: flex; flex-direction: column; min-width: 180px; padding: 4px; }
.menu { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12); }
.menu[hidden], .find[hidden], .picker[hidden] { display: none; }
.composer { position: relative; }
#composer-send.stop { display: inline-flex; align-items: center; gap: 7px; } #composer-send .square { width: 10px; height: 10px; border-radius: 2px; background: currentColor; }
.picker { position: absolute; bottom: 100%; left: 50%; transform: translateX(-50%); width: min(520px, calc(100% - 32px)); display: flex; flex-direction: column; padding: 4px; }
.picker { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 -8px 24px rgba(0, 0, 0, 0.1); max-height: 280px; overflow: auto; }
.picker button { display: flex; flex-direction: column; gap: 2px; text-align: left; padding: 7px 10px; border-radius: 6px; font-size: 13px; }
.picker button.on, .picker button:hover { background: var(--bg); }
.picker > .why { padding: 8px 10px; } button.box-members { max-width: 100%; text-align: left; } .box-members { color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
.desk { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border-top: 1px solid var(--border); }
.desk .acts { flex-wrap: wrap; } .desk p { margin: 0; white-space: normal; overflow-wrap: anywhere; }
.desk input { flex: 1; min-width: 120px; padding: 5px 10px; border-radius: 8px; border: 1px solid var(--border-strong); background: var(--bg); font: inherit; font-size: 13px; }
.menu button { text-align: left; padding: 8px 10px; border-radius: 6px; font-size: 13px; }
.menu button:hover { background: var(--bg); }
.find { display: flex; align-items: center; gap: 10px; padding: 8px 24px; border-bottom: 1px solid var(--border); }
.find input { flex: 1; max-width: 420px; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--border-strong); background: var(--surface); font: inherit; }
#screen-toggle[aria-pressed="true"] { background: var(--text); color: var(--bg); border-color: var(--text); }
${NEXT_SIDE_FIT_CSS}
.screen > header { display: flex; align-items: center; padding: 10px 14px; border-bottom: 1px solid var(--border); min-height: 52px; }
.screen > header .x { margin-left: auto; font-size: 20px; color: var(--muted); width: 28px; flex: none; }
.screen > header .tabs { min-width: 0; overflow-x: auto; scrollbar-width: none; } .screen > header .tabs .seg { flex: none; }
.screen-body { flex: 1; min-height: 0; overflow: auto; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.screen-body iframe { flex: 1; min-height: 320px; width: 100%; border: 0; border-radius: 10px; background: #000; }
.screen-offline { margin: auto; max-width: 360px; padding: 16px; text-align: center; overflow-wrap: anywhere; }
.screen-offline p { color: var(--soft); }
.screen-offline .acts { justify-content: center; flex-wrap: wrap; }
.screen-controls { display: grid; gap: 8px; }
.files { display: flex; flex-direction: column; }
.files .why { white-space: normal; overflow-wrap: anywhere; }
.files .file { width: 100%; text-align: left; background: none; cursor: pointer; }
.setting { max-width: 640px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px; margin-bottom: 14px; }
.setting h2.group { margin: 0 0 8px; }
.setting .fields { display: flex; gap: 14px; flex-wrap: wrap; margin: 12px 0; }
.setting label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--soft); }
.setting select { padding: 7px 10px; border-radius: 8px; border: 1px solid var(--border-strong); background: var(--bg); color: inherit; font: inherit; }
.setting > label { margin-bottom: 12px; }
body[data-view="auto"] #view > .list { container: routines / inline-size; }
.runs { padding: 4px 14px 12px 52px; }
body[data-view="auto"] #view > .list > .row > .acts { flex-wrap: wrap; max-width: 100%; }
@container routines (max-width: 440px) {
  .list > .row { flex-wrap: wrap; gap: 8px; }
  .list > .row > .open { flex: 1 1 100%; }
  .runs { padding-inline: 12px; }
}
#work-find { width: 180px; padding: 5px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); font: inherit; font-size: 13px; }
.row .under { flex-basis: 100%; display: flex; gap: 8px; align-items: flex-start; }
.row .under:empty { display: none; } .row .decide { flex: 1; display: flex; flex-direction: column; gap: 6px; padding-left: 42px; } .row .decide .why { white-space: normal; }
.row.inbox-row, .row.memory-correction { flex-wrap: wrap; }
.row.inbox-row.inbox-focus { box-shadow: 0 0 0 2px var(--accent); }
.row[data-duty] .body > div, .list h2.group { white-space: normal; overflow-wrap: anywhere; }
.row[data-duty] .open { align-items: flex-start; }
.row[data-duty] .why { line-height: 1.55; }
.row[data-duty] .duty-meta { margin-top: 4px; color: var(--soft); font-size: 12px; }
.row[data-duty] .under { border-top: 1px solid var(--border); padding: 12px 0 2px 42px; gap: 10px; }
.row[data-duty] .under :is(select, textarea) { min-width: 0; max-width: 100%; width: 100%; font: inherit; }
.row[data-duty] .under select { border: 1px solid var(--border-strong); border-radius: 8px; color: inherit; padding: 7px; background: var(--surface); }
.row[data-duty] .under .acts { align-items: center; gap: 10px; }
.row[data-duty] .under .duty-ways { display: flex; flex-direction: column; align-items: stretch; gap: 8px; }
.row[data-duty] .duty-way { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; } .row[data-duty] .duty-way button { flex: none; }
.row[data-duty] .duty-asked { margin-top: 4px; }
@media (max-width: 660px) { .row[data-duty] .under { padding-left: 0; } }
.row .under textarea, .row .under input { flex: 1; padding: 7px 10px; border-radius: 8px; border: 1px solid var(--border-strong); background: var(--bg); font: inherit; }
.row .under textarea { min-height: 90px; }
.row[data-direct] .under { flex-direction: column; min-width: 0; align-items: stretch; }
.row[data-direct] .under :is(details, .why, pre) { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 0; }
.row[data-direct] summary { cursor: pointer; }
.row[data-direct] .acts { flex-wrap: wrap; }
@media (max-width: 660px) {
  .row[data-direct] { flex-wrap: wrap; }
  .row[data-direct] .open { flex-basis: 100%; }
}
.setting input { width: 140px; padding: 7px 10px; border-radius: 8px; border: 1px solid var(--border-strong); background: var(--bg); font: inherit; }
.side-add button { width: 22px; height: 22px; border-radius: 6px; color: var(--muted); font-size: 16px; line-height: 1; }
.side-add button:hover { background: var(--surface); color: var(--text); }
body[data-view="chat"] #view-title { cursor: pointer; }
.setting label { width: 100%; }
.setting label input:not([type]), .setting textarea { width: 100%; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--border-strong); background: var(--bg); font: inherit; }
.setting textarea { min-height: 120px; resize: vertical; }
.panel .setting { border: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; max-width: none; }
.panel .setting .act-primary { align-self: flex-start; }
.toolgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 4px 12px; margin-top: 8px; }
.toolgrid .tool { flex-direction: row; align-items: center; gap: 6px; font-size: 12.5px; color: var(--soft); }
.toolgrid input { width: auto; }
.card-need, .card-stuck, .card-plain { align-self: flex-start; max-width: 82%; border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; }
.card-need { background: var(--warn-soft); border-left: 4px solid var(--warn); } .needdock > .card-plain { border-left: 4px solid var(--accent); }
.card-stuck { background: var(--bad-soft); }
.card-plain { background: var(--surface); border: 1px solid var(--border); min-width: 260px; }
.card-head { font-weight: 600; }
.report { font-size: 13.5px; max-height: 15em; overflow: auto; overflow-wrap: anywhere; border-left: 2px solid var(--border); padding-left: 10px; }
.report p { margin: 0 0 8px; } .report p:last-child { margin-bottom: 0; } .report pre { overflow: auto; font-size: 12.5px; } .report ul, .report ol { margin: 0 0 8px; padding-left: 20px; }
.parts { font-size: 13.5px; overflow-wrap: anywhere; border-left: 2px solid var(--border); padding-left: 10px; display: flex; flex-direction: column; gap: 8px; }
.part b { display: block; font-size: 12px; font-weight: 600; color: var(--soft); } .part .said p { margin: 0 0 6px; } .part .said p:last-child { margin-bottom: 0; }
.part .said ul, .part .said ol { margin: 0 0 6px; padding-left: 20px; } .part .said pre { overflow: auto; font-size: 12.5px; }
.part[data-part="limits"] b, .part[data-part="unverified"] b { color: var(--warn); } .panel .parts { margin-bottom: 12px; }
.card-need .why { white-space: normal; } .card-plain .acts { flex-wrap: wrap; } .card-need input { min-width: 280px; }
.card-need .parts { border-left-color: var(--border-strong); } .card-need .elsewhere, .needbox .elsewhere { align-self: flex-start; }
button.file { width: 100%; text-align: left; background: none; cursor: pointer; font: inherit; color: inherit; } button.file[aria-expanded="true"] { border-color: var(--border-strong); }
.preview { border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; font-size: 13px; background: var(--surface); }
.preview img, .preview video { max-width: 100%; max-height: 420px; border-radius: 6px; align-self: flex-start; } .preview pre { margin: 0; overflow: auto; max-height: 320px; font-size: 12.5px; }
.delivered { margin: 6px 0; } .delivered-row { display: flex; align-items: center; gap: 8px; } .delivered-row .file { flex: 1; min-width: 0; margin: 0; }
.delivered .versions { margin: 4px 0 0 12px; font-size: 12.5px; } .delivered .version { display: block; background: none; border: 0; padding: 2px 0; font: inherit; color: var(--soft); cursor: pointer; text-align: left; }
.delivered .version[aria-expanded="true"] { color: var(--text); } .delivered .embeds { margin-top: 6px; } .evidence { font-size: 13px; color: var(--soft); margin: 4px 0; overflow-wrap: anywhere; }
.preview .report { max-height: 320px; overflow: auto; } .needbox .parts { margin: 8px 0; } .needbox input { width: 100%; margin-top: 10px; }
.card-plain .why, .panel .why { white-space: normal; }
/* What waits on the person: one entry at the end of the conversation, above the box you type in; the thread scrolls above it.
   Its height and what it folds: NEXT_DOCK_CSS in next-dock-ui.ts. */
.jumpbar { height: 0; position: relative; z-index: 3; flex: none; padding: 0 24px; pointer-events: none; } .jumpbar[hidden] { display: none; }
.jumpbar .inner { max-width: 780px; margin: 0 auto; position: relative; }
.jump-btn { position: absolute; bottom: 8px; left: 0; pointer-events: auto; display: inline-flex; align-items: center; gap: 5px; }
.jump-btn { padding: 5px 12px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); }
.jump-btn { font-size: 12.5px; font-weight: 500; box-shadow: 0 4px 14px rgba(0, 0, 0, .1); }
.jump-btn:hover { background: var(--rail); border-color: var(--soft); }
.jump-btn[data-fresh="1"] { background: var(--accent); color: #fff; border-color: var(--accent); }
html[data-theme="dark"] .jump-btn[data-fresh="1"] { color: #17181b; }
.dockbar { flex: none; padding: 10px 24px 0; border-top: 1px solid var(--border); background: var(--bg); } .dockbar[hidden] { display: none; }
.needdock { max-width: 780px; margin: 0 auto; display: flex; flex-direction: column; overflow: auto; }
.needdock > .card-need, .needdock > .card-plain, .needdock > .card-stuck { max-width: none; align-self: stretch; }
.pager { display: flex; align-items: center; gap: 4px; font-size: 12px; color: var(--muted); }
.pager span { margin-right: 4px; } .pager .act { padding: 3px 10px; font-size: 12px; }
.card-need > .said p, .card-plain > .said p, .yours .said p { margin: 0; } .card-need > .said, .card-plain > .said { overflow-wrap: anywhere; }
.yours { border-left: 2px solid var(--warn); padding-left: 10px; font-size: 13.5px; overflow-wrap: anywhere; } .yours b { display: block; font-size: 12px; font-weight: 600; color: var(--warn); }
.embeds { display: flex; flex-direction: column; gap: 8px; } .chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; } .chips .why { white-space: nowrap; }
.chip-file { display: inline-block; max-width: 220px; padding: 2px 10px; border: 1px solid var(--border-strong); border-radius: 999px; background: var(--surface); font-size: 12.5px; text-decoration: none; }
.chip-file { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } button.chip-file[aria-expanded="true"] { background: var(--text); color: var(--bg); border-color: var(--text); }
.receipt { align-self: flex-start; max-width: 100%; display: flex; align-items: baseline; gap: 8px; font-size: 13px; color: var(--soft); text-align: left; }
.receipt .mark { color: var(--ok); flex: none; } .receipt .what { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .receipt .why { flex: none; font-size: 12px; }
.receipt .what-said { flex: 1; min-width: 0; white-space: normal; overflow-wrap: anywhere; }
.status-fail { align-self: flex-start; max-width: 100%; display: flex; flex-direction: column; gap: 4px; }
.status-fail > .receipt { align-self: stretch; }
.consent { align-self: flex-start; max-width: 100%; display: flex; flex-direction: column; gap: 4px; } .consent > .why { padding-left: 20px; font-size: 12px; color: var(--soft); } .receipt .mark-off { color: var(--soft); flex: none; }
.msg-me .quote { display: block; margin: 0 0 4px; padding: 0 0 0 8px; border: 0; border-left: 2px solid currentColor; background: none; color: inherit; opacity: .75; font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
.reply-to { max-width: 780px; margin: 0 auto 6px; display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--muted); }
.reply-to span { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .reply-to button { flex: none; width: 20px; height: 20px; border-radius: 6px; color: var(--muted); }
.panel .report { margin-bottom: 12px; }
.card-plain textarea { width: 100%; min-height: 64px; }
.sent { align-self: flex-start; max-width: 82%; display: flex; flex-direction: column; gap: 4px; font-size: 13.5px; color: var(--soft); }
.sent .why { white-space: normal; }
.topic { align-self: stretch; display: flex; flex-direction: column; gap: 6px; }
.topic-body { display: flex; flex-direction: column; gap: 10px; padding-left: 12px; border-left: 2px solid var(--border); }
.topic .topic-foot { white-space: normal; display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; }
.door { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 5px; margin-right: 7px; vertical-align: -3px; flex: none; }
.msg-me > .door { box-shadow: 0 0 0 1.5px var(--bg); }
.elsewhere { align-self: flex-start; color: var(--soft); font-size: 13px; text-align: left; text-decoration: underline; text-underline-offset: 3px; }
.card-code { display: block; background: var(--surface); border-radius: 8px; padding: 8px 10px; white-space: pre-wrap; overflow-wrap: anywhere; font: 12.5px/1.5 "IBM Plex Mono", ui-monospace, monospace; }
.card-need .acts { flex-wrap: wrap; }
.card-need input { padding: 8px 10px; border-radius: 8px; border: 1px solid var(--border-strong); background: var(--surface); font: inherit; }
.card-need a.act-primary { text-decoration: none; }
.msg-tools { display: none; gap: 4px; margin-top: 6px; }
.msg-unsent { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; padding-top: 6px; border-top: 1px dashed var(--warn); color: var(--warn); font-size: 12.5px; }
.msg-unsent[data-state="sent"], .msg-unsent[data-state="discarded"] { border-top-color: var(--border-strong); color: var(--muted); }
.msg-me:is(:hover,:focus-within,:has(> .msg-time[open])) .msg-tools { display: flex; }
.msg-tools button { border: 0; border-radius: 6px; background: transparent; color: var(--muted); font-size: 12px; padding: 3px 7px; }
.msg-tools button:hover { color: var(--text); background: var(--rail); }
/* Keep a reply's time and actions on one baseline without shifting the next message on hover. */
.msg > .msg-time { display: inline-block; max-width: 100%; vertical-align: top; margin-right: 10px; }
.msg > .msg-tools { display: inline-flex; flex-wrap: wrap; vertical-align: top; margin-top: 1px; }
@media (hover: hover) and (pointer: fine) {
  .msg:not(:hover,:focus-within,:has(> .msg-time[open])) > .msg-tools { visibility: hidden; }
}
@media (hover: none) {
  .msg-me > .msg-tools { display: flex; flex-wrap: wrap; justify-content: flex-end; }
  .msg-tools button { min-height: 32px; }
}
button.row { width: 100%; text-align: left; }
.setting .row .why, .list button.row .why { white-space: normal; }
.setup-step { display: flex; align-items: center; gap: 10px; }
.setup-done { color: var(--ok); width: 16px; } .setup-todo { color: var(--muted); width: 16px; }
button.fact { width: 100%; text-align: left; }
.fact.run-cause { box-shadow: inset 3px 0 0 var(--accent); padding-left: 8px; }
.runs, .under:has(> .notice-run) { container: run-history / inline-size; }
.fact.run-row { display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content; gap: 3px 14px; align-items: baseline; }
.fact.run-row > * { grid-column: 2 / -1; justify-self: start; min-width: 0; max-width: 100%; text-align: left; overflow-wrap: anywhere; white-space: normal; }
.fact.run-row > .run-when { grid-column: 1; grid-row: 1; white-space: nowrap; }
.fact.run-row > .run-summary { grid-column: 2; grid-row: 1; }
.fact.run-row > .run-cost { grid-column: 3; grid-row: 1; justify-self: end; text-align: right; white-space: nowrap; }
@container run-history (max-width: 560px) {
  .fact.auto-mode { flex-wrap: wrap; gap: 6px 12px; }
  .fact.auto-mode .body { flex-basis: 100%; }
  .fact.run-row { grid-template-columns: minmax(0, 1fr) max-content; } .fact.run-row > * { grid-column: 1 / -1; }
  .fact.run-row > .run-when { white-space: normal; }
  .fact.run-row > .run-summary { grid-column: 1 / -1; grid-row: 2; }
  .fact.run-row > .run-cost { grid-column: 2; }
}
@container run-history (max-width: 290px) {
  .fact.run-row { grid-template-columns: minmax(0, 1fr); }
  .fact.run-row > .run-cost { grid-column: 1; grid-row: 2; justify-self: start; }
  .fact.run-row:has(> .run-cost) > .run-summary { grid-row: 3; }
}
.fact.notice-run { flex-wrap: wrap; justify-content: flex-start; align-items: baseline; gap: 4px 12px; min-width: 0; }
.fact.notice-run > span { max-width: 100%; overflow-wrap: break-word; text-align: left; }
.toolrows .toolrow { flex-direction: row; align-items: center; justify-content: space-between; gap: 12px; padding: 3px 0; font-size: 12.5px; color: var(--soft); }
.toolrows select { padding: 3px 6px; font-size: 12.5px; }
.toolrows h2.group { margin: 10px 0 2px; }
.teams { display: flex; gap: 6px; align-items: center; padding: 0 4px 6px; } .teams[hidden] { display: none; }
.teams select, .teams input { flex: 1; min-width: 0; height: 30px; box-sizing: border-box; padding: 0 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); font: inherit; font-size: 12.5px; }
.teams select {
  appearance: none; -webkit-appearance: none; padding-right: 28px;
  background-repeat: no-repeat; background-position: right 9px center;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%2378716c' stroke-width='1.4' stroke-linecap='round'/%3E%3C/svg%3E");
}
.teams button { font-size: 12px; color: var(--muted); }
/* The plus sits at the right of the row under it (first-screen-ui.ts .side-add); the team picker leaves it that room (INV-2370). */
/* .teams:not([hidden]) and .side-add alignment live in next-controls-ui.ts */
/* Making an agent (INV-2370): the three ways, then the templates, each row saying what it brings. */
.ways { display: flex; flex-direction: column; gap: 10px; }
.way { display: flex; flex-direction: column; gap: 3px; text-align: left; padding: 14px 16px; border: 1px solid var(--border-strong); border-radius: 12px; background: var(--surface); }
.way:hover { border-color: var(--text); } .way b { font-size: 15px; } .way .why { white-space: normal; }
.member-target { display: flex; flex-direction: column; gap: 6px; margin: -6px 0 12px; color: var(--muted); font-size: 13px; } .member-target select { margin-left: 6px; }
.way-back { align-self: flex-start; color: var(--muted); font-size: 13px; padding: 2px 0 8px; } .way-back:hover { color: var(--text); }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 2px; } button.chip.on { background: var(--text); color: var(--bg); }
.setting #template-find { width: 100%; box-sizing: border-box; }
.template { display: flex; align-items: flex-start; gap: 12px; padding: 12px 0; border-top: 1px solid var(--border); }
.template .about { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; overflow-wrap: anywhere; }
.template .head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; } .template .why { white-space: normal; }
.template .act { flex: none; }
#panel-inner .fold-body label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--soft); }
#panel-inner .fold-body select, #panel-inner .fold-body input { padding: 6px 10px; border-radius: 8px; border: 1px solid var(--border-strong); background: var(--bg); font: inherit; }
.fact .bad { color: var(--bad); } .fact .warn { color: var(--warn); } .fact code { font-size: 12px; overflow-wrap: anywhere; text-align: right; }
button.link { text-align: left; font-weight: 600; text-decoration: underline; text-decoration-color: var(--border-strong); }
.setting .fold-body > input, .setting .fold-body label > input { width: 100%; max-width: 320px; }
.setting .guidance, .setting .fold-body label { color: var(--soft); font-size: 13px; overflow-wrap: anywhere; }
.setting .guidance { margin: 0; line-height: 1.5; }
.connector-callback { display: grid; justify-items: start; gap: 6px; margin: 10px 0 14px; }
.connector-callback code { width: 100%; }
.connector-callback[hidden] + label { margin-top: 12px; }
.files img { max-width: 100%; border-radius: 8px; border: 1px solid var(--border); }
.files pre.raw { max-height: none; }
.files .report { max-height: none; overflow: visible; border-left: 0; padding-left: 0; margin-top: 8px; }
.setting > label select, .setting > label input { width: 100%; max-width: 420px; }
.setting .acts > input { flex: 1; min-width: 120px; width: auto; }
.setting .fact .acts { flex-wrap: wrap; justify-content: flex-end; } .setting .fact select { padding: 4px 8px; font-size: 12.5px; max-width: 180px; }
.setting .fold-body textarea { min-height: 160px; }
/* Under the desktop app: the header and the brand drag the window; on a Mac the brand sits below the window's buttons. */
body.electron header.bar, body.electron .brand { -webkit-app-region: drag; }
body.electron header.bar button, body.electron header.bar select, body.electron header.bar input, body.electron header.bar a, body.electron .brand a { -webkit-app-region: no-drag; }
body.electron-mac .side { padding-top: 40px; }
.sandbox-why a { color: inherit; text-decoration: underline; margin-right: 8px; }
.shelf .fact { align-items: center; } .shelf h2.group { margin: 10px 0 2px; }
.fold-body { display: flex; flex-direction: column; gap: 8px; padding-top: 8px; }
.fold-body textarea { width: 100%; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--border-strong); background: var(--bg); font: 12.5px/1.5 "IBM Plex Mono", ui-monospace, monospace; }
.fold-body .fact { align-items: center; }
.fact { display: flex; justify-content: space-between; gap: 16px; padding: 6px 0; border-top: 1px solid var(--border); font-size: 13px; }
.setting p.note, .setting div.note { color: var(--muted); font-size: 13px; margin: 2px 0 8px; }
.setting .note.bad, .calib-row .bad { color: var(--bad); } .calib-row .warn { color: var(--warn); }
.calib-item { border-top: 1px solid var(--border); padding: 10px 0; } .calib-row .calib-left { text-align: left; flex: 1; min-width: 0; white-space: normal; }
.fact:first-of-type { border-top: 0; } .fact span:last-child { text-align: right; overflow-wrap: anywhere; }
.scrim { position: fixed; inset: 0; background: rgba(31,26,23,.18); }
.panel { position: fixed; top: 12px; right: 12px; bottom: 12px; width: min(600px, calc(100vw - 24px)); background: var(--surface); border: 1px solid var(--border); border-radius: 16px; box-shadow: 0 18px 50px rgba(31,26,23,.16); display: flex; flex-direction: column; }
/* Beside the conversation, not over it, where there is room (INV-3256): what is opened is read with the conversation still there to act in. */
@media (min-width: 1100px) {
  .panel { position: static; width: min(46vw, 600px); flex: none; min-height: 0; border: 0; border-left: 1px solid var(--border); border-radius: 0; box-shadow: none; }
  .scrim { display: none; }
  body:has(> .panel:not([hidden])) > .screen { display: none; }
}
.panel > header { display: flex; align-items: center; gap: 10px; padding: 14px 18px; border-bottom: 1px solid var(--border); }
.panel > header .tabs { margin-left: auto; }
${NEXT_RUN_CSS}${NEXT_SESSION_CSS}
${NEXT_FOLD_CSS}
${NEXT_CONTEXT_VIEW_CSS}
${NEXT_WORK_TIMELINE_CSS}
${NEXT_USAGE_CSS}
${NEXT_SPEND_CSS}
${NEXT_HEALTH_CSS}
${NEXT_SIDE_TABS_CSS}
${NEXT_BESIDE_CSS}
${NEXT_BESIDE_SAY_CSS}
#member > header .x { margin-left: auto; }
#panel-who { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.panel > header .x { font-size: 20px; color: var(--muted); width: 28px; margin-left: auto; flex: none; }
.panel .inner { padding: 18px; overflow: auto; flex: 1; }
.panel h3 { font-size: 18px; margin: 0 0 6px; overflow-wrap: anywhere; }
.panel .asked { color: var(--soft); margin: 0 0 16px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 9em; overflow: auto; }
.needbox { background: var(--warn-soft); border-radius: 12px; padding: 12px 14px; margin-bottom: 18px; } .needbox .pair-qr { display: block; width: 220px; height: 220px; }
.needbox .acts { margin-top: 10px; flex-wrap: wrap; }
.needbox textarea { width: 100%; margin-top: 10px; min-height: 64px; border: 1px solid var(--border-strong); border-radius: 8px; padding: 8px; font: inherit; background: var(--surface); }
.file { display: flex; justify-content: space-between; gap: 12px; border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; margin: 6px 0; font-size: 13px; text-decoration: none; }
.file .file-size { color: var(--muted); flex: none; }
.file-type-icon { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; flex: none; color: var(--muted); }
.file-type-icon svg { display: block; width: 18px; height: 18px; }
.file .file-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tallies { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; margin: 8px 0; }
.tally { border: 1px solid var(--border); border-radius: 10px; padding: 10px; }
.tally b { display: block; font-size: 20px; }
.tally small { color: var(--muted); display: block; }
.budget { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; background: var(--bg); border-radius: 10px; padding: 10px 12px; margin: 8px 0; font-size: 13px; }
.steps { list-style: none; margin: 0; padding: 0; }
.steps li { display: flex; gap: 10px; padding: 7px 0; border-top: 1px solid var(--border); font-size: 13px; }
.steps li:first-child { border-top: 0; }
.steps .what { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.steps time, .steps .flag { color: var(--muted); flex: none; }
.steps .flag.bad { color: var(--bad); }
.process > summary { cursor: pointer; color: var(--muted); font-size: 13px; padding: 4px 0; }
.foot { display: flex; flex-direction: column; gap: 8px; margin-top: 18px; padding-top: 12px; border-top: 1px solid var(--border); } .foot .acts { flex-wrap: wrap; }
.foot-links { display: flex; gap: 14px; flex-wrap: wrap; font-size: 13px; color: var(--muted); }
.stream-state { position: fixed; left: 50%; top: 10px; transform: translateX(-50%); z-index: 40; background: var(--warn); color: var(--bg); padding: 5px 12px; border-radius: 10px; font-size: 12.5px; }
.toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); background: var(--text); color: var(--bg); padding: 8px 14px; border-radius: 10px; font-size: 13px; max-width: 80vw; }
@media (max-width: 720px) {
  body { flex-direction: column; }
  .side { width: 100%; border-right: 0; border-bottom: 1px solid var(--border); }
  .side { max-height: none; flex: 1; }
  body[data-open="1"] .side { display: none; }
  body:not([data-open="1"]) main { display: none; }
  header.bar { padding: 8px 14px; flex-wrap: wrap; } .view { padding: 14px 14px 44px; } .composer { padding: 8px 14px 12px; }
  .row { flex-wrap: wrap; } .when { display: none; }
  .board { grid-template-columns: 1fr; }
  .panel { inset: 0; width: auto; border-radius: 0; }
  .jumpbar { padding: 0 14px; } .dockbar { padding: 8px 14px 0; }
  .receipt { flex-wrap: wrap; } .receipt .what { flex: 1; white-space: normal; } .receipt .why { flex-basis: 100%; padding-left: 20px; }
  .back { display: inline-flex !important; }
}
@media (max-width: 400px) {
  .thread { container-type: inline-size; }
  .msg-me.unread { margin-bottom: 30px; }
  .unread-mark { width: max-content; max-width: calc(100cqw - 4px); white-space: normal; text-align: right; }
}
.back { display: none; padding: 4px 8px; border-radius: 8px; color: var(--muted); }
`;
export const NEXT_HTML = `<!doctype html>
<html lang="{{@lang}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{@brand.title}}</title>
<link rel="icon" href="data:,">
<script>${STRIP_TOKEN_JS}${SIGN_IN_AGAIN_JS}</script>
<script src="/vendor/markdown-it.js"></script>
<style>${STYLE}${NEXT_SET_DIRECTORY_CSS}${NEXT_SET_ORG_SKILLS_CSS}${FIRST_SCREEN_CSS}${NEXT_SET_ORGANISATION_CSS}${NEXT_SET_DOORS_CSS}${NEXT_SET_CLIENT_TOKENS_CSS}${NEXT_AUTO_HOOKS_CSS}${NEXT_SET_THIS_COMPUTER_CSS}${NEXT_LOCAL_CSS}
${NEXT_DOCK_CSS}${NEXT_FOCUS_CSS}${NEXT_REVIEW_CSS}${NEXT_FORK_CSS}${NEXT_CARDS_CSS}${NEXT_ATTACH_CSS}${NEXT_ASK_CSS}${NEXT_CONTROLS_CSS}
${NEXT_SIDEBAR_COLLAPSE_CSS}${NEXT_SETTINGS_WORKSPACE_CSS}${NEXT_AGENT_DRAWER_CSS}${NEXT_SET_CONNECTORS_CSS}
${NEXT_SET_VAULT_CSS}${NEXT_SET_PERMISSIONS_CSS}${NEXT_SET_DEVICES_CSS}${NEXT_SET_CHAT_CHANNELS_CSS}
${NEXT_COMMENTS_CSS}${NEXT_DIAGRAM_CSS}${NEXT_RECAP_CSS}
${NEXT_SET_SKILLS_CSS}${NEXT_SET_ORG_CONNECTORS_CSS}${NEXT_SET_TOPOLOGY_CSS}${NEXT_SET_SHARED_CATALOG_CSS}${NEXT_ACCOUNT_CSS}</style>
</head>
<body>
<script>
// Before anything is drawn: the theme the person chose, else the one their system asks for. The key is the classic page's.
(function () {
  var saved = null; try { saved = localStorage.getItem("lumen-theme"); } catch (error) {}
  var dark = saved ? saved === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
})();
</script>
<nav class="side" aria-label="{{ui.next.nav.label}}">
  <div class="brand">{{@brand.home}}
    <button type="button" class="side-toggle" id="side-toggle" aria-expanded="true" aria-label="{{ui.next.side.collapse}}" title="{{ui.next.side.collapse}}">«</button></div>
  <div id="box-members" hidden></div>
  <div class="side-needs-box" id="needs-box" hidden>
    <button class="needs" id="inbox-link" data-nav="inbox" hidden><span id="needs" hidden></span><span id="to-read" hidden></span></button>
    <div class="side-needs-list" id="needs-list" hidden></div>
    <div class="side-needs-meta" id="needs-meta" hidden></div>
  </div>
  <div class="side-add"><button id="agent-new" hidden aria-label="{{ui.next.member.add}}" title="{{ui.next.member.add}}">+</button></div>
  <div class="teams" id="teams" hidden></div>
  <div class="agents" id="agents"></div>
  <div class="side-links">
    <button data-nav="search">{{ui.next.side.search}}</button>
    <button data-nav="work">{{ui.next.side.work}}</button>
    <button data-nav="files">{{ui.next.nav.files}}</button>
    <button data-nav="auto">{{ui.next.side.auto}}</button>
    <button data-nav="boxes">{{ui.next.side.boxes2}}</button>
    <button data-nav="settings" hidden>{{ui.next.side.settings}}</button>
${NEXT_ACCOUNT_HTML}
    <div class="side-foot">
      <button id="theme" aria-label="{{ui.next.theme}}" title="{{ui.next.theme}}">◐</button>
      <button id="lang">{{ui.next.lang}}</button>
      <a id="classic" href="/?ui=classic">{{ui.next.classic}}</a>
    </div>
  </div>
</nav>
<main>
  <header class="bar">
    <button class="back" id="back" aria-label="{{ui.next.side.label}}">‹</button>
    <button type="button" class="chat-avatar" id="chat-agent-avatar" aria-label="{{ui.next.member.label}}" title="{{ui.next.member.label}}" hidden></button>
    <h1 id="view-title"></h1><span class="hint" id="view-hint"></span><span class="session-crumb" id="session-crumb" hidden></span>
    <button class="act" id="screen-toggle" aria-pressed="false" hidden>{{ui.next.screen.toggle}}</button>
    <button class="act" id="thread-more" aria-label="{{ui.next.thread.more}}" title="{{ui.next.thread.more}}" hidden>⋯</button>
    <div class="menu" id="thread-menu" hidden>
      <button id="thread-agent">{{ui.next.thread.agent}}</button>
      <button id="thread-find">{{ui.next.thread.find}}</button>
      <button id="thread-export">{{ui.next.thread.export}}</button>
      <button id="thread-link">{{ui.next.thread.link}}</button>
    </div>
    <div class="tools" id="work-tools" hidden>
      <input id="work-find" placeholder="{{ui.next.work.find}}" aria-label="{{ui.next.work.find}}">
      <button class="seg" id="work-system" aria-pressed="false">{{ui.next.work.system}}</button>
      <button class="seg" data-layout="list" aria-pressed="true">{{ui.next.view.list}}</button>
      <button class="seg" data-layout="board" aria-pressed="false">{{ui.next.view.board}}</button>
    </div>
  </header>
  <div class="localband" id="local-band" hidden></div>
  <div class="need-pill-bar" id="need-pill" hidden></div>
  <div class="find" id="find" hidden>
    <input id="find-text" placeholder="{{ui.next.thread.findPlaceholder}}" aria-label="{{ui.next.thread.find}}">
    <span class="why" id="find-count"></span>
    <button id="find-close" aria-label="{{ui.next.card.dismiss}}">×</button>
  </div>
  <section class="view" id="view"></section>
  <div class="jumpbar" id="jump-bar" hidden><div class="inner"><button type="button" class="jump-btn" id="chat-jump"></button></div></div>
  <div class="dockbar" id="dock" hidden></div>
  <div class="side-chips" id="side-chips" role="group" aria-label="{{ui.next.screen.chips}}" hidden></div>
  <div class="composer" id="composer" hidden>
    <div class="picker" id="composer-menu" hidden></div>
    <div class="reply-to" id="reply-to" hidden></div>
    <div class="composer-quote" id="composer-quote" role="group" aria-label="{{ui.next.msg.quotePreview}}" hidden>
      <div class="composer-quote-copy"><div class="composer-quote-author" id="composer-quote-author"></div><div class="composer-quote-text" id="composer-quote-text"></div></div>
      <button type="button" class="composer-quote-clear" id="composer-quote-clear" aria-label="{{ui.next.msg.cancelQuote}}" title="{{ui.next.msg.cancelQuote}}">×</button>
    </div>
    <div class="why" id="composer-watch" role="status" hidden></div>
    <div class="reply-to" id="composer-send-status" role="status" hidden></div>
    <div class="plusmenu" id="plus-menu" hidden></div>
    <div class="attachnote" id="attach-note" role="status" hidden></div>
    <div class="attachrow" id="attach-row" role="list" aria-label="{{ui.attach.list}}" hidden></div><input type="file" id="attach-input" multiple hidden>
    <form id="composer-form">
      <textarea id="composer-text" rows="1"></textarea>
      <div class="composer-tools">
        <button type="button" class="plus" id="composer-plus" aria-label="{{ui.local.plus}}" title="{{ui.local.plus}}" hidden>+</button>
        <select id="chat-model" hidden aria-label="{{ui.next.session.pick}}" title="{{ui.next.session.pick}}"></select>
        <button id="composer-capture" type="button" hidden></button>
        <button class="act-primary" id="composer-send" type="submit">{{ui.next.act.send}}</button>
      </div>
    </form>
    ${NEXT_USAGE_HTML}
  </div>
</main>
<aside class="screen" id="screen" aria-label="{{ui.next.screen.label}}" hidden>
  <header>
    <button type="button" class="beside-back" id="screen-back" hidden>‹ {{ui.next.screen.backToTalk}}</button>
    <span class="tabs">
      <button class="seg" data-screen="desktop" aria-pressed="true">{{ui.next.screen.desktop}}</button>
      <button class="seg" data-screen="files" aria-pressed="false">{{ui.next.screen.files}}</button>
      <button class="seg" data-screen="routines" id="screen-tab-routines" aria-pressed="false">{{ui.next.screen.routines}}</button>
      <button class="seg" data-screen="out" id="screen-tab-out" aria-pressed="false">{{ui.next.screen.out}}</button>
    </span>
    <button type="button" id="screen-wide" aria-pressed="false">⇔</button>
    <button class="x" id="screen-close" aria-label="{{ui.next.act.close}}">×</button>
  </header>
  <div class="screen-body" id="screen-body"></div>
  <div class="beside-say" id="screen-say" hidden></div>
</aside>
<div class="need-scrim" id="need-scrim" hidden></div>
<div class="need-focus" id="need-focus" role="dialog" aria-modal="true" hidden></div>
<div class="scrim" id="scrim" hidden></div>
<aside class="panel" id="panel" aria-label="{{ui.next.panel.label}}" hidden>
  <header><span class="chip" id="panel-chip"></span><span class="when" id="panel-who"></span>
    <button class="x" id="panel-close" aria-label="{{ui.next.act.close}}">×</button></header>
  <div class="inner" id="panel-inner"></div>
</aside>
<aside class="panel" id="member" aria-label="{{ui.next.member.label}}" hidden>
  <header><b id="member-title"></b><button class="x" id="member-close" aria-label="{{ui.next.act.close}}">×</button></header>
  <div class="inner" id="member-inner"></div>
</aside>
<div class="toast" id="toast" role="status" hidden></div>
<div class="stream-state" id="stream-state" role="status" hidden></div>
<script>
var MSG = {{@messages}};
function t(key, vars) {
  var text = MSG[key] === undefined ? key : MSG[key];
  return fillWords(text, vars);
}
/** A count in words: the key's \`One\` form when there is one of it and the language says one differently ("1 step"), else the key. */
function tCount(key, n, vars) {
  var vals = { n: n }; for (var name in vars || {}) vals[name] = vars[name];
  return t(n === 1 && MSG[key + "One"] !== undefined ? key + "One" : key, vals);
}
${FILL_WORDS_JS}
function $(id) { return document.getElementById(id); }
function el(tag, className, text) {
  var node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
function getJson(path, signal) {
  return fetch(path, { signal: signal, headers: { accept: "application/json", "accept-language": "{{@locale}}" } }).then(function (res) {
    return res.json().then(function (body) {
      if (!res.ok) { var problem = new Error(body && body.error ? body.error : String(res.status)); problem.data = body || {}; problem.status = res.status; throw problem; }
      return body;
    });
  });
}
function postJson(path, body, signal, options) {
  return fetch(path, { method: "POST", signal: signal, headers: { "content-type": "application/json", "accept-language": "{{@locale}}" }, body: JSON.stringify(body) }).then(function (res) {
    return res.json().catch(function () { return {}; }).then(function (data) {
      // A refusal carries what the server said beside its words: "saved, but not in effect" is still a save.
      if (!res.ok) { var problem = new Error(data && data.error ? data.error : String(res.status)); problem.data = data || {}; problem.status = res.status; throw problem; }
      if (options && options.keepEdits) return data;
      // What was typed has been sent: the next redraw shows what the server holds (render in next-views-ui.ts).
      // A field that is about one thing is sent by a call about that thing, and by no other (INV-3536, INV-3550).
      document.querySelectorAll("#view [data-edited], #need-focus [data-edited], #screen-body [data-edited]").forEach(function (node) {
        if (editSentBy(node.dataset.editKey, body)) delete node.dataset.edited;
      });
      return data;
    });
  });
}
var toastTimer = 0;
function toast(text) {
  var node = $("toast"); node.textContent = text; node.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(function () { node.hidden = true; }, 3200);
}
function failed(error) { toast(t("ui.next.failed", { error: error && error.message ? error.message : String(error) })); }
${COMPONENT_VERSIONS_JS}
${NEXT_LOGIC_JS}
${FIRST_SCREEN_LOGIC_JS}
${AGENT_TARGET_LOGIC_JS}
${ROW_ORDER_JS}
${NEXT_VIEWS_JS}
${NEXT_REMINDER_ENDS_JS}
${NEXT_CHAT_JS}
${NEXT_DIAGRAM_JS}
${NEXT_RECAP_JS}
${NEXT_PANEL_JS}
${NEXT_DIAGNOSTICS_JS}
${NEXT_FILE_ICONS_JS}
${NEXT_SCREEN_JS}
${NEXT_READ_JS}
${NEXT_RUN_JS}
${NEXT_FOLD_JS}
${NEXT_DELEGATE_JS}
${NEXT_CONTEXT_VIEW_JS}
${NEXT_WORK_TIMELINE_JS}
${NEXT_SIDE_TABS_JS}
${NEXT_BESIDE_JS}
${NEXT_BESIDE_SAY_JS}
${NEXT_PLACE_JS}
${NEXT_SIDE_FIT_JS}
${NEXT_FILES_JS}
${NEXT_SETTINGS_WORKSPACE_JS}
${NEXT_SETTINGS_JS}
${NEXT_SIDEBAR_COLLAPSE_JS}
${NEXT_AGENT_DRAWER_JS}
${FIRST_SCREEN_JS}
${NEXT_AUTO_JS}
${NEXT_REMINDER_JS}
${NEXT_THREAD_JS}
${NEXT_RESULT_JS}
${NEXT_STOP_JS}
${NEXT_ATTACH_JS}
${NEXT_TOPICS_JS}
${NEXT_AGENT_CONFIG_JS}
${NEXT_AGENT_TOOLS_JS}
${NEXT_SHELF_JS}
${NEXT_TEAMS_JS}
${NEXT_PANEL_MORE_JS}
${NEXT_STOP_WORK_JS}
${NEXT_ACTIVITY_JS}
${NEXT_HISTORY_SEARCH_JS}
${NEXT_MANAGE_JS}
${NEXT_TEACH_JS}
${NEXT_SET_MINE_JS}
${NEXT_SET_PHONES_JS}
${NEXT_SET_CLIENT_TOKENS_JS}
${NEXT_SET_MODEL_JS}
${NEXT_SET_DOORS_JS}
${NEXT_SET_CONNECTORS_JS}
${NEXT_SET_VAULT_JS}
${NEXT_SET_PERMISSIONS_JS}
${NEXT_SET_DEVICES_JS}
${NEXT_SET_CHAT_CHANNELS_JS}
${NEXT_SET_SKILLS_JS}
${NEXT_SET_ORG_CONNECTORS_JS}
${NEXT_SET_TOPOLOGY_JS}
${NEXT_SET_SHARED_CATALOG_JS}
${NEXT_SET_TEAM_JS}
${NEXT_SET_AUDIT_JS}
${NEXT_SET_DIRECTORY_JS}
${NEXT_SET_ORG_SKILLS_JS}
${NEXT_SET_LIMITS_JS}
${NEXT_SET_HELP_HOOK_JS}
${NEXT_SET_BOXES_JS}
${NEXT_SET_BOXES_MORE_JS}
${NEXT_SET_MEMORY_JS}
${NEXT_SET_SUPERVISION_JS}
${NEXT_CALIBRATION_JS}
${NEXT_SET_GUESTS_JS}
${NEXT_SET_ORGANISATION_JS}
${NEXT_SET_SHELL_JS}
${NEXT_SET_THIS_COMPUTER_JS}
${NEXT_SPEND_JS}
${NEXT_HEALTH_JS}
${NEXT_USAGE_JS}
${NEXT_COMPOSER_JS}
${NEXT_MEMBER_JS}
${PERSONAL_BOX_DIALOG_JS}${NEXT_BOXES_JS}
${NEXT_CARDS_JS}
${NEXT_ASK_JS}
${NEXT_LOCAL_JS}
${NEXT_NEED_JS}
${NEXT_DELIVERED_JS}
${NEXT_COMMENTS_JS}
${NEXT_DOCK_JS}
${NEXT_FOCUS_JS}
${NEXT_REVIEW_JS}
${NEXT_FORK_JS}
${NEXT_CHAT_PATH_LINKIFIER_JS}
${NEXT_LINE_JS}
${NEXT_SYSTEM_JS}
${NEXT_EVENTS_JS}
${NEXT_ACCOUNT_JS}
nextStart();
</script>
<script>${INSTALLATIONS_JS}</script>
</body>
</html>`;
