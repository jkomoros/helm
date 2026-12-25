# Network stops: resume a session the network cut off

The ask: when the machine loses its connection, sessions working at the time end
their turn on an error, such as Claude's "API Error: Can't reach the API server
— check your internet or DNS (ENOTFOUND)", and then sit idle until someone pokes
them. Once the connection works again, helm should resume them by itself, for
every provider. It is modelled on the usage-limit pause (docs/limit-stop.md),
and simpler: nothing is blocked, and nothing needs a queue, since the outage
spent no quota.

## Recognising a stop

When a turn ends (a session goes idle or to error, or a result lands after it
went idle), helm reads the errors it ended on (`networkErrorText`,
`src/host/network-stop.ts`): `turnErrorText`'s, with two changes. A Codex
`error` it will retry (`willRetry`) is not an end, and ACP's error carries its
`data` too, where Gemini says "fetch failed". `isNetworkError` says whether one
is a lost connection's: ENOTFOUND, EAI_AGAIN, ECONNREFUSED, ECONNRESET,
ETIMEDOUT, "Can't reach the API", "Connection error", "fetch failed", "stream
disconnected", "error sending request", Codex's `responseStream*` and
`httpConnectionFailed`. Never when the words also say a usage limit, a sign-in
or permission failure (401, 403, `authentication_error`, an invalid key, an
expired token), or a context window. A token refresh that failed offline ("OAuth
token refresh failed: getaddrinfo ENOTFOUND") is a network stop.

The turn's last end decides: a retry that then got through is no stop. A turn
that ends normally counts only if its last words are a CLI's short notice that
starts Claude's "API Error" or Antigravity's "⚠ There was a network issue"
(`networkNoticeText`), so an agent's own words about a network error, say from a
build it ran, never count.

At startup helm looks once at every idle or errored session with no wait, as it
does for limit stops, so a stop logged while helm was down is paused too: only
one from the last 6 hours, since an older one the user has seen sit and left.

## Pausing and resuming

The pause is a wait of helm's own with one `time` condition and a `network`
field on its `helm.wait` event (`pauseForNetwork`, `src/host/waits.ts`): it
lives in the log and survives a restart, and waits on helm, not on the user, so
it is out of Needs you. An errored session is set idle: paused, not failed. It
replaces any wait the agent had, and the resume prompt names that one ("Your
park_until wait (for: PR #12 merged) was dropped …"), so the agent parks again
rather than think it still waits. Any other turn starting (a message from its
parent or a peer) ends the pause: the session is at work again.

- It falls due 1, 2, 5, 10, 10, 30, 30, 60, 60 and 60 minutes after each stop in
  a row. A stop counts as in a row when its turn was the last pause's resume.
  Past 10 the session is left as it ended, for the user.
- When it falls due, helm looks at whether the machine has a network at all: an
  interface with an address that is not loopback, link-local or a tailnet's own
  (`hasNetwork`). It sends nothing anywhere (helm may reach only 127.0.0.1), so
  it is a weak probe: it cannot tell a dead upstream from a live one, and a VM
  bridge or a VPN can keep an address up offline. The backoff covers those.
  While there is none, the pause is held and the hold does not count as a try,
  up to its deadline, a day past the resume, which asks the user as any wait.
- The wake is the carry-on prompt: "Your last turn was cut off by a lost network
  connection to Claude; it looks back now. Carry on where you stopped."
- A message from the user ends the pause and resumes it at once, as any wait.
  **Resume now** wakes it now; **Don't resume** ends it.

## Its parent

The pause is made before the bus hears the turn ended, so the cut-off turn is
not reported: it is left unsettled, and the resumed turn's end reports the whole
of it, as its own words. A parent in `wait_for_session` keeps waiting; at its
timeout it is told the child was cut off and will resume. **Don't resume**
reports the cut-off turn as it ended. Past the cap, the error is reported as any
failed turn.

Nor is the error the session's answer to the user's message: like a turn end of
no turn (#266), it neither answers nor drops it, and the resumed turn answers.

## On the page

The row reads "Cut off by the network · resumes ~12:02p if it's back", or "·
resuming when it's back" while the machine has no network. The overview's
section says the same, with Resume now and Don't resume.

`scripts/network-stop-check.ts` shows it in a headless Chrome on the fake
driver.
