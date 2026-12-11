section: Fixed
inv: INV-2959

- Custom model wire protocol (`anthropic` or `openai`) is now persisted in `config.json` (`wire`) and configurable in Settings, surviving restarts without relying on the `AGENTBOX_WIRE` process environment variable.
- Tool calls are now validated against their declared `input_schema.required` fields before execution; consecutive missing-required-field calls fail the turn explicitly as `wire_protocol_error` instead of returning ordinary tool errors.
