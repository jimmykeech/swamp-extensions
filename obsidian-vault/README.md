# @jamesakeech/obsidian-vault

Read and update notes in an Obsidian vault on the machine where Swamp is
running. A vault is the folder Obsidian already uses. The behavior reads and
writes Markdown files in that folder. It does not start the Obsidian app, and it
does not call Obsidian Sync.

Obsidian records vault folders in a registry on this machine. `vaults` lists
that registry. Other methods open one vault: `vaultPath` when it is set,
otherwise `vaultName`, otherwise the vault marked open, otherwise the only
registered vault.

Note paths are relative to the vault. A path that contains `..`, an absolute
path, or a hidden folder such as `.obsidian` is refused. A symlink that points
outside the vault is refused. The `.md` suffix is optional.

## Install

From this repo the extension loads as a local source:

```sh
swamp extension source add obsidian-vault
swamp behavior create @jamesakeech/obsidian-vault obsidian-vault \
  --global-arg vaultPath=/absolute/path/to/vault
```

`vaultPath` and `vaultName` can be omitted on create and passed on each call.
`dailyFolder` and `dailyFormat` override the Daily notes plugin. `dailyFormat`
uses `YYYY`, `MM`, and `DD`.

```sh
swamp behavior create @jamesakeech/obsidian-vault obsidian-vault \
  --global-arg vaultName=Notes \
  --global-arg dailyFolder=Daily \
  --global-arg dailyFormat=YYYY-MM-DD
```

## Read

`vaults` records every vault in Obsidian's registry. `list` records Markdown
notes. `read` records one note, including frontmatter, tags, and wikilinks.
`search` records lines that contain the query, without case sensitivity.

```sh
swamp behavior run obsidian-vault vaults --json
swamp behavior run obsidian-vault list --input folder=Projects --json
swamp behavior run obsidian-vault read --input file=Projects/plan.md --json
swamp behavior run obsidian-vault search --input query=invoice --json
```

Each note is stored as `note-<path>`. A later read of the same path updates that
record. `list` and `search` store one result for that vault and folder.

## Write

`write` creates a note. The same text a second time leaves the file unchanged. A
different text needs `overwrite`. `append` adds text, creating the note when it
is missing, and leaves the file unchanged when that text is already at the end.
`setProperties` changes frontmatter and leaves the body in place. A null value
removes a property. Nested YAML is left as it is unless you remove that
property.

```sh
swamp behavior run obsidian-vault write \
  --input file=Projects/plan.md \
  --input content="# Plan" \
  --json

swamp behavior run obsidian-vault append \
  --input file=Projects/plan.md \
  --input content="Shipped the notes." \
  --json

swamp behavior run obsidian-vault setProperties \
  --input file=Projects/plan.md \
  --input properties='{"status":"active","draft":false}' \
  --json
```

`delete` moves a note into the vault `.trash` folder, keeping its folder path.
Pass `permanent` to remove the file. A missing note is left unchanged.

```sh
swamp behavior run obsidian-vault delete --input file=Projects/plan.md --json
```

`daily` records the daily note. The folder and file name come from
`.obsidian/daily-notes.json` unless the behavior's daily settings override them.
`create` adds the note when it is missing, copying the configured template when
there is one. `{{date}}`, `{{title}}`, and `{{time}}` in that template are
filled in. Passing `content` for a note that already exists replaces that note.
The same text leaves the file unchanged.

```sh
swamp behavior run obsidian-vault daily --input date=2026-12-16 --input create=true --json
```
