# @jamesakeech/forgejo-code

Read files and snapshot code from Forgejo or Gitea repositories. Extends
[`@shrug/forgejo`](https://github.com/shrugpw/swamp-forgejo) and reuses its
`host` and `token` arguments. All methods are read-only.

## Install

```sh
swamp extension pull @jamesakeech/forgejo-code
```

## Methods

All methods require `owner` and `repo`. The optional `ref` accepts a branch,
tag, or commit SHA and defaults to `HEAD`.

| Method          | Result                                               | Additional arguments                          |
| --------------- | ---------------------------------------------------- | --------------------------------------------- |
| `list_tree`     | Recursive file inventory with paths, sizes, and SHAs | `max_entries` (default 5000)                  |
| `get_file`      | One file's contents                                  | Required `path`; `max_bytes` (default 500000) |
| `snapshot_code` | Matching text files in one `codebase` record         | `max_entries` (default 5000); filters below   |

Run these methods on an existing `@shrug/forgejo` model:

```bash
swamp model method run forgejo list_tree --input owner=me --input repo=homelab
swamp model method run forgejo get_file \
  --input owner=me --input repo=homelab --input path=README.md
swamp model method run forgejo snapshot_code \
  --input owner=me --input repo=homelab --input include='["**/*.tf","**/*.tfvars"]'
```

## Snapshot filters and limits

`include` defaults to `["**"]`. `exclude` adds patterns to built-in exclusions
for VCS files, vendor directories, lockfiles, Terraform state, and binary
formats. Set `no_default_excludes=true` to disable the built-in exclusions. `**`
matches across directories; `*` and `?` do not.

Snapshots walk at most `max_entries` tree entries (default 5000, max 20000),
then read smaller matching files first. Defaults are 400 files (`max_files`),
131072 bytes per file (`max_file_bytes`), and 4000000 bytes total
(`max_total_bytes`). Check `skipped` for omitted files that the tree API
returned, and `truncated` when the snapshot is incomplete. Entries beyond
`max_entries` are not returned by the tree API, so they cannot be listed in
`skipped`. `truncated` is true when the tree walk was capped even if the byte
budget was not hit.

## Data

```text
data.latest("forgejo", "tree__owner__repo__HEAD").attributes.entries
data.latest("forgejo", "code__owner__repo__HEAD").attributes.files
data.latest("forgejo", "file__owner__repo__HEAD__terraform_main.tf").attributes.content
```

The last segment of tree and codebase names, and the segment after the repo in
file names, is a filesystem-safe slug of `ref`. `refs/heads/main` and `main` are
different strings, so they do not share an instance.

## Limitations

- Snapshots capture one ref. To review changes, capture and compare both refs.
- A snapshot does not always see the whole tree: `max_entries` caps the tree
  listing, and paths past that cap never appear in `skipped`.
- Binary detection checks for NUL bytes in the first 8 KiB.
- HTTP 429 responses fail the run; there is no rate-limit retry.

## License

MIT — see [LICENSE.md](LICENSE.md).
