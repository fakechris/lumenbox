/**
 * Pre-dispatch actionability check for `browser_act` (INV-2729).
 *
 * Checks whether a target element is connected, visible, enabled/editable, inside the
 * viewport, and unobstructed before a click, type, or hover is dispatched. Refuses
 * deterministically with a structured reason (and blocker identity when occluded) instead
 * of silently clicking an overlay or typing into a disabled/hidden field.
 */

export type ActionableKind = "click" | "type" | "hover" | "select";

export type ActionabilityReason =
  | "disconnected"
  | "hidden"
  | "disabled"
  | "readonly"
  | "outside_viewport"
  | "occluded";

export interface OcclusionBlocker {
  tag: string;
  id?: string;
  role?: string;
  text?: string;
  ref?: string;
}

export interface ActionabilityProbe {
  connected: boolean;
  visible: boolean;
  zeroSize?: boolean;
  disabled: boolean;
  readonly: boolean;
  inViewport: boolean;
  blocker?: OcclusionBlocker;
}

export type ActionabilityVerdict =
  | { actionable: true }
  | {
      actionable: false;
      reason: ActionabilityReason;
      detail: string;
      blocker?: OcclusionBlocker;
    };

export interface ActionabilitySession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export class ActionabilityError extends Error {
  readonly reason: ActionabilityReason;
  readonly blocker?: OcclusionBlocker;

  constructor(reason: ActionabilityReason, message: string, blocker?: OcclusionBlocker) {
    super(message);
    this.name = "ActionabilityError";
    this.reason = reason;
    this.blocker = blocker;
  }
}

export function formatBlocker(blocker: OcclusionBlocker): string {
  const parts: string[] = [];
  const head = blocker.tag + (blocker.id ? `#${blocker.id}` : "");
  if (head) parts.push(head);
  if (blocker.role && blocker.role !== blocker.tag) parts.push(`role=${blocker.role}`);
  if (blocker.ref) parts.push(`[ref=${blocker.ref}]`);
  if (blocker.text) parts.push(`"${blocker.text}"`);
  return parts.join(" ").trim() || "another element";
}

export function judgeActionability(
  action: ActionableKind,
  probe: ActionabilityProbe
): ActionabilityVerdict {
  if (!probe.connected) {
    return {
      actionable: false,
      reason: "disconnected",
      detail: "Target element is no longer attached to the DOM. Take a fresh browser_snapshot.",
    };
  }
  if (!probe.visible) {
    return {
      actionable: false,
      reason: "hidden",
      detail: probe.zeroSize
        ? "Target element has zero size (0x0) and is not visible."
        : "Target element is hidden (display:none, visibility:hidden, hidden, or inert).",
    };
  }
  if (probe.disabled && (action === "click" || action === "type" || action === "select")) {
    return {
      actionable: false,
      reason: "disabled",
      detail:
        'Target element is disabled (disabled or aria-disabled="true") and cannot be interacted with.',
    };
  }
  if (probe.readonly && action === "type") {
    return {
      actionable: false,
      reason: "readonly",
      detail: "Target field is read-only and cannot be typed into.",
    };
  }
  if (!probe.inViewport) {
    return {
      actionable: false,
      reason: "outside_viewport",
      detail: "Target element remains outside the visible viewport after scrolling.",
    };
  }
  if (probe.blocker !== undefined) {
    const summary = formatBlocker(probe.blocker);
    return {
      actionable: false,
      reason: "occluded",
      blocker: probe.blocker,
      detail:
        `Target element is occluded by ${summary}. ` +
        "Dismiss or interact with the covering element first (cookie banner, modal, sticky bar), then retry.",
    };
  }
  return { actionable: true };
}

/**
 * Runs on the target element via `Runtime.callFunctionOn(objectId, ..., [checkOcclusion])`.
 * Returns a JSON-encoded `ActionabilityProbe`.
 */
export const ACTIONABILITY_PROBE_SCRIPT = [
  "function(checkOcclusion) {",
  "  const el = this;",
  "  if (!el || !el.isConnected) {",
  "    return JSON.stringify({ connected: false, visible: false, disabled: false, readonly: false, inViewport: false });",
  "  }",
  "  const win = (el.ownerDocument && el.ownerDocument.defaultView) || globalThis;",
  "  const doc = el.ownerDocument || document;",
  "  let hidden = false;",
  "  for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {",
  "    if (cur.hidden === true || (cur.hasAttribute && cur.hasAttribute('inert'))) { hidden = true; break; }",
  "    const st = win && win.getComputedStyle ? win.getComputedStyle(cur) : null;",
  "    if (st && (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse')) { hidden = true; break; }",
  "  }",
  "  const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };",
  "  const zeroSize = !(rect.width > 0 && rect.height > 0);",
  "  const visible = !hidden && !zeroSize;",
  "  const nextParent = (n) => n.assignedSlot || n.parentElement || (n.getRootNode && n.getRootNode().nodeType === 11 ? n.getRootNode().host : null);",
  "  let nativeDisabled = Boolean(el.disabled);",
  "  if (!nativeDisabled && el.closest) {",
  "    const fs = el.closest('fieldset:disabled');",
  "    if (fs) { const leg = el.closest('legend'); if (!leg || leg.parentElement !== fs) nativeDisabled = true; }",
  "  }",
  "  let ariaDisabled;",
  "  for (let cur = el; cur && cur.nodeType === 1; cur = nextParent(cur)) {",
  "    if (cur.disabled === true && cur.tagName !== 'FIELDSET') { nativeDisabled = true; break; }",
  "    if (ariaDisabled === undefined && cur.getAttribute) {",
  "      const rawAria = String(cur.getAttribute('aria-disabled') || '').trim().toLowerCase();",
  "      if (rawAria === 'true') ariaDisabled = true;",
  "      else if (rawAria === 'false') ariaDisabled = false;",
  "    }",
  "  }",
  "  const disabled = nativeDisabled || ariaDisabled === true;",
  "  const readonly = Boolean(el.readOnly) ||",
  "    (el.getAttribute && el.getAttribute('aria-readonly') === 'true');",
  "  const vw = win && typeof win.innerWidth === 'number' ? win.innerWidth : 0;",
  "  const vh = win && typeof win.innerHeight === 'number' ? win.innerHeight : 0;",
  "  const inViewport = (vw <= 0 || vh <= 0) ? true :",
  "    (rect.bottom > 0 && rect.right > 0 && rect.top < vh && rect.left < vw);",
  "  let blocker;",
  "  if (checkOcclusion && visible && inViewport && doc && typeof doc.elementFromPoint === 'function') {",
  "    const cx = Math.max(0, Math.min(vw > 0 ? vw - 1 : rect.right, rect.left + rect.width / 2));",
  "    const cy = Math.max(0, Math.min(vh > 0 ? vh - 1 : rect.bottom, rect.top + rect.height / 2));",
  "    const hit = doc.elementFromPoint(cx, cy);",
  "    if (hit && hit !== el && !(el.contains && el.contains(hit)) && !(hit.contains && hit.contains(el))) {",
  "      let hitRef;",
  "      const refs = globalThis.__lumenRefs;",
  "      if (refs && typeof refs.entries === 'function') {",
  "        for (const [k, node] of refs.entries()) {",
  "          if (node === hit || (hit.contains && hit.contains(node)) || (node && node.contains && node.contains(hit))) { hitRef = k; break; }",
  "        }",
  "      }",
  "      const tag = String(hit.tagName || '').toLowerCase();",
  "      const role = (hit.getAttribute && hit.getAttribute('role')) || undefined;",
  "      const text = String(hit.innerText || hit.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80) || undefined;",
  "      blocker = { tag, ...(hit.id ? { id: String(hit.id) } : {}), ...(role ? { role: String(role) } : {}), ...(text ? { text } : {}), ...(hitRef ? { ref: String(hitRef) } : {}) };",
  "    }",
  "  }",
  "  return JSON.stringify({ connected: true, visible, zeroSize, disabled, readonly, inViewport, ...(blocker ? { blocker } : {}) });",
  "}",
].join("\n");

export async function assertElementActionable(
  session: ActionabilitySession,
  objectId: string,
  ref: string,
  action: ActionableKind
): Promise<void> {
  const res = (await session.send("Runtime.callFunctionOn", {
    objectId,
    arguments: [{ value: !ref.includes("@") }],
    returnByValue: true,
    functionDeclaration: ACTIONABILITY_PROBE_SCRIPT,
  })) as { result?: { value?: string } };
  if (!res.result?.value) return;
  const verdict = judgeActionability(action, JSON.parse(res.result.value) as ActionabilityProbe);
  if (!verdict.actionable) throw new ActionabilityError(verdict.reason, verdict.detail, verdict.blocker);
}

export function actionabilityRefusal(
  current: { url: string; title: string; snapshot: string; snapshot_id?: string },
  error: ActionabilityError
) {
  return {
    ...current,
    outcome: "refused" as const,
    progress: { executed_count: 0, failed_at: 0, dispatch: "not_started" as const },
    verification: { status: "unsatisfied" as const, source: "dom" as const, detail: error.message },
    note: `ACTIONABILITY (${error.reason}): ${error.message}`,
  };
}
