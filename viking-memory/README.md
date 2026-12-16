# @jamesakeech/viking-memory

Read and write long-term memory on an [OpenViking](https://docs.openviking.ai) server. The behavior talks to the HTTP API on port 1933. It does not run OpenViking itself.

Recall assembles an injection-ready block from the memory context type. Search returns ranked hits. List and read inspect the memories tree. Remember writes one `.md` or `.txt` file under `viking://~/memories` and waits until OpenViking has indexed it. Record, commit, and extraction are the other path: append a short conversation, archive it, then poll the task that extracts profile, preference, entity, and event memories.

The API key is a vault reference. Paths passed to remember, forget, list, search, and read must stay under the memories tree. A file name may contain spaces. `..` is still rejected. The memories root itself cannot be deleted. Context-mode recall does not send a target URI, because OpenViking rejects that combination.

## Install

Add this directory as an extension source, store the API key in a vault, and create a behavior. `baseUrl` defaults to the local server.

```sh
swamp extension source add viking-memory
swamp behavior create @jamesakeech/viking-memory memories \
  --global-arg baseUrl=http://127.0.0.1:1933 \
  --global-arg 'apiKey=${{ vault.get("openviking", "api-key") }}'
```

Set `account` and `user` only for a trusted deployment that expects `X-OpenViking-Account` and `X-OpenViking-User`. A normal API-key server derives identity from the key.

## Recall and store

`recall` writes `recall` named `latest` plus one `passage` per memory. `remember` writes a `memoryWrite` receipt. `search`, `list`, and `read` store `searchRun`, `hit`, `listing`, `file`, and `document` records.

```sh
swamp behavior run memories recall --input query="coffee preference" --json
swamp behavior run memories remember \
  --input path=preferences/coffee.md \
  --input content="Takes coffee black." \
  --json
swamp behavior run memories search --input query=coffee --input targetUri=preferences --json
swamp behavior run memories read --input uri=preferences/coffee.md --json
swamp behavior run memories forget --input path=preferences/coffee.md --json
```

A later step can read the block with `data.latest("memories", "latest")` after recall. The `rendered` attribute is the text to inject. `truncated` is true when OpenViking dropped candidates to fit the budget. `limit` applies unless you pass `purpose=chat` or `purpose=coding`, which switches on OpenViking's category quotas.

## Extract from a conversation

`record` creates a session and appends turns. `commit` archives that session and returns a task id. Extraction finishes in the background. `extraction` reads the task and stores category counts such as `events=1, preferences=2` when they are ready.

```sh
swamp behavior run memories record \
  --input 'messages=[{"role":"user","content":"I am in Japan until 20 Dec."},{"role":"assistant","content":"Noted."}]' \
  --json
swamp behavior run memories commit --input sessionId=SESSION_ID --json
swamp behavior run memories extraction --input sessionId=SESSION_ID --input taskId=TASK_ID --json
```

Pass the `sessionId` from `record` into `commit`. If `record` creates a session and then fails before the messages are stored, the error includes that session id so a retry can reuse it.

## License

MIT — see LICENSE.md for details.
