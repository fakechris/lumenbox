/**
 * Tests for pre-dispatch actionability checks (INV-2729).
 *
 * Exercises both the pure verdict rules and the in-page probe script against mock DOM
 * fixtures: occluded by a cookie banner/modal (then succeeding once dismissed), hidden,
 * zero-size, disabled, read-only, outside-viewport, and scrolled-into-view targets.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import {
  ACTIONABILITY_PROBE_SCRIPT,
  ActionabilityError,
  judgeActionability,
  type ActionabilityProbe,
} from "./browser-actionability.ts";

interface MockRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface MockElement {
  nodeType: number;
  tagName: string;
  id?: string;
  isConnected: boolean;
  hidden?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  textContent?: string;
  innerText?: string;
  parentElement: MockElement | null;
  attrs: Record<string, string>;
  style: { display?: string; visibility?: string };
  rect: MockRect;
  ownerDocument?: MockDocument;
  children: MockElement[];
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  getBoundingClientRect(): MockRect;
  contains(other: unknown): boolean;
  closest(selector: string): MockElement | null;
}

interface MockDocument {
  defaultView: {
    innerWidth: number;
    innerHeight: number;
    getComputedStyle(el: MockElement): { display: string; visibility: string };
  };
  elementFromPoint(x: number, y: number): MockElement | null;
}

function makeEl(opts: {
  tag?: string;
  id?: string;
  connected?: boolean;
  hidden?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  text?: string;
  attrs?: Record<string, string>;
  style?: { display?: string; visibility?: string };
  rect?: Partial<MockRect>;
  parent?: MockElement | null;
  doc?: MockDocument;
}): MockElement {
  const left = opts.rect?.left ?? 100;
  const top = opts.rect?.top ?? 100;
  const width = opts.rect?.width ?? 120;
  const height = opts.rect?.height ?? 36;
  const rect: MockRect = {
    left,
    top,
    width,
    height,
    right: opts.rect?.right ?? left + width,
    bottom: opts.rect?.bottom ?? top + height,
  };
  const el: MockElement = {
    nodeType: 1,
    tagName: (opts.tag ?? "BUTTON").toUpperCase(),
    id: opts.id,
    isConnected: opts.connected ?? true,
    hidden: opts.hidden,
    disabled: opts.disabled,
    readOnly: opts.readOnly,
    textContent: opts.text ?? "",
    innerText: opts.text ?? "",
    parentElement: opts.parent ?? null,
    attrs: opts.attrs ?? {},
    style: opts.style ?? {},
    rect,
    ownerDocument: opts.doc,
    children: [],
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name]! : null;
    },
    hasAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name);
    },
    getBoundingClientRect() {
      return this.rect;
    },
    contains(other: unknown) {
      if (other === this) return true;
      for (const child of this.children) {
        if (child.contains(other)) return true;
      }
      return false;
    },
    closest(selector: string) {
      if (selector === "fieldset:disabled") {
        let cur: MockElement | null = this;
        while (cur) {
          if (cur.tagName === "FIELDSET" && cur.disabled) return cur;
          cur = cur.parentElement;
        }
      }
      return null;
    },
  };
  if (opts.parent) opts.parent.children.push(el);
  return el;
}

function runProbe(
  el: MockElement,
  checkOcclusion = true,
  refs?: Map<string, MockElement>
): ActionabilityProbe {
  const sandbox: Record<string, unknown> = {
    __target: el,
    __check: checkOcclusion,
    document: el.ownerDocument,
  };
  sandbox.globalThis = sandbox;
  if (refs !== undefined) sandbox.__lumenRefs = refs;
  const raw = runInNewContext(
    `(${ACTIONABILITY_PROBE_SCRIPT}).call(__target, __check)`,
    sandbox
  ) as string;
  return JSON.parse(raw) as ActionabilityProbe;
}

function makeDoc(hitResolver: (x: number, y: number) => MockElement | null): MockDocument {
  return {
    defaultView: {
      innerWidth: 1280,
      innerHeight: 800,
      getComputedStyle(el: MockElement) {
        return {
          display: el.style.display ?? "block",
          visibility: el.style.visibility ?? "visible",
        };
      },
    },
    elementFromPoint: hitResolver,
  };
}

test("occluded button covered by cookie banner returns occluded with blocker info, then succeeds after dismissal", () => {
  let bannerOpen = true;
  const doc = makeDoc(() => (bannerOpen ? banner : submitBtn));
  const submitBtn = makeEl({ tag: "button", id: "submit", text: "Submit order", doc });
  const acceptBtn = makeEl({ tag: "button", id: "accept-cookies", text: "Accept all", doc });
  const banner = makeEl({
    tag: "div",
    id: "cookie-banner",
    attrs: { role: "dialog" },
    text: "We use cookies. Accept all",
    doc,
  });
  banner.children.push(acceptBtn);

  const refs = new Map<string, MockElement>([
    ["e1", submitBtn],
    ["e9", acceptBtn],
  ]);

  const blockedProbe = runProbe(submitBtn, true, refs);
  const blocked = judgeActionability("click", blockedProbe);
  assert.equal(blocked.actionable, false);
  if (!blocked.actionable) {
    assert.equal(blocked.reason, "occluded");
    assert.equal(blocked.blocker?.id, "cookie-banner");
    assert.equal(blocked.blocker?.role, "dialog");
    assert.equal(blocked.blocker?.ref, "e9");
    assert.match(blocked.detail, /div#cookie-banner/);
    assert.match(blocked.detail, /role=dialog/);
    assert.match(blocked.detail, /\[ref=e9\]/);
  }

  // After dismissing the cookie banner, the exact same target is actionable.
  bannerOpen = false;
  const clearProbe = runProbe(submitBtn, true, refs);
  assert.deepEqual(judgeActionability("click", clearProbe), { actionable: true });
});

test("hidden, display:none, visibility:hidden, and zero-size targets are refused as hidden", () => {
  const doc = makeDoc(() => null);
  const hiddenDisplay = makeEl({ style: { display: "none" }, doc });
  const hiddenVis = makeEl({ style: { visibility: "hidden" }, doc });
  const hiddenAncestor = makeEl({ style: { display: "none" }, doc });
  const childOfHidden = makeEl({ parent: hiddenAncestor, doc });
  const zeroSized = makeEl({ rect: { width: 0, height: 0 }, doc });

  for (const el of [hiddenDisplay, hiddenVis, childOfHidden, zeroSized]) {
    const verdict = judgeActionability("click", runProbe(el, false));
    assert.equal(verdict.actionable, false);
    if (!verdict.actionable) assert.equal(verdict.reason, "hidden");
  }
});

test("disabled and aria-disabled targets are refused for click/type, and readonly is refused for type only", () => {
  const doc = makeDoc(() => null);
  const disabledBtn = makeEl({ disabled: true, doc });
  const ariaDisabled = makeEl({ attrs: { "aria-disabled": "true" }, doc });
  const disabledFieldset = makeEl({ tag: "fieldset", disabled: true, doc });
  const inFieldset = makeEl({ tag: "input", parent: disabledFieldset, doc });
  const readonlyInput = makeEl({ tag: "input", readOnly: true, doc });

  for (const el of [disabledBtn, ariaDisabled, inFieldset]) {
    const v = judgeActionability("click", runProbe(el, false));
    assert.equal(v.actionable, false);
    if (!v.actionable) assert.equal(v.reason, "disabled");
  }

  const roType = judgeActionability("type", runProbe(readonlyInput, false));
  assert.equal(roType.actionable, false);
  if (!roType.actionable) assert.equal(roType.reason, "readonly");
  // Hovering or clicking a readonly input (e.g. to copy text) is still allowed.
  assert.deepEqual(judgeActionability("click", runProbe(readonlyInput, false)), { actionable: true });
});

test("below-viewport target fails as outside_viewport until scrolled into view", () => {
  const doc = makeDoc(() => null);
  const belowFold = makeEl({ rect: { top: 1400, bottom: 1440, left: 100, right: 220 }, doc });
  const beforeScroll = judgeActionability("click", runProbe(belowFold, false));
  assert.equal(beforeScroll.actionable, false);
  if (!beforeScroll.actionable) assert.equal(beforeScroll.reason, "outside_viewport");

  // Simulate scrollIntoViewIfNeeded bringing the button into the 1280x800 viewport.
  belowFold.rect = { left: 100, top: 680, right: 220, bottom: 720, width: 120, height: 40 };
  const afterScroll = judgeActionability("click", runProbe(belowFold, false));
  assert.deepEqual(afterScroll, { actionable: true });
});

test("disabled detection covers nested spans, ARIA inheritance/override, native precedence, fieldset legend, and shadow hosts", () => {
  const doc = makeDoc(() => null);

  // 1. Nested <span> inside a disabled <button>
  const disabledParentBtn = makeEl({ tag: "button", disabled: true, doc });
  const nestedSpan = makeEl({ tag: "span", parent: disabledParentBtn, doc });
  assert.equal(judgeActionability("click", runProbe(nestedSpan, false)).actionable, false);

  // 2. Ancestor aria-disabled="true" inherited by child, overridden by child aria-disabled="false"
  const ariaGroup = makeEl({ tag: "div", attrs: { "aria-disabled": " TRUE " }, doc });
  const ariaChild = makeEl({ tag: "button", parent: ariaGroup, doc });
  const ariaOverride = makeEl({ tag: "button", parent: ariaGroup, attrs: { "aria-disabled": "false" }, doc });
  assert.equal(judgeActionability("click", runProbe(ariaChild, false)).actionable, false);
  assert.deepEqual(judgeActionability("click", runProbe(ariaOverride, false)), { actionable: true });

  // 3. Native disabled wins over aria-disabled="false"
  const nativeWins = makeEl({ tag: "button", disabled: true, attrs: { "aria-disabled": "false" }, doc });
  assert.equal(judgeActionability("click", runProbe(nativeWins, false)).actionable, false);

  // 4. Control inside <fieldset disabled><legend> is NOT disabled (HTML spec)
  const fs = makeEl({ tag: "fieldset", disabled: true, doc });
  const legend = makeEl({ tag: "legend", parent: fs, doc });
  const legendBtn = makeEl({ tag: "button", parent: legend, doc });
  legendBtn.closest = (sel: string) => (sel === "fieldset:disabled" ? fs : sel === "legend" ? legend : null);
  assert.deepEqual(judgeActionability("click", runProbe(legendBtn, false)), { actionable: true });

  // 5. Shadow host with aria-disabled="true" propagates to shadow child
  const shadowHost = makeEl({ tag: "div", attrs: { "aria-disabled": "true" }, doc });
  const shadowBtn = makeEl({ tag: "button", doc }) as unknown as Record<string, unknown>;
  shadowBtn.getRootNode = () => ({ nodeType: 11, host: shadowHost });
  assert.equal(judgeActionability("click", runProbe(shadowBtn as unknown as MockElement, false)).actionable, false);
});

test("ActionabilityError preserves reason and blocker metadata", () => {
  const err = new ActionabilityError("occluded", "covered", { tag: "div", id: "modal", role: "dialog" });
  assert.equal(err.reason, "occluded");
  assert.equal(err.blocker?.id, "modal");
});
