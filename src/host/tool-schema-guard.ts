/**
 * Pre-execution required-field validation and wire-protocol circuit breaker for tool calls (INV-2959).
 *
 * When a custom model endpoint speaks a different streaming wire protocol than configured (e.g.
 * OpenAI-format SSE read as Anthropic Messages or vice versa), streaming `input_json_delta` chunks
 * can silently drop, leaving every parameterized tool call with `{}`. Feeding that back as an
 * ordinary tool execution error lets the model politely apologize and end the turn as `done`,
 * hiding a host-wide protocol failure.
 *
 * This guard checks each call against its declared `input_schema.required` BEFORE `dispatchTool`
 * runs:
 * - Tools with no `required` fields (legitimate zero-arg tools) are never blocked.
 * - A missing required field skips execution and returns a host schema validation rejection naming
 *   the fields, so the model can correct the call.
 * - Only a call whose arguments arrived empty counts toward the breaker: that is what a dropped
 *   argument stream leaves behind (a malformed argument string is parsed to `{}` too). A call that
 *   carried arguments but left out or misnamed a field is the model's slip; it neither counts nor
 *   clears the streak (INV-2975).
 * - Consecutive empty calls (default threshold: 2) latch a `WireProtocolError` (`wire_protocol_error`)
 *   that fails the turn explicitly in both foreground chats and unattended routines. A valid call to a
 *   tool with required fields clears the streak; zero-arg tools leave it as it is.
 */

export interface ToolSchemaLike {
  readonly name: string;
  readonly input_schema?: unknown;
}

export class WireProtocolError extends Error {
  readonly code = "wire_protocol_error" as const;
  readonly category = "wire_protocol_error" as const;
  readonly toolName: string;
  readonly missingFields: readonly string[];
  readonly streak: number;

  constructor(toolName: string, missingFields: readonly string[], streak: number) {
    super(
      `[wire_protocol_error] ${streak} tool calls requiring input arrived with empty arguments ` +
        `(latest: ${toolName} missing ${missingFields.join(", ")}). ` +
        `These calls did not run. Check model output and argument handling before changing protocol settings.`
    );
    this.name = "WireProtocolError";
    this.toolName = toolName;
    this.missingFields = [...missingFields];
    this.streak = streak;
  }
}

function requiredFieldsOf(schema: unknown): readonly string[] {
  if (schema === null || typeof schema !== "object") return [];
  const raw = (schema as { required?: unknown }).required;
  if (!Array.isArray(raw)) return [];
  return raw.filter((field): field is string => typeof field === "string" && field !== "");
}

/**
 * Returns the `required` fields declared by `tool.input_schema` that are absent or `undefined` in `input`.
 * Returns `[]` for tools with no `required` fields (legitimate zero-arg tools).
 */
export function missingRequiredToolFields(
  tool: ToolSchemaLike | undefined,
  input: unknown
): string[] {
  const required = requiredFieldsOf(tool?.input_schema);
  if (required.length === 0) return [];
  if (input === null || typeof input !== "object" || Array.isArray(input)) return [...required];
  const record = input as Record<string, unknown>;
  return required.filter(field => !(field in record) || record[field] === undefined);
}

/** Whether a tool's arguments arrived with nothing in them: not an object, or an object with no fields. */
function arrivedEmpty(input: unknown): boolean {
  if (input === null || input === undefined || typeof input !== "object" || Array.isArray(input)) return true;
  return Object.values(input).every(value => value === undefined);
}

export interface ToolSchemaCheckResult {
  readonly ok: boolean;
  readonly text?: string;
  readonly tripped?: boolean;
  readonly missing?: readonly string[];
}

export class ToolSchemaGuard {
  private readonly threshold: number;
  private consecutiveMisses = 0;
  private trippedError: WireProtocolError | undefined;

  constructor(threshold = 2) {
    this.threshold = Math.max(1, threshold);
  }

  get tripped(): boolean {
    return this.trippedError !== undefined;
  }

  /**
   * Validates `input` against the offered (or deferred) tool's declared `input_schema.required`.
   * Must be called BEFORE executing `dispatchTool`.
   */
  check(
    toolName: string,
    input: unknown,
    offered: readonly ToolSchemaLike[],
    deferred?: readonly ToolSchemaLike[]
  ): ToolSchemaCheckResult {
    if (this.trippedError !== undefined) {
      return {
        ok: false,
        tripped: true,
        text: `Not executed: ${this.trippedError.message}`,
      };
    }

    const outer = offered.find(t => t.name === toolName) ?? deferred?.find(t => t.name === toolName);
    const outerRequired = requiredFieldsOf(outer?.input_schema);
    const outerMissing = missingRequiredToolFields(outer, input);
    if (outerMissing.length > 0) {
      return this.recordMiss(toolName, outerMissing, arrivedEmpty(input));
    }

    // For UseMcpTool, also validate the inner deferred tool's required fields against `arguments`.
    if (toolName === "UseMcpTool" && input !== null && typeof input === "object" && !Array.isArray(input)) {
      const call = input as { tool?: unknown; arguments?: unknown };
      const innerName = typeof call.tool === "string" ? call.tool : undefined;
      const inner = innerName !== undefined ? deferred?.find(t => t.name === innerName) : undefined;
      const innerRequired = requiredFieldsOf(inner?.input_schema);
      if (innerRequired.length > 0) {
        const innerMissing = missingRequiredToolFields(inner, call.arguments ?? {});
        if (innerMissing.length > 0) return this.recordMiss(innerName!, innerMissing, arrivedEmpty(call.arguments));
        this.consecutiveMisses = 0;
        return { ok: true };
      }
    }

    // Only a valid parameterized tool call resets the streak; zero-arg tools leave an active
    // streak intact so interleaved zero-arg calls cannot hide broken streaming argument parsing.
    if (outerRequired.length > 0) {
      this.consecutiveMisses = 0;
    }
    return { ok: true };
  }

  private recordMiss(toolName: string, missing: readonly string[], empty: boolean): ToolSchemaCheckResult {
    if (empty) this.consecutiveMisses += 1;
    if (empty && this.consecutiveMisses >= this.threshold) {
      this.trippedError = new WireProtocolError(toolName, missing, this.consecutiveMisses);
      return {
        ok: false,
        tripped: true,
        missing,
        text: this.trippedError.message,
      };
    }
    return {
      ok: false,
      tripped: false,
      missing,
      text:
        `[Schema validation rejected] Tool "${toolName}" was not executed because required input field(s) ` +
        `are missing: ${missing.join(", ")}. Supply every required field explicitly.`,
    };
  }

  /** Convenience wrapper returning a ToolOutcome-shaped error when validation rejects a call. */
  reject(
    toolName: string,
    input: unknown,
    offered: readonly ToolSchemaLike[],
    deferred?: readonly ToolSchemaLike[],
    truncated = false
  ): { text: string; isError: true } | undefined {
    // A provider length stop is not a broken wire. Never run a partial write or
    // invite another full-size retry that loses the content at the same boundary.
    if (truncated && (toolName === "write_file" || toolName === "edit_file")) {
      return { isError: true, text: "Output limit reached. This write did not run. Split the file into small pieces under 2000 tokens. Write the first piece, append each remaining piece separately, then read back and verify." };
    }
    const res = this.check(toolName, input, offered, deferred);
    return res.ok ? undefined : { text: res.text!, isError: true };
  }

  /** Throws the latched `WireProtocolError` once consecutive empty-argument calls trip the breaker. */
  throwIfTripped(): void {
    if (this.trippedError !== undefined) throw this.trippedError;
  }
}
