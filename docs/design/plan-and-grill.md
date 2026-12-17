# Plan and grill: thinking before doing, inside any session

Status: design (pitch). Nothing here is built yet.

## The problem

Antigravity has two good habits behind slash commands: `/plan` (research and
write a plan for review before touching anything) and `/grill-me` (interview the
user one decision at a time, each with a recommended answer, until the ask is
clear). Claude and Codex have the same habits under other names: Claude's plan
permission mode and `AskUserQuestion`, Codex's `plan` collaboration mode and
`request_user_input`. In helm today they are invisible or broken:

- There is no way to say "grill me first" or "plan before you touch anything"
  mid-session except typing it out in prose, differently per provider.
- Questions arrive differently per provider. Claude's `AskUserQuestion` is a
  question card. Codex's `request_user_input` is not handled by the Codex driver
  at all. Antigravity's `ask_question` reaches helm only as text (see "What agy
  actually does" below).
- Plans arrive differently too: Claude's `ExitPlanMode` is a held act with the
  plan drawn in it, Codex's plan is a thread item, and Antigravity's is a chat
  message. None of them is the `plan` mark the overview already knows how to
  approve and push back on.

A special "Plan & grill me" option on the new-session form would only solve this
for Gemini at the start of a session. The habits matter mid-session, for every
provider, and helm already has the pieces to show them: question cards, marks
with Approve and Push back, assumptions, Needs you.

## The idea in one line

**Grill** and **Plan** are two gestures helm understands and translates per
provider. What comes back (questions and plans) is normalised onto cards helm
already has. The phase a session is in is _derived_ from those records, never
stored as a state machine.

## What agy actually does (checked live, via ACP)

One tiny prompt in an empty temp directory, `agy acp` in `plan` mode,
`/grill-me` in front of the prompt:

- `/grill-me` is a prompt injection, not a protocol feature. Its text, from the
  binary: "interview them about every aspect of their task until you've reached
  a shared understanding. Walk down each branch of the design tree, resolving
  dependencies between decisions one-by-one. For each question, provide your
  recommended answer. If a question can be answered by exploring the codebase,
  explore the codebase instead. Use the ask_question tool."
- It explored first (`ls`), then asked **one** question through `ask_question`.
  Over ACP that is a `tool_call` (`kind: "other"`, status `pending`, `rawInput`
  holding `questions: [{question, options[], is_multi_select}]`). It is **not**
  a `session/request_permission`. agy then prints the question as a numbered
  list, with the recommended option first and prefixed "(Recommended)", and
  **ends the turn**. The next prompt is taken as the answer, and the tool call
  completes.
- In `plan` mode the plan came back as an ordinary agent message ending "Reply
  if you'd like me to go ahead". There was no artifact and no review request
  over ACP, so approving it is just the next prompt.

So for agy, both habits are turn-shaped: a turn ends on a question or a plan,
and the next prompt answers it. That is the same shape helm already handles for
"a turn that ends asking".

## The design

### 1. Two gestures, any provider

In the composer, two toggles beside Send, **Grill** and **Plan**. They can also
be typed as `/grill` and `/plan` at the start of a message, and both can be on.
They apply to _this message_, not to the session, so nothing is left switched on
by accident. helm translates them:

|             | Grill                            | Plan                                                     |
| ----------- | -------------------------------- | -------------------------------------------------------- |
| Antigravity | prefix `/grill-me`               | `session/set_mode plan` for the turn (or prefix `/plan`) |
| Claude      | prepend helm's grill instruction | switch to the `plan` permission mode                     |
| Codex       | prepend helm's grill instruction | `collaborationMode: {mode: "plan"}` on `turn/start`      |

helm's grill instruction is its own text, close to agy's: explore before asking,
one decision at a time, recommend an answer to each, ask with your question tool
(`AskUserQuestion` or `request_user_input`). The transcript shows the user's
message with a small "grill" / "plan" chip, not the injected text.

The mode the session was in before Plan is remembered. Approving the plan puts
it back (section 3), so "plan first" never strands a session in a read-only
mode.

### 2. Questions arrive as one kind of card

Every provider's question becomes the existing question card
(`kind:
"questions"` in `src/client/held-model.ts`):

- Claude `AskUserQuestion`: as today, a held act.
- Codex `item/tool/requestUserInput`: a new case in `codexApproval`. Its shape
  (header, question, options with descriptions, `isOther`) maps onto
  `AskUserQuestion`'s field for field.
- Antigravity `ask_question`: the turn ended with a pending `ask_question` tool
  call, so the card is built from its `rawInput`. Answering it sends the chosen
  option, or the user's own words, as the next prompt. It is a "turn-shaped"
  card, held in the log rather than in a live act, so it survives a restart.

On every card, a "(Recommended)" option (agy's prefix, or the first option where
helm's instruction asked for that) is preselected, so the common answer is one
tap. The card has one more button, **Use your defaults**. It answers this
question with the recommendation and tells the agent: "for the rest, choose your
recommended answers yourself and note each with `note_assumption`." That is the
80% gesture: the user can stop being interviewed at any point without leaving
the agent stuck.

Questions come **one at a time**, as `/grill-me` asks, because each answer
changes the next question. A provider that batches several independent questions
in one call (as `AskUserQuestion` can) shows them on one card, as today.

**Answers become assumptions.** Each answered question is recorded as a
**locked** assumption on the overview ("Language: Python, stdlib only · you
chose"), because the user decided it. Each one settled by Use your defaults is
an **open** assumption the agent noted, which the user can lock or reject later
as today. So after a grill, the Assumptions list _is_ the shared understanding
the grill was for, in one place, and a later pitch or plan can be checked
against it.

### 3. Plans become the `plan` mark

Whatever a provider's native plan is, helm records it as a `plan` mark, "marked
by helm", and the overview's plan card is where it is decided:

|             | Native plan                                | Approve                                     | Push back                           |
| ----------- | ------------------------------------------ | ------------------------------------------- | ----------------------------------- |
| Claude      | `ExitPlanMode` held act                    | allow the act, which leaves plan mode       | deny with the user's note           |
| Codex       | `plan` thread item, turn ends              | restore the mode, send "Approved: go ahead" | send the user's words, stay in plan |
| Antigravity | the final message of a turn in `plan` mode | restore the mode, send "Approved: go ahead" | send the user's words, stay in plan |

The held `ExitPlanMode` card and the plan mark are one thing: answering either
resolves both, through the same link `src/host/relays.ts` already makes between
questions. Plan progress (`mark_progress`) then ticks the approved plan off as
the work lands, as it does for an agent's own plan mark today. An agent's own
`mark_message("plan")` keeps working unchanged. Plan mode is just a way to make
the plan come _before_ any edits.

### 4. The phase, derived

A session's phase is read from records it already has, never set:

- **Clarifying**: a question card is open, or the turn ended on a grill
  question.
- **Planning**: the session is in a plan mode, or a plan mark waits on a
  decision.
- **Building**: a plan was approved and the turn is working, or no plan was
  asked for.
- **Reporting**: a `report` mark is the newest.

It shows as one word at the start of the status line ("Clarifying · 2 answered,
3 assumed") and on the sidebar row's hover. Needs you already lists clarifying
and planning sessions, because each has an open card. Nothing new to keep in
sync, and nothing to go stale if a provider skips a phase.

### 5. When agents grill or plan on their own

The default must be right for small asks: **do not grill**. The bus brief every
helm agent gets (`src/host/bus.ts`) already says "pick defaults and note
assumptions". It gains three sentences:

- Ask before acting only when a wrong guess would be costly to undo _and_ the
  code cannot answer it. Then ask one decision at a time, each with your
  recommendation. Otherwise choose, and record it with `note_assumption`.
- Plan before editing when the change spans several files or a design choice.
  Put the plan as a `plan` mark and wait for it to be approved.
- Never more than three questions unasked. The user's Grill lifts that cap.

Steward sessions (intentions) and templates may turn either gesture on for their
first message: a template is just a prompt with the Grill or Plan chip set. A
project-wide "always plan first" stays a template, not a setting.

## Why it is well layered

- **Gestures in, cards out.** Translation lives in each driver, which already
  owns its provider's quirks (modes, prompts, requests). The page knows two
  toggles, the question card and the plan mark. A fourth provider implements the
  same three hooks.
- **No new state.** The phase is a view. Answers reuse assumptions, plans reuse
  marks, and approvals reuse held acts and relays. The only new records are the
  turn-shaped question card and helm-made plan marks, both in the append-only
  log.
- **The native behaviour stays native.** helm does not reimplement planning or
  interviewing; it presses the provider's own button (`/grill-me`, plan mode,
  collaboration mode) and catches what comes back.

## Why it will not be regretted in six months

- If providers converge (ACP grows a question request, or agy's `ask_question`
  becomes a permission request), only the driver's mapping changes. The card,
  the mark and the phase stay.
- If the user stops using Grill, nothing has been added to a session's state and
  nothing has to be migrated: it is a chip on a message.
- Answers-as-assumptions makes the grill's output durable and checkable, and
  doesn't leave it in scrollback. That is the part worth having even if the
  gestures change.

## Slices

1. **Grill everywhere.** The Grill toggle and `/grill`, translated per provider.
   Question cards for agy's `ask_question` and Codex's `request_user_input`. The
   Recommended preselect and Use your defaults. Answers recorded as locked
   assumptions. The three sentences in the bus brief. Testable on
   `test/fake-driver.ts` plus one tiny live agy prompt.
2. **Plan everywhere.** The Plan toggle and `/plan`, with the mode remembered
   and restored. Native plans as helm-made `plan` marks, with `ExitPlanMode`
   linked to its mark.
3. **Phase word.** Clarifying / Planning / Building / Reporting on the status
   line and the sidebar hover.
4. **Later:** templates and steward briefs that set Grill or Plan on their first
   message; "plan first" for spare-quota "ask" dreams through the same Plan
   gesture.

## Not verified

- agy's plan mode was seen once, on a tiny ask. A larger task may write an
  implementation-plan artifact, which a later `session_update` would carry.
  Slice 2 should check this before relying on "the final message is the plan".
- Codex's `request_user_input` is marked EXPERIMENTAL in its app-server schema
  (codex-cli 0.163.0) and may only be offered in `plan` collaboration mode.
