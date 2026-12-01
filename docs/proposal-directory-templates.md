<!-- doc: proposal-directory-templates
     title: Directory-based template format (lumenbox-template/2)
     family: decision
     status: current
     updated: 2026-11-29
-->
# Directory-based template format (lumenbox-template/2)

## Problem

The current `lumenbox-template/1` format packs an entire agent — profile, memories,
skills with all their files, routines, connectors — into a single JSON file. SKILL.md
content is embedded as escaped strings. This works for transport but has real costs:

1. **Skills with references can't travel.** A skill like `security-ops` with
   `references/playbooks.md` and `references/tools.md` has nowhere to put them.
   (The JSON `files` field supports this, but editing escaped multiline strings is painful.)
2. **Not git-friendly.** A single 20KB JSON file with escaped newlines can't be
   meaningfully diffed, reviewed, or collaboratively edited.
3. **Not human-editable.** Authors write SKILL.md in Markdown, then must remember
   to re-escape it back into JSON. Any edit risks breaking JSON syntax.
4. **Can't include scripts or non-text assets** in a natural way.

## Solution

Support a **directory-based layout** as a first-class template format, alongside
the existing JSON format. The directory is the authoring and distribution form;
the JSON is the wire format for API transport.

### Directory layout

```
<template-slug>/
├── template.json              # profile + memory + meta + connectors (NO embedded files)
├── skills/
│   ├── <skill-slug>/
│   │   ├── SKILL.md
│   │   └── references/        # optional
│   │       ├── playbooks.md
│   │       └── tools.md
│   └── <skill-slug>/
│       └── SKILL.md
├── routines/
│   ├── <routine-slug>/
│   │   └── SKILL.md
│   └── <routine-slug>/
│       └── SKILL.md
└── standing/                   # optional: SOUL.md, HEARTBEAT.md
    ├── SOUL.md
    └── HEARTBEAT.md
```

### `template.json` (slim — no embedded file content)

```json
{
  "format": "lumenbox-template/2",
  "profile": {
    "name": "SecOps DingTalk",
    "title": "SecOps DingTalk",
    "description": "...",
    "descriptionZh": "..."
  },
  "memory": [
    { "kind": "fact", "text": "..." }
  ],
  "connectors": [],
  "skills": ["incident-triage", "weekly-report"],
  "routines": [
    { "slug": "daily-check", "fillIns": [{ "id": "timezone", "label": "Timezone" }] },
    "weekly-review"
  ],
  "meta": { ... }
}
```

The content of a skill or a routine is its folder, and only its folder. `template.json`
holds the two things a folder has no place for:

- **Order.** `skills` and `routines` list the folder names in order. A folder the list does
  not name follows the listed ones, by name, so a skill folder added by hand still counts.
- **Fill-ins.** A routine that asks the person for something is listed as
  `{ "slug", "fillIns": [{ "id", "label" }] }`. A fill-in is the template's business, not
  the skill file's, so it is not in the `SKILL.md` frontmatter.

An entry names a folder and never holds one. An entry with anything else in it, an entry
named twice, or an entry with no folder is refused: what it carried would be dropped.

A name and a description are said once, in each `SKILL.md` frontmatter. A v1 file can hold a
description that differs from the frontmatter; the folder form keeps the frontmatter's. That
is the one thing a change of form changes, and it changes nothing the agent runs.

Everything else is the same in all three forms. A template saved as a file, a folder or a
zip installs the same agent: the same skills and routines in the same order, the same
fill-ins, the same files.

A folder written before `template.json` held the order and the fill-ins still reads: its
skills and routines come by name, and a routine's fill-ins come from the "Ask the importing
user for:" block in its text.

### Conversion

```
Directory ←→ JSON (lumenbox-template/1)
```

- **`toDirectory(template: BotTemplate, dir: string)`**: Writes a v1 JSON template
  to a directory, splitting embedded files out into real files.
- **`fromDirectory(dir: string): BotTemplate`**: Reads a directory and assembles
  a v1 `BotTemplate` object (which the existing import pipeline already handles).
- **`toZip(template: BotTemplate): Buffer`**: Packs a directory into a zip for
  sharing.
- **`fromZip(buffer: Buffer, dir: string)`**: Extracts a zip into a directory.

### CLI changes

```bash
# Export as directory (new)
agentbox template download <agent> --dir ./my-template/

# Export as zip (new)
agentbox template download <agent> -o my-template.zip

# Import from directory (new)
agentbox template import ./my-template/

# Import from zip (new)
agentbox template import my-template.zip

# Existing: import from JSON (unchanged)
agentbox template import my-template.lumenbox-template.json
```

Detection: `.json` → v1 JSON; directory → v2 directory; `.zip` → extract and
read as directory.

### Catalog changes

`shelfTemplates()` currently scans for `*.lumenbox-template.json`. Add a second
pass that scans for directories containing `template.json`:

```
catalog-data/templates/
├── cooper.lumenbox-template.json         # v1: single file (unchanged)
├── secops.lumenbox-template.json         # v1: single file (unchanged)
└── secops-dingtalk/                      # v2: directory (new)
    ├── template.json
    ├── skills/
    │   ├── secops-onboarding/SKILL.md
    │   ├── alert-triage/SKILL.md
    │   └── ...
    └── routines/
        ├── daily-posture-to-dingtalk/SKILL.md
        └── ...
```

### Share link support (future)

For personal/local mode where `publicUrl` is `127.0.0.1`:
- **Short term:** `agentbox template download` → zip file → share via any channel
- **Medium term:** A relay service that holds the zip temporarily and returns a
  short link (like `lmbox.link/abc123`), no publicUrl needed
- **Long term:** Peer-to-peer template exchange via DingTalk/Feishu/Slack file sharing

## Non-goals

- Changing the wire format (`lumenbox-template/1` JSON stays the API transport format)
- Breaking existing JSON templates (100% backward compatible)
- Automatic conversion of all built-in templates (opt-in per template)

## Implementation plan

1. **Core**: `template-directory.ts` — `toDirectory()` and `fromDirectory()`
2. **Catalog**: Update `shelfTemplates()` to scan directories
3. **CLI**: Update `template import/download` to detect and handle directories/zips
4. **Convert**: Move `secops-dingtalk` to directory format as first user
