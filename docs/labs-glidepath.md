# The glidepath to Labs

Status: plan, approved by the owner on 2026-12-17. None of the steps after this
doc is built yet.

## Where helm is going

helm stops being an app of its own and becomes a loom in the Weaver, Common
Fabric's client. Its needs-you items, approvals and suggestions appear as Weaver
suggestion cards, and it feels native to Fabric's idioms and UX.

That is a long way off. The route runs through helm becoming "just a pattern": a
Common Fabric program on the Labs agent connector (`commonfabric/labs`,
`connectors/agents/connector`). helm's `driver.ts` already follows the shape of
that connector's `AgentDriver` (README, "Architecture in brief"), so the
boundary the move will cross is already drawn.

## What it waits on

**The compiled row runtime in Labs.** The spec is labs PR #10481, the
implementation #10529 (the clean-slate v2), the explainer #10531. All three are
open as of 2026-12-17. helm's state and acts cannot live in pattern handlers
until it lands and is the default.

**Gaps in the Labs agent drivers.** Labs #10601 (events, permission callbacks,
mid-turn input, usage) and #10602 (ACP session start) have merged. What helm
still needs and Labs lacks:

- **Per-session tools/MCP.** Labs' ACP driver hardcodes an empty `mcpServers`
  list, so a session cannot be given helm's tools.
- **A PreToolUse-hook equivalent that runs even in bypass mode.** helm's
  checkout guard depends on one (`checkoutHook` in `src/host/claude-driver.ts`,
  with `CheckoutGuard` in `src/host/guard.ts`): it refuses a Claude session's
  edit to helm's live checkout, in every permission mode. Labs has only
  `canUseTool`, which the Claude Agent SDK does not call in bypass mode.
- **Per-session Claude config dirs, so per-session accounts.** Labs has one
  config dir per source; helm moves a session between profiles.
- **One Codex app-server per session.** Labs runs one per source. helm runs one
  per active session (`src/host/codex-driver.ts`), and keys its tool socket to
  that session (`src/host/tool-socket.ts`): the key a pipe presents grants that
  session's tools and nothing else.
- **Codex `startSession`.** Unsupported in Labs.
- **Model listing.** helm offers the models each provider lists for the profile;
  Labs has no call for it.
- **Per-tool approval modes and long tool timeouts.** helm's own tools are never
  put to the user for permission, whatever the session's mode, and a panel may
  wait up to 24 hours for a human (`TOOL_TIMEOUT_MS` in `claude-driver.ts`).

## Decisions

1. **helm keeps its own drivers until the pattern era.** The drivers in
   `src/host/*-driver.ts` stay. Moving onto the Labs drivers before helm is a
   pattern would mean carrying every gap above for no gain.

2. **helm's tools do not move to the connector as an open `mcpServers` option.**
   An MCP entry is a host command line that CFC (contextual flow control) cannot
   see into. Instead, in the pattern era, each of helm's acts (the bus's spawn,
   send, park and archive; approvals; marks; panels) becomes a Fabric command
   with a receipt, written under a session principal the connector stamps, so
   CFC checks every act. MCP shrinks to a generic `list_commands`/`run_command`
   shim that the connector owns. A receipt is what the bus's delivery report
   becomes.

3. **What maps to what in the Weaver.**
   - Needs-you items (`request_approval`, `waiting_on_user`, `ask_user_to_send`,
     one-question panels) become suggestion cards, following CFS's
     suggestion-card standard (CFS repo,
     `docs/development/reference/attention/suggestion-cards.md`).
   - Marks, goals and plan progress become loom records.
   - Spawn, send and park become commands.

4. **Meanwhile, keep the gap list honest.** When one of helm's drivers gains a
   capability the Labs drivers lack, add it to the list above in the same pull
   request, so the two do not drift apart silently. When Labs closes a gap,
   strike it here.

## Sequence

1. **Now.** This doc. Small Labs fixes land separately: an ACP start receipt
   names its session, and a duplicate start ID is refused.
2. **Before the row runtime.** helm publishes its needs-you items as
   suggestion-shaped records: a cheap test of the idiom while helm is still its
   own app.
3. **The row runtime lands** in Labs and becomes the default.
4. **The Labs drivers close the gaps** listed above.
5. **helm's state and acts move to pattern handlers.** helm's drivers become
   thin users of the Labs drivers, then go away.
6. **helm is a loom in the Weaver.**

Revisit this plan when any of the Labs PRs above changes course, or when step 2
shows the suggestion-card idiom does not fit what Needs you carries.
