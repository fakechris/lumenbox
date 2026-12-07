section: Model providers

The OTLP tracer now supports the full GenAI semantic conventions needed by
Grafana Agent Observability and compatible backends (Arize Phoenix, Langfuse).

New env-controlled features (all default off):

- `AGENTBOX_TRACE_TOOLS=1` — emits a child span for each tool execution,
  carrying `gen_ai.operation.name=execute_tool` and `gen_ai.tool.name`.
- `AGENTBOX_TRACE_MESSAGES=1` — attaches user and assistant message content
  as span events (`gen_ai.user.message`, `gen_ai.assistant.message`).
- `AGENTBOX_TRACE_VERSION=x.y` — writes `gen_ai.agent.version` on every span
  for A/B comparison across prompt or model changes.

Always-on additions: `gen_ai.response.model` now appears on every span end,
span events and parent-span linking are supported at the wire level, and the
tracer exposes a `features` property so the turn engine can check what is on.
