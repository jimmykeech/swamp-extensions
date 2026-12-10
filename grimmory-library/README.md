# @jamesakeech/grimmory-library

Query a self-hosted [Grimmory](https://github.com/grimmory-tools/grimmory)
library through swamp. The behavior calls the v3.5.1 JSON API as one user:
libraries, book search, recently added books, reading progress, and shelves.

Each book, shelf, and library is stored as its own swamp resource, so later
steps and `swamp data query` can filter them. A book page also stores a
`bookPage` receipt with `nextCursor`. The username and password are behavior
global arguments. Put them in a vault and reference them with `vault.get`.
Do not paste the password into a definition.

Shelves and progress belong to that username. Another account's shelf id
returns 403.

Source: <https://github.com/jimmykeech/swamp-extensions>

## Installation

```sh
swamp extension pull @jamesakeech/grimmory-library
```

Store the Grimmory username and password, then point `baseUrl` at the server
origin, such as `https://grimmory.example.com`.

```sh
swamp vault put default grimmory-username
swamp vault put default grimmory-password
swamp behavior create @jamesakeech/grimmory-library grimmory-library \
  --global-arg baseUrl=https://grimmory.example.com \
  --global-arg 'username=${{ vault.get("default", "grimmory-username") }}' \
  --global-arg 'password=${{ vault.get("default", "grimmory-password") }}'
swamp behavior run grimmory-library searchBooks --input query=eden --json
swamp behavior run grimmory-library listNewBooks \
  --input since=2026-12-01T00:00:00Z --json
swamp behavior run grimmory-library listProgress --input status=READING --json
swamp behavior run grimmory-library listShelves --json
swamp behavior run grimmory-library assignBooks \
  --input bookIds='[12]' \
  --input shelvesToAssign='[3]'
```

`searchBooks` reads one page of `GET /api/v1/books/page`. `sort` is a
comma-separated list of Grimmory keys, with `-` for descending, such as
`-addedOn` or `seriesName,seriesNumber`. `facets` are `key:value` strings such
as `genre:Fiction` or `read_status:READING`. Pass `cursor` from the `books-page`
resource to read the next page.

`listNewBooks` sorts by `-addedOn` and stops at the first book older than
`since`. `listProgress` sorts by `-lastReadTime`. `progressPercent` is the
highest percentage Grimmory returns for that user, on a 0–100 scale.
`minPercent` filters that page after it is fetched.

`createShelf` returns the existing shelf when the name already matches,
ignoring case. `assignBooks` adds `shelvesToAssign` and removes
`shelvesToUnassign` for the given book ids. It does not delete books or
shelves. Sending the same sets again does not create a second membership.

```sh
swamp data query 'behavior("grimmory-library") && specName == "book" && attributes.progressPercent > 0'
```

`createShelf` and `assignBooks` log in and list libraries before they run.
Skip that live check with `--skip-check-label live` when the server is
unreachable. Reads do not run the check. A failed write stores nothing.
