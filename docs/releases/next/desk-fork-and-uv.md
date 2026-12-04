section: Fixed

- Agents created from built-in templates (`desk`, `web`, `code`, `team`) now include `Fork` and `DeliverFile` by default so they can split work into parallel subtasks and hand back deliverables without manual tool overrides.
- The box image now preinstalls `uv` (`uv` / `uvx`), enforces `PIP_REQUIRE_VIRTUALENV=1`, configures `UV_DEFAULT_INDEX` and `UV_PYTHON_INSTALL_MIRROR` alongside `npm`/`pip`/`apt` mirrors when `BOX_REGION=cn`, and documents Python virtual-environment workflows in `~/reference/debugging-the-box.md`.
