/**
 * The scripts `/app/supervision.js` serves, in the order the page needs them: each settings section and
 * panel that is its own script (Apply update, askInline, Resources, …). Here so the server names one
 * bundle rather than importing three dozen.
 */
import { WORK_CONTROL_JS } from "./work-control-ui.ts";
import { ROW_ORDER_JS } from "./row-order.ts";
import { BOARD_ORDER_JS } from "./board-order.ts";
import { UI_STYLE_JS } from "./ui-style.ts";
import { INLINE_ASK_JS } from "./inline-ask.ts";
import { AGENT_PAUSE_JS } from "./agent-pause-ui.ts";
import { EXCEPTIONS_JS } from "./exceptions-ui.ts";
import { SUPERVISION_JS } from "./supervision-ui.ts";
import { SUPERVISION_WIZARD_JS } from "./supervision-wizard.ts";
import { BOX_UPDATE_JS } from "./box-update-ui.ts";
import { DIAGNOSTICS_JS } from "./diagnostics-ui.ts";
import { CLAIM_ACCOUNT_JS } from "./claim-account-ui.ts";
import { PUSH_BUDGET_JS } from "./push-budget-ui.ts";
import { SPEND_LIMIT_JS } from "./spend-limit-ui.ts";
import { PROVIDER_REST_JS } from "./provider-rest-ui.ts";
import { TEAM_MEMORY_REVIEW_JS } from "./team-memory-review-ui.ts";
import { OUTBOX_JS } from "./outbox-ui.ts";
import { ORG_KNOWLEDGE_JS } from "./org-knowledge-ui.ts";
import { ORG_CORRECTION_JS } from "./org-correction-ui.ts";
import { PROVIDER_FALLBACK_JS } from "./provider-fallback-ui.ts";
import { PERSON_JS } from "./person-ui.ts";
import { ROUTINE_RUNS_JS } from "./routine-runs-ui.ts";
import { DELIVERABLES_JS } from "./deliverables-ui.ts";
import { TOOL_PERMS_JS } from "./tool-permissions-ui.ts";
import { CONFIG_HISTORY_JS } from "./config-history-ui.ts";
import { CREDENTIALS_JS } from "./credentials-ui.ts";
import { DIVISION_JS } from "./division-ui.ts";
import { TASK_GATE_JS } from "./task-gate-ui.ts";
import { INSTALLATION_JS } from "./installation-ui.ts";
import { MACHINE_JS } from "./machine-use-ui.ts";
import { ORGANISATIONS_JS } from "./organisations-ui.ts";
import { GUEST_JS } from "./guest-ui.ts";
import { INSTALLATIONS_JS } from "./installations-ui.ts";
import { NODES_JS } from "./nodes-ui.ts";
import { TASK_DEPS_JS } from "./task-deps-ui.ts";

export const SUPERVISION_SCRIPTS =
  WORK_CONTROL_JS +
  ROW_ORDER_JS +
  BOARD_ORDER_JS +
  UI_STYLE_JS +
  INLINE_ASK_JS +
  AGENT_PAUSE_JS +
  EXCEPTIONS_JS +
  SUPERVISION_JS +
  SUPERVISION_WIZARD_JS +
  BOX_UPDATE_JS +
  DIAGNOSTICS_JS +
  CLAIM_ACCOUNT_JS +
  PUSH_BUDGET_JS +
  SPEND_LIMIT_JS +
  PROVIDER_REST_JS +
  TEAM_MEMORY_REVIEW_JS +
  OUTBOX_JS +
  ORG_KNOWLEDGE_JS +
  ORG_CORRECTION_JS +
  PROVIDER_FALLBACK_JS +
  PERSON_JS +
  ROUTINE_RUNS_JS +
  DELIVERABLES_JS +
  TOOL_PERMS_JS +
  CONFIG_HISTORY_JS +
  CREDENTIALS_JS +
  DIVISION_JS +
  TASK_GATE_JS +
  INSTALLATION_JS +
  MACHINE_JS +
  ORGANISATIONS_JS +
  GUEST_JS +
  INSTALLATIONS_JS +
  NODES_JS +
  TASK_DEPS_JS;
