section: Fixed
inv: INV-2594, INV-2595, INV-2606, INV-2607, INV-2609, INV-2610, INV-2611, INV-2618, INV-2625

Generated workspace-file links now open the originating conversation's Files preview while preserving external-link behavior. Files previews distinguish missing, inaccessible, unavailable, and oversized files, show complete recovery guidance, and hide actions when content could not be read. Oversized files explain archive/compress or split recovery rather than offering a pointless retry. Starting a Box after LumenBox is already open now prepares the template-export skill for the next conversation, and template settings refresh when a template is staged. The unnecessary tier-based approval prompt is removed for read-only FindMcpTool lookups; explicit configured policy can still require approval.

Configured connector processes are stopped when the web server shuts down.

When an imported template has the same name as an existing agent, you can choose another name in the preview and retry without changing the template file.

Template imports and updates stop before writing when a recipe directory is already in use, leaving the existing agent and files unchanged. Older directories without recorded ownership are not adopted or moved; they block only an operation that would write to them. A same-version retry that makes no writes remains a no-op. Start Box before importing; an offline import is refused before creating an agent or queuing work. To keep existing data unchanged, import an available template under a different name to create a copy; it does not update the original agent. Names are normalized before uniqueness checks, so a suffix truncated at the 72-character limit cannot create a duplicate name.

Template imports recheck driver or admin permission and target Box access at commit time; stamps from an existing agent also recheck read access to its source Box.

The conversation page now tries to send when the browser reports offline and keeps the draft if the request fails.
