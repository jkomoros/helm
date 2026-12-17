# Next and park

A design, not yet built. The user asked for a key that opens "the next session
with unread state", the ones that need you first and then the unread ones, and a
way to say "not yet" to one so it stops coming up: **parking**, a soft archive.
The session stays where it is, but it is quieter and the "next" key skips it.

In short:

- **`n` grows.** It now goes through everything that wants you: first what needs
  you, then what is unread. It does not get a new key.
- **`b` parks** the open session and opens the next one, the way `e` archives it
  and moves on. `b` is Gmail's snooze key. Press `b` again on a parked session
  to unpark it.
- **Parked means "not now, until there is something new".** A parked session
  stays in its project, dimmed, near the bottom. It leaves Needs you, the `n`
  queue and the tab's count. It comes back by itself when it next needs you, or
  when you reply to it.
- **v1 is small:** one column, one event, one command, a filter in the client
  and one key. Snooze to a set time comes later.

## The three ways to say "not this one"

With this in place the keys form a short ladder, from the lightest to the
heaviest:

| Key | Meaning                              | Comes back                                                             |
| --- | ------------------------------------ | ---------------------------------------------------------------------- |
| `n` | Skip: look at the next one           | On the next lap of `n`, still amber or blue                            |
| `b` | Park: not now, stop putting it to me | When it needs you again with something new, or you reply, or press `b` |
| `e` | Archive: finished                    | Only if you unarchive it                                               |

The user's "keep unread and next" is the middle rung. Looking at a session does
not clear its question; only an answer or "Mark as done" does. So `n` already
keeps a question unanswered and moves on. What it cannot do is stop the question
coming round again on every lap, and that is what parking does. So there is no
separate "unread and next" key. ⇧U (mark unread, phase 3) is still there for the
case where the user wants a blue dot back on something they glanced at.

## 1. The next key: `n`

### What it walks

The queue is two runs, in this order:

1. **Needs you:** the rows of the sidebar's Needs you section, top to bottom.
   That covers held permissions and questions, usage-credit stops, bus messages
   held for the user's yes, and turns that ended on a question.
2. **Unread:** sessions with a blue dot, in sidebar order (the orchestrator
   pinned at the top first, then each project's rows top to bottom), with three
   left out:
   - parked and archived sessions;
   - sub-agent sessions whose parent is in view. A child reports to its parent,
     so its new words go to the parent, and the parent's own blue dot covers
     them. Counting every child's report would bury the user's own sessions.
     Such a child can still be reached with `j`/`k` once its parent is unfolded;
   - the session open now, as it is being read.

`n` opens the entry after the open session, wrapping round, as it does today
(`nextNeeding`, given the longer list). When the open session is not in the
queue, `n` opens the first entry. Opening a session reads it, so unread entries
drop out as they are visited. Needs-you entries stay until they are answered, so
a second lap of `n` takes the user back to the ones they skipped. That is
deliberate: the reminder is the point, and `b` is how to turn it off.

### The order within each run

Each run follows the sidebar's order, top to bottom. The other choice was
oldest-waiting-first, which is fairer as a queue but jumps around the screen.
With the sidebar's order, the session `n` opens is always the next one the eye
reaches going down the list, and the user can tell where `n` will go before they
press it. If oldest-first turns out to be wanted, the change belongs in the
Needs you section's sort, which both the list and the key would then follow. It
should not be a separate order hidden inside the key.

Needs you comes before unread because the amber sessions are the ones blocking
an agent. A blue dot is only news.

### When nothing is left

The open session stays open, and a short note says **"All caught up."** when
nothing is queued at all, or **"Nothing else needs you or is unread."** when
only the open session is. `n` does not go back to the list. Gmail does, but here
the last session the user looked at is usually the one they want to keep
reading.

### Why `n` and not a new key

`n` already means "the next thing for me". Its label becomes **"Next session for
you: needs you, then unread"**. Keeping needs-you-only as a key of its own is
not worth the key: the Needs you rows all come first, so `n` reaches them first
anyway, and `g n` still jumps straight to that section. In Gmail, `n` is "next
message" inside a thread. helm has no threads, and helm's `n` has already meant
this kind of next since phase 1.

## 2. Park

### What it is

Parking is the user saying "I've seen this; not now". It belongs to the user
alone: agents cannot park or unpark a session over the bus. It is kept on the
server, so it is the same on every device.

|                               | Archive                         | Park                                                 | Mark read / done                     |
| ----------------------------- | ------------------------------- | ---------------------------------------------------- | ------------------------------------ |
| In the sidebar                | Under "Archived", hidden        | In its project, dimmed, near the bottom              | Unchanged                            |
| In Needs you, `n`, tab count  | No                              | No                                                   | Read: no blue dot. Done: no question |
| The agent and its family      | Stopped                         | Untouched: it can keep working                       | Untouched                            |
| Its question and unread state | Kept, shown again if unarchived | **Kept**, shown again when unparked                  | Cleared                              |
| Ends when                     | You unarchive                   | Something new needs you, you reply, or you press `b` | Something new arrives                |

The key difference from mark read and mark done: those throw the state away,
while parking only sets it aside. Unpark a session and it is exactly as amber or
blue as it was. The key difference from archive: nothing stops, and the session
is still in view.

### What it looks like

- **Sidebar:** the row stays in its project group and moves to the bottom of
  that group, with the parked rows in the order they were parked. It is dimmed
  to the muted colour and gets a small `⏸` before its title. Its dot becomes a
  ring in the tone it would otherwise have: an amber ring for a parked question,
  a blue ring for parked unread words. The state is still visible, it just does
  not shout.

  The other option was a collapsed "Parked (N)" fold under each project. That
  hides the rows, which moves parking too close to archive, and it adds a fold
  to every group. Leave it for later, and add it only if parked rows ever crowd
  a group.
- **Needs you section:** gone from it. If anything is parked, a quiet line at
  the end of the section reads **"2 parked"**. Clicking it scrolls to the first
  parked row. This line is the one reminder that parked work exists, and costs
  nothing.
- **Tab title, favicon dot and sounds:** a parked session counts for none of
  them. `waitsOnYou` and `waitingCount` treat it as they treat an archived
  session.
- **Pane head (the open session):** a chip, **"Parked · Unpark (b)"**, sits
  where the Archive? offer sits. On Overview and Chat the session reads as
  normal, and its question card still shows, so the user can answer it there.

### What unparks it

| Trigger                                                                                                                                            | Unparks?                                               | Why                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The user presses `b` again, or chooses Unpark in the menu or on the chip                                                                           | Yes                                                    | By hand                                                                                                                                                                            |
| The user sends it a message, answers a held card or a usage stop in it                                                                             | Yes                                                    | Acting on it puts it back in play. When its turn ends it is unread, so `n` reaches it again                                                                                        |
| Something new needs the user: a new held act, a new usage-credit stop, a new bus message held for their yes, or a turn that ends on a new question | **Yes**                                                | "Not now" was about what the user had seen. Something new should not sit unseen behind the park, above all a held permission blocking an agent that was working when it was parked |
| New words that only make it unread (a turn ends without asking)                                                                                    | No                                                     | Shown as a blue ring on the parked row. A parked session that is working may finish many turns, and none of them should pull it back                                               |
| The user opens or reads it                                                                                                                         | No                                                     | The user may look without taking it back                                                                                                                                           |
| Archive / unarchive                                                                                                                                | Archive clears the park. Unarchive does not restore it | Archive is stronger. One state to reason about                                                                                                                                     |

In practice the main case, a question the user is not ready to answer, stays
parked until the user comes back to it. The agent is idle and waiting, and it
says nothing new unless the user or another session gives it something.

The "something new" rule is applied on the server, at the moments those things
are recorded. One `#unparkFor(session, why)` call is made from the four places
that create them: a held act stored, an overage marked held, a bus message held,
and a turn ending with `asks`. The client never has to infer it.

### Park for a while

Built after v1, when the user asked to park a session "for some trigger, most of
the time 30 minutes, 1 hour, 5 hours, 24 hours or a week". It is the same park,
with an end:

- **Offered:** the session menu and the row's menu have **Park until something
  new** (`b`, the v1 park) and a **Park for** submenu: 30 minutes, 1 hour, 5
  hours, 1 day, 1 week. `⇧B` opens the menu on that submenu, so a timed park is
  `⇧B`, arrows, Enter. Parking a parked session again changes its end, or clears
  it with "until something new". A fixed list rather than a time picker: the
  picker was the costly part, on a phone above all, and the five lengths cover
  what was asked for.
- **Stored:** `parked_until` (ISO) beside `parked`, exposed as `parkedUntil` on
  `SessionRecord`. `set-parked` takes `minutes` (1 to 30 days' worth); the host
  turns it into the end, by its own clock, so a phone's clock does not matter.
  The `helm.parked` event carries `until`.
- **Ended:** the host sweeps every 30 seconds, and once at start, for parks
  whose end has passed (`unparkDue`), and unparks them with `why: "time"`
  ("Unparked: its time was up"). So a park outlasts a restart, and one that
  ended while helm was down ends as helm comes up. Unparking only puts the
  session back before the user, in Needs you and the next key if it needs them,
  else just undimmed: the agent is not prompted or told, and no quota is spent.
- **Early:** everything in "What unparks it" still unparks it early, and clears
  the end.
- **Shown:** the row's meta reads "until 3:40 PM · …", and its `⏸` says "Parked
  until 3:40 PM" on hover; the pane head chip, above both Overview and Chat,
  reads "Parked · until 3:40 PM · Unpark (b)". The end reads as the time today,
  "tomorrow 9:00 AM", the weekday and time within the week ("Tue 3:40 PM"), else
  the date (`parkedUntilLabel` in `src/client/park-time.ts`).
- **Undo:** the toast's Undo puts back the park it had: none, until something
  new, or a while with the time that was left.

## 3. Keys and touch

| Keys    | Does                                                                        | Group          | Notes                             |
| ------- | --------------------------------------------------------------------------- | -------------- | --------------------------------- |
| **`n`** | Next session for you: needs you, then unread                                | Getting around | Changed: now covers unread too    |
| **`b`** | Park and go to the next for you (`n`); on a parked session, unpark and stay | This session   | Toast "Parked · Undo"; `z` undoes |
| `⇧B`    | Park for a while: the menu, open on "Park for"                              | This session   | See "Park for a while"            |
| `g b`   | Focus the first parked row                                                  | Getting around | Later, with the "N parked" line   |

- **Why `b`:** Gmail's snooze key, which is the nearest thing Gmail has to
  parking, and `b` is free in helm's table. `p` was the obvious letter, but
  phase 4 keeps it for "focus the latest pitch or plan", and a key on the open
  session that sometimes means park and sometimes means pitch would be a trap.
- **Why park moves on to the next session:** the user parks during triage, and
  in triage the next thing is always "what else wants me". This differs from
  `e`, which goes to the row below. After `e` on a finished session, the row
  below is what you were reading next to it. After `b`, it is the queue.
  Unparking stays put, because the user unparks a session in order to deal with
  it.
- **Undo:** the same toast and `z` that archive uses, so `z` reverts a park, or
  an unpark, made within the toast's 8 s.

**Touch and phone:**

- The session menu (`.` or the ⋯ in the pane head) and the row's context menu (a
  long press on a phone) both get **Park** / **Unpark**, next to Archive, with
  the `b` keycap where keycaps show. On a phone, parking from the open session
  goes to the next session for you, as the key does. Parking from a row's menu
  stays on the list.
- The pane head chip "Parked · Unpark" is the touch way back.
- No swipe in v1. helm has no swipe gestures anywhere yet, and a single one
  would have to be found by accident. If swipes come, left-swipe-to-park on a
  row is the natural one: Gmail's mobile swipe is snooze or archive.

## 4. How it meets the rest

- **Archive requests:** a session that asked to be archived can be parked. Its
  "Archive?" offer shows as usual when it is opened, and parking does not answer
  the request. Archiving clears the park.
- **Parents and children:** parking applies to one session only. Parking a
  parent does not hide its children's needs: a child's held permission still
  blocks real work, so it still shows in Needs you. The parent's folded "N
  waiting on you" line still counts the child. A parked child is dimmed under
  its parent like any parked row. Parking does not stop anything either, so a
  parked parent's children keep working.
- **Status dots:** the dots on a folded row's line show a parked child as a
  ring, as its own row would.
- **Overview:** nothing changes inside it. Its pitch, plan and question cards
  can be answered while parked, and answering unparks the session. The pane head
  chip says it is parked.
- **The bus and agents:** an agent is not told it is parked, and messages to it
  are delivered as usual. Parking is about the user's attention, not the agent's
  work. Showing "parked" in a parent's `list_sessions` would be cheap, but
  nothing needs it yet.
- **Sounds:** none for a parked session, except through the "something new"
  rule, which unparks the session first and then chimes as usual.

## 5. Storage

The model is archive's:

- **State:** a `parked INTEGER NOT NULL DEFAULT 0` column on `sessions`, added
  by the usual `ALTER TABLE` migration, exposed as `parked: boolean` on
  `SessionRecord`, and therefore on every page and device through the usual
  session updates.
- **History:** a `helm.parked` event, `{ parked, issuedBy, why }`, appended to
  the session's log at each change. `why` is `"user"`, `"replied"`, `"new"`,
  `"archived"` or `"time"`, and a park for a while carries `until`. The log
  stays append-only, and the transcript can show "Parked" / "Unparked: it needs
  you again" as a quiet system line, as it does "Archived".
- **Command:** `{ kind: "set-parked", sessionId, parked }`, validated in
  `protocol.ts`, handled in `host.ts` beside `set-read`. Like everything else,
  it reaches the host through `HostApi`.

## 6. v1 and later

**v1:**

- the `parked` column, the event and the `set-parked` command;
- the "something new" and "replied" unpark rules on the server;
- `waitsOnYou` and `waitingCount` leave parked sessions out, so Needs you, the
  tab and sounds follow;
- the sidebar: parked rows at the bottom of their group, dimmed, with a ring
  dot, and the "N parked" line;
- `n` over needs-you then unread, and `b` park-and-next or unpark, with undo;
- Park / Unpark in both menus, and the pane head chip.

**Later, only if wanted:**

- snooze to a time (built: "Park for a while");
- a "Parked (N)" fold per group;
- `g b`;
- a swipe;
- parked state shown to agents;
- oldest-first order for Needs you.

## 7. Implementation plan

Each step lands as its own PR, with `deno task check` and `deno task test`
green, and is tested against `test/fake-driver.ts`, never against a live
session.

1. **`n` walks unread too.** This step is client only and useful before parking
   exists.
   - A pure `nextQueue(needing, unread)` in `shortcuts.ts`, plus an
     `#unreadIds()` read from the sidebar's rows. The unread ids come from the
     same visible order, minus children with a parent in view.
   - The new label and notes. Update `docs/keyboard-shortcuts.md`'s row for `n`.
   - **Tests:** the queue order (needs before unread, sidebar order kept, the
     open one skipped, wrapping, empty), and the two notes for when nothing is
     left.
2. **Parked on the server.**
   - The column and migration, the `helm.parked` event, `set-parked` in
     `protocol.ts` and `host.ts`.
   - Archive clears the park.
   - The unpark rules: `#unparkFor` from the four "something new" sites, and
     from a user message or answer.
   - **Tests (host, fake driver):**
     - park and unpark round trip, with the event written each time;
     - a new held act unparks with `why: "new"`;
     - a turn ending with a question unparks;
     - a turn ending without one does not;
     - a user message unparks with `why: "replied"`;
     - archive clears the park;
     - the migration on an old database.
     - **Protocol:** `set-parked` validation.
3. **Parked in the page.**
   - `waitsOnYou` and `waitingCount` honour `parked`.
   - The sidebar places parked rows, dims them, adds `⏸` and ring dots, and
     shows the "N parked" line.
   - The unread queue leaves parked sessions out.
   - The pane head chip.
   - Park / Unpark in the session menu and the row menu.
   - **Tests:**
     - `attention_test`: parked is out of `waitsOnYou` and `waitingCount`;
     - a pure sort helper for parked rows at the bottom of a group;
     - menu items;
     - a headless screenshot of the sidebar with parked rows, attached to the
       PR.
4. **`b`.**
   - A table entry, a binding (park, then run `n`'s step; on a parked session,
     unpark and stay), and undo through the archive toast's path.
   - Keycaps in both menus.
   - The shortcuts doc gets a row.
   - **Tests:** match and completeness, which come free from the registry tests,
     and a pure "after park, where to" helper (the queue's next, else stay).

Steps 1 and 2 do not depend on each other and can run in parallel. Step 3 needs
step 2, and step 4 needs steps 1 and 3.

## Mockup

`/tmp/park-sidebar.png` (not committed) shows the sidebar in v1. Needs you holds
one amber row and ends in "1 parked". A project group ends with two dimmed
parked rows: `⏸ Usage panel copy` with an amber ring, and `⏸ Try
Gemini critic`
with a blue ring. The open session's pane head shows the "Parked · Unpark (b)"
chip.
