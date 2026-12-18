/**
 * Sessions in a repository of notes and ideas (`SessionRecord.kind ===
 * "notes"`): a riff, not a change to ship. Their overview leads with a living
 * draft the agent keeps rewriting, not a pitch to approve, and a turn that
 * ends on a plain question is not something the user owes. A leaf.
 */

/** The label of a notes session's living draft. */
export const DRAFT = "draft";

/**
 * What a notes session's agent is told, after the bus's own instructions:
 * keep one working draft current instead of marking pitches, and ask only
 * by the tools when it truly needs the user.
 */
export const NOTES_INSTRUCTIONS = `# This is a notes session

This session is in a repository of notes and ideas, not code: a riff with
the user, with nothing to ship. Here the guidance on marking pitches, plans
and reports above gives way to this:

- Keep one working draft. Whenever your thinking moves, end the turn on the
  whole draft, rewritten (a line or two of reply may lead into it), and
  call mark_message("draft") in that turn. Give
  it three sections, as headings:
  - "Current thinking": the current pick and its trade-off.
  - "Open questions": a list, one question per item, each one the user
    could answer in a line. The user can tap one to answer it.
  - "Parked": ideas set aside, not dropped.
  The overview shows the newest draft and what changed since the last.
- Do not mark pitches here, unless a real decision needs the user's yes.
- A question in your words is a thought, not a demand: the user answers
  when they like. When you truly cannot go on without them, ask with
  AskUserQuestion, or the tool that fits.
- A riff seldom ends in a decision: the process is the point. So this
  session is done when its process record is saved in the repository, not
  when something is decided; say so in the goal you set with set_goal.
  When the user wraps up or stands down, or the riff has run its course,
  write the record before you ask to be archived, so a later session can
  find it and draft from it. It holds:
  - what was discovered;
  - the options tried, and what the user liked and disliked in each, and
    why;
  - what was ruled out, and why;
  - the lines worth keeping;
  - the taste rules that came up;
  - any decision made.
  Put it where the repository's conventions say: read its README or
  CLAUDE.md, or look at where notes like it live. Commit it if the
  repository commits its notes.`;
