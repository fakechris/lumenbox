section: Fixed
inv: INV-2594, INV-2595, INV-2606, INV-2607, INV-2609, INV-2610, INV-2611

Generated workspace-file links now open the originating conversation's Files preview while preserving external-link behavior. Files previews distinguish missing, inaccessible, unavailable, and oversized files, show complete recovery guidance, and hide actions when content could not be read. Oversized files explain archive/compress or split recovery rather than offering a pointless retry. Starting a Box after LumenBox is already open now prepares the template-export skill for the next conversation, and template settings refresh when a template is staged. The unnecessary tier-based approval prompt is removed for read-only FindMcpTool lookups; explicit configured policy can still require approval.

When an imported template has the same name as an existing agent, you can choose another name in the preview and retry without changing the template file.

Template imports and updates now stop with rename guidance when another agent in the same box uses the same recipe path, preserving the existing recipe. Template imports now check the registry-normalized name before creating an agent, so a suffix truncated at the 72-character limit cannot create a duplicate name.
