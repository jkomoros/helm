# Usage-limit resets

The user's ask: providers sometimes grant an account a reset of its usage
limits, a credit that refills them before they would reset by themselves. The
user should see which accounts hold one (how many, of what kind, until when) and
be able to use one from the Usage panel, for every provider and not only one.
Before this they showed only inside each provider's own terminal UI, and a reset
spent there left helm's paused sessions waiting for the old reset time.

Worth revisiting when a provider's interface changes: when Claude or Antigravity
offers a way to spend a reset that is not its terminal UI, or when either one's
report is first seen filled in (see "What has not been seen").

## What each provider reports

All three come in the usage answer helm already reads (README, "The panel's
figures come from the provider"), so reading them costs no usage and starts no
extra process. `src/host/resets.ts` turns each into one shape, `ReportedResets`:
a count and a list of offers (`ResetOffer`: id, label, description, how many,
expiry, and whether it is being used or cannot be).

- **Codex**: `account/rateLimits/read` carries `rateLimitResetCredits`: a count,
  and each credit's id, title, description, expiry and status. A credit that is
  `redeeming` is listed as being used; a redeemed one is left out.
- **Antigravity**: `agy usage --json` carries `banked_resets` in its data: each
  with `reset_id`, `display_label`, `remaining_count`, `expire_time` and, where
  it cannot be claimed, `ineligible_reason`. The CLI leaves the field out when
  there are none.
- **Claude**: the SDK's `/usage` answer carries a block of its own in
  `rate_limits` (`cedar_ember`), null on an account with none. It is not in the
  SDK's types. helm reads what it recognises from each record listed in it (a
  kind, how many are left, a use-by date) and counts a block it cannot read at
  all as one reset, so the account is still marked.

An answer with no word of resets means none.

### What has not been seen

Only Codex's report has been seen filled in. Antigravity's field names are read
from its CLI, and Claude's block has only been seen null. So for those two the
page also shows the provider's own block, cut short, under "What the provider
reported", and the first real one may need the parser corrected.

## On the page

- An account that holds resets has `↺2` after its name, amber when one expires
  within three days (`resetsBadge`, `src/shared/usage.ts`). Its hover lists
  them.
- Opened, the account lists each offer under its windows: "Full reset · expires
  Jan 22".
- Where helm can spend one (Codex), each has **Use reset…**, which opens a
  confirm step in place. It says what the user should weigh
  (`resetConfirmLines`): how long until the limit lifts by itself, each window
  as it stands, and how many are left after. **Keep it** closes it. Nothing in
  it takes the focus, so a stray Enter spends nothing.
- Where helm cannot (Claude, Antigravity), it shows the provider's own command
  to run in a terminal (`resetCommand`), and what to type there.
- The newest spend stays under the account: "Full reset used 5m ago: limits
  refilled."
- An account's queue of paused sessions (docs/limit-stop.md) says `↺ reset`
  while the account holds one. Opened, it has **Resume all now**, and **Use a
  reset…** where helm can spend one and the limit is more than six hours from
  lifting.

## Spending one

The `use-reset` command (`#useReset`, `src/host/host.ts`):

- Only the user's own command: an agent's, an API token's and helm's own are
  refused (`fromHuman`). No tool, bus message or spare-quota run reaches it.
  helm never spends one by itself, and neither the forecast, spare quota nor the
  choice of account counts a reset as room.
- Only where the driver has `spendReset`. Codex's is
  `account/rateLimitResetCredit/consume`, with an idempotency key the page makes
  once each time the confirm step opens, so a second click or a retry is the
  same attempt.
- One at a time per account. The account's usage is read again first, and an
  offer no longer listed, or already being used, is refused.
- Every attempt is recorded in the store's `reset_spends` table, never changed:
  when, the account, the offer, the key, who asked, the provider's word, and the
  account's windows before and after.
- Only the provider's `reset` unblocks the account: helm's own record of the
  stop (`limit_stop`) is cleared and the account's paused sessions fall due now.
  They still resume a few at a time. `nothingToReset` spends nothing and says
  so. A provider that does not answer leaves the outcome `unknown`: the usage is
  read again and the user is told helm cannot tell.

## A reset used in the provider's own CLI

helm does not hear of it. **Resume all now** (`resume-limit-queue`, the user's
own command only) is the user's word that the limits are refilled: the account's
usage is read again, `limit_stop` is cleared, and the paused sessions fall due
now. They go a few at a time, and are held while the provider's own windows
still refuse. One that is cut off again is paused again.

helm does not resume them by itself when a read shows the account free. Some
limits show in no read (one model's own, an organisation's), and Claude's
"refusing" is helm's reading of a percentage, so a queue would be let go into a
limit that still stands.

## Not done

- Using a Claude or Antigravity reset from the page. Both offer it only in their
  terminal UIs (`claude -p "/limit-reset"` answers that it is not available
  there; Antigravity's is a key in its usage view), and helm drives a provider
  through its programmatic interface only.
- A nudge outside the account's row when a reset is about to expire.
