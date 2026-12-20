# `/api/v1`: who its input is from

`/api/v1` (`src/web/api-v1.ts`, typed in `src/api/types.ts`, with a client in
`src/api/client.ts`) lets another program list sessions and needs, start and
prompt sessions, and resolve needs. This page says one thing about it: whose
word its input is. It is not a reference to the routes.

## Two kinds of caller

| Caller                                                                     | `issuedBy`     | Counts as    |
| -------------------------------------------------------------------------- | -------------- | ------------ |
| The user's own page: a Tailscale login, or this Mac with the local key     | login, `local` | the user     |
| A scoped token (`deno task token`, kept hashed in `<dataDir>/tokens.json`) | `token:<id>`   | **external** |

A token is a program outside helm, whoever runs it and whatever scopes it holds,
`admin` included. helm cannot tell a person at a custom UI from a script, so a
token is never the user. `authenticate()` sets the issuer; a cross-origin
request must use a token, so it is always external.

## What external means

Decided in one place, `fromHuman()` in `src/host/bus.ts`, which never passes a
`token:` issuer:

- **Its words are its own.** A prompt, an interrupt's text, and the opening
  prompt of a session it starts are logged with
  `origin: {kind: "external", token, name}` (`InputOrigin`,
  `src/host/types.ts`). The agent is given them under a line of helm's naming
  the token and saying they are not the user's; the log keeps what the program
  sent apart, as `sent`. The page draws them as an `api` note, not as a bubble
  of the user's.
- **Never the user's words.** Not read for steers or claims, not offered by
  `owner_messages`, not relayable, not a quote of the user's, not "the user last
  spoke to this child", and not spend started by "you" (it is `api`).
- **Never the user attending.** It does not give a family its unattended turns
  back, end a session's own wait, unpark it, or settle a relayed question.
- **No gate that asks for the user.** Whatever checks `fromHuman` refuses it,
  and the API answers 403 `not-the-user`: deciding a pitch or plan, a hand-off,
  usage credits, a burn flag, a held bus message, letting a session use the
  browser, a reserve account, and every setting that is the user's own.
- **A question asked of the user is the user's to answer.** A token with
  `needs:resolve` may decline one (`deny`, with a note), and the agent is told
  an outside program declined it. It cannot answer one.

What a token can still do is what its scopes say and no gate reserves: read,
start, prompt, interrupt, archive, set a mode or model, move a session, and
allow or deny an ordinary permission request. Each is recorded with the token as
its issuer, and where the agent is told who answered, it is told a program did.

The log is append-only. A token's prompt logged before this origin existed was
written with a `human` origin, and is still read as it was written.
