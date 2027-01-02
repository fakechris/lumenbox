/** The part of JSON Schema 2020-12 (and so OpenAPI 3.1) the client API uses, and nothing more. */
export interface Schema {
  type?: "object" | "array" | "string" | "integer" | "boolean";
  $ref?: string;
  description?: string;
  format?: "date-time" | "int64";
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  /** Known values of an open enumeration: a reader treats any other value as "other". */
  "x-extensible-enum"?: string[];
  /** On a request body only: a field it does not declare is refused (`api-param-unknown`). Answers stay open. */
  additionalProperties?: false;
}

export const text = (description: string, extra: Partial<Schema> = {}): Schema => ({ type: "string", description, ...extra });
/** A time: RFC 3339 in UTC to the second, with no fraction — what every generator's default date decoder reads. */
export const time = (description: string): Schema => ({ type: "string", format: "date-time", description });
export const flag = (description: string): Schema => ({ type: "boolean", description });
export const known = (description: string, values: readonly string[]): Schema => ({ type: "string", description, "x-extensible-enum": [...values] });
export const list = (items: Schema, description: string): Schema => ({ type: "array", items, description });
/** A resource declared in `SCHEMAS`; the OpenAPI builder refuses a name that is not there. */
export const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
/** An object schema whose required field names are explicit. */
export const object = (description: string, fields: Record<string, Schema>, required: readonly string[]): Schema => ({
  type: "object", description, properties: fields, required: [...required],
});
/** A request body: an object that takes no field it does not declare. Never an answer, which stays open for new fields. */
export const request = (description: string, fields: Record<string, Schema>, required: readonly string[]): Schema => ({ ...object(description, fields, required), additionalProperties: false });

/** What a credential may be used for. A token never raises anything: a call needs the person's role, the scope and the person's reach. */
export const SCOPES = {
  "agents:read": "Read the agents the person may reach.",
  "work:read": "Read work, its history and the board.",
  "work:decide": "Answer what waits on the person: count work as done, put it off, stop it, approve or deny.",
  "chat:read": "Read conversations the person may read.",
  "chat:write": "Send messages and card actions in conversations the person may drive.",
  "files:read": "Read deliverables.",
  "devices:manage": "List and remove the person's own devices.",
  "desktop:view": "Watch an agent's desktop.",
  "desktop:clipboard": "Read, write, and paste an agent's desktop clipboard.",
  "desktop:control": "Drive an agent's desktop.",
} as const;
export type Scope = keyof typeof SCOPES;
export const SCOPE_NAMES = Object.keys(SCOPES) as Scope[];
/** A service token reads; anything that acts is for a person's own credential. */
export const SERVICE_SCOPES: readonly Scope[] = ["agents:read", "work:read", "chat:read", "files:read"];

export const CREDENTIAL_KINDS = ["personal", "service", "device"] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];
/** The kinds a token store mints; a device credential arrives with sign-in from a phone (INV-2214). */
export type ClientTokenKind = Exclude<CredentialKind, "device">;
/** What a device credential carries: everything a person's own client does, except driving a desktop, which v1 leaves to the page (docs/110 §4). */
export const DEVICE_SCOPES: readonly Scope[] = SCOPE_NAMES.filter(scope => scope !== "desktop:control");

/** The systems a device can be. */
export const DEVICE_PLATFORMS = ["ios", "android", "macos", "windows", "linux"] as const;

/** An operation's parameter: in its path or its query. */
export interface Param {
  name: string;
  description: string;
  schema: Schema;
  required?: boolean;
}

export const limit = (description: string, fallback: number): Param => ({ name: "limit", description: `${description} 1 to 100; ${fallback} when absent.`, schema: { type: "integer", minimum: 1, maximum: 100 } });
export const cursor: Param = { name: "cursor", description: "`nextCursor` from the page before.", schema: { type: "string", maxLength: 512 } };
export const idParam = (what: string): Param => ({ name: "id", description: `The ${what}'s id.`, schema: { type: "string", maxLength: 200 } });
