/**
 * The sidebar's context menus: what each offers for a session or a sub-agent,
 * and where a menu goes on screen. Kept apart from the element that shows
 * them (`context-menu.ts`), so it can be tested without a page.
 */

import type {
  KeepAwakeStatus,
  MachineDescription,
  ModelDescription,
  ProviderDescription,
  ProviderId,
  SessionRecord,
} from "../host/types.ts";
import { offeredModel } from "./session-model.ts";
import { choiceLabel, isTopTier } from "../shared/top-tier.ts";
import { modelTier, tierClass } from "./identity-colors.ts";
import { everyNode, type RailNode } from "./subagents.ts";
import { reserveHeading, splitReserve } from "./reserve.ts";
import type { AnyShortcutId } from "./shortcuts.ts";
import { PARK_FOR } from "../shared/park-time.ts";

export type MenuItem =
  | {
    kind: "action";
    label: string;
    run: () => void;
    /** Shown as a radio choice, ticked when true. */
    checked?: boolean;
    disabled?: boolean;
    title?: string;
    /** Greyed: a reserve account, there when asked for. */
    muted?: boolean;
    /** Classes for its label: a profile's or a model tier's colour. */
    tone?: string;
    /** The key that does the same, shown as a keycap at the right. */
    shortcut?: AnyShortcutId;
  }
  | {
    kind: "submenu";
    label: string;
    items: MenuItem[];
    muted?: boolean;
    /** The key that opens the menu on this submenu, shown at the right. */
    shortcut?: AnyShortcutId;
  }
  /** A label over the items that follow, not itself a choice. */
  | { kind: "heading"; label: string }
  | { kind: "separator" };

/** What a session's menu does: each is a command or a view the page has. */
export interface SessionActions {
  open(): void;
  /** Left out in the Mac app, which keeps helm to one window. */
  openInTab?(): void;
  rename(): void;
  interrupt(): void;
  /** Asks for words, then stops its turn and gives it them as the user's. */
  interruptWith(): void;
  /** Takes a session another one started over as the user's own. */
  detach?(): void;
  setMode(mode: string): void;
  setModel(model: string): void;
  move(provider: ProviderId, profile: string): void;
  /** Asks where to move it, and moves its agent to work there. */
  moveDirectory(): void;
  /** Lists it under this group, or with null under its own repository. */
  setGroup(group: string | null): void;
  /** Asks for a directory to list it under. */
  chooseGroup(): void;
  copy(text: string, what: string): void;
  feedback(): void;
  /** Saves where and how it works as a template, under a name asked for. */
  saveAsTemplate(): void;
  /** Writes how it works back over the template it was started from. */
  updateTemplate(): void;
  archive(archived: boolean): void;
  /**
   * Parks it ("not now"), for `minutes` if given, else until something new;
   * or unparks it. See docs/parking.md.
   */
  park(parked: boolean, minutes?: number): void;
  /** Keeps it from other sessions, or lets them find it again. */
  setPrivate(isPrivate: boolean): void;
  /** Lets it run commands on a linked machine, or no longer. */
  setMachine(machine: string, allowed: boolean): void;
  /** Lets it use helm's browser, or no longer. */
  setBrowser(allowed: boolean): void;
  /** Clears these sub-agents from the sidebar. */
  clearSubagents(ids: string[]): void;
  /** Shows or hides the cleared sub-agents under the row. */
  showCleared(show: boolean): void;
  /** Marks it read, unread, or its question done. */
  setRead(state: "read" | "unread" | "done"): void;
  /**
   * Says its repository holds notes and ideas (true) or code: for all of
   * that repository's sessions.
   */
  setNotes?(notes: boolean): void;
  /** Says what kind of session it is: code, notes or a question. */
  setKind?(kind: "code" | "notes" | "question"): void;
}

export interface SessionMenuContext {
  /** It is the session open beside the sidebar. */
  current: boolean;
  /**
   * Its row shows it as unread. Left out, as the host says, unless it is
   * the session open, which is read as it is shown.
   */
  unread?: boolean;
  providers: ProviderDescription[];
  /** The models offered for its profile, once known. */
  models: ModelDescription[];
  /** Patterns for the top-tier models, when the config sets them. */
  topTierModels?: string[];
  profileLabel(profile: string): string;
  /** The class that colours a profile's name; left out, none. */
  profileTone?(profile: string): string;
  /** Its sub-agents as the sidebar shows them now. */
  rail: RailNode[];
  /** How many cleared sub-agents are left out of `rail`. */
  hiddenSubagents: number;
  /** Whether cleared sub-agents are being shown. */
  showingCleared: boolean;
  /** A move of it is under way. */
  moving: boolean;
  /** The groups the sidebar shows now, by their directories. */
  groups: string[];
  /** The other Macs linked to helm; left out when none. */
  machines?: MachineDescription[];
  /** Whether this helm has a browser to let a session use. */
  browser?: boolean;
  /** Where another Mac reaches helm, for the line that links one. */
  home?: string;
  /** The saved template it was started from, by name, while it exists. */
  template?: string;
  actions: SessionActions;
}

const separator: MenuItem = { kind: "separator" };

/** Drops separators at either end and doubled ones. */
function tidy(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const item of items) {
    if (item.kind === "separator") {
      if (out.length === 0 || out.at(-1)!.kind === "separator") continue;
    }
    out.push(item);
  }
  while (out.at(-1)?.kind === "separator") out.pop();
  return out;
}

/**
 * Mark as read or unread, as its row shows it now; and for a question it
 * asked, done, which clears it without an answer.
 */
function readItems(
  session: SessionRecord,
  unread: boolean,
  actions: SessionActions,
  key: (id: AnyShortcutId) => { shortcut?: AnyShortcutId },
  action: (
    label: string,
    run: () => void,
    extra?: Partial<Extract<MenuItem, { kind: "action" }>>,
  ) => MenuItem,
): MenuItem[] {
  if (session.role === "claims" || session.archived) return [];
  return [
    unread
      ? action(
        "Mark as read",
        () => actions.setRead("read"),
        key("toggle-unread"),
      )
      : action("Mark as unread", () => actions.setRead("unread"), {
        title: "Show it as new until it is opened again.",
        ...key("toggle-unread"),
      }),
    ...(session.asks
      ? [
        action("Mark as done", () => actions.setRead("done"), {
          title: "Clear its question without answering it.",
          ...key("mark-done"),
        }),
      ]
      : []),
  ];
}

/** Everything helm can do with a session, as its sidebar row offers it. */
export function sessionMenu(
  session: SessionRecord,
  context: SessionMenuContext,
): MenuItem[] {
  const { actions } = context;
  const orchestrator = session.role === "orchestrator";
  // A session helm runs for its claims keeps the account, model, mode and
  // directory helm gave it, and uses no machine: the server refuses those.
  const claims = session.role === "claims";
  const active = session.status === "working" || session.status === "waiting";
  const provider = context.providers.find((each) =>
    each.id === session.provider
  );
  const action = (
    label: string,
    run: () => void,
    extra: Partial<Extract<MenuItem, { kind: "action" }>> = {},
  ): MenuItem => ({ kind: "action", label, run, ...extra });
  // The keys act on the open session only, so only its menu shows them.
  const key = (id: AnyShortcutId) => context.current ? { shortcut: id } : {};

  const modes = provider?.modes ?? [];
  const modeItems: MenuItem[] = modes.map((mode) =>
    action(mode.label, () => actions.setMode(mode.id), {
      checked: mode.id === session.mode,
      title: mode.description,
    })
  );
  if (modes.length > 0 && !modes.some((mode) => mode.id === session.mode)) {
    modeItems.push(
      action(session.mode, () => {}, { checked: true, disabled: true }),
    );
  }

  const current = offeredModel(session, context.models);
  const model = (each: ModelDescription) =>
    action(
      choiceLabel(
        each.label,
        isTopTier(each.id, context.models, context.topTierModels),
      ),
      () => actions.setModel(each.id),
      {
        checked: each === current,
        title: each.description,
        tone: tierClass(
          modelTier(each.id, context.models, context.topTierModels),
        ),
      },
    );
  const secondary = context.models.filter((each) => each.secondary);
  const modelItems: MenuItem[] = [
    ...context.models.filter((each) => !each.secondary).map(model),
    ...(secondary.length > 0
      ? [{ kind: "heading", label: "More models" } as MenuItem]
      : []),
    ...secondary.map(model),
  ];

  // The orchestrator always runs on Claude, so it moves between Claude's
  // profiles only.
  const places = context.providers
    .filter((each) => !orchestrator || each.id === session.provider)
    .map((each) => ({
      provider: each,
      ...splitReserve(
        each.profiles.filter((profile) =>
          each.id !== session.provider || profile !== session.profile
        ),
        (profile) => each.reserveProfiles?.includes(profile) ?? false,
      ),
    }));
  const moveTo = (provider: ProviderId, profile: string, muted = false) =>
    action(
      context.profileLabel(profile),
      () => actions.move(provider, profile),
      {
        disabled: context.moving,
        ...(muted ? { muted } : {}),
        tone: context.profileTone?.(profile) ?? "",
      },
    );
  // Reserve accounts act as if they were not there, behind one muted line at
  // the foot.
  const listing = places.filter((place) => place.everyday.length > 0);
  const reserving = places.filter((place) => place.reserve.length > 0);
  const reserveCount = reserving.reduce(
    (sum, place) => sum + place.reserve.length,
    0,
  );
  const moveItems: MenuItem[] = [
    ...listing.flatMap((place) => [
      ...(listing.length > 1 || place.provider.id !== session.provider
        ? [{ kind: "heading", label: place.provider.label } as MenuItem]
        : []),
      ...place.everyday.map((profile) => moveTo(place.provider.id, profile)),
    ]),
    ...(reserveCount > 0
      ? [
        ...(listing.length > 0 ? [separator] : []),
        {
          kind: "submenu",
          label: reserveHeading(reserveCount),
          muted: true,
          items: reserving.flatMap((place) => [
            ...(reserving.length > 1 || place.provider.id !== session.provider
              ? [{ kind: "heading", label: place.provider.label } as MenuItem]
              : []),
            ...place.reserve.map((profile) =>
              moveTo(place.provider.id, profile, true)
            ),
          ]),
        } as MenuItem,
      ]
      : []),
  ];

  // Where it is listed, which changes nothing about where it works.
  const groupItems: MenuItem[] = [
    ...context.groups
      .filter((group) => group !== session.repoRoot)
      .map((group) =>
        action(lastPart(group), () => actions.setGroup(group), {
          checked: session.group === group,
          title: group,
        })
      ),
    action("Other directory…", actions.chooseGroup),
    separator,
    action("Its own directory", () => actions.setGroup(null), {
      checked: session.group === session.repoRoot,
      title: session.repoRoot,
    }),
    ...(actions.setNotes && !claims
      ? [
        separator,
        action(
          `${lastPart(session.repoRoot)} is a notes repo`,
          () => actions.setNotes!(session.kind !== "notes"),
          {
            checked: session.kind === "notes",
            title: session.kind === "notes"
              ? `Treat ${session.repoRoot} as code again: its sessions are ` +
                "listed by state and show pull requests and CI."
              : `${session.repoRoot} holds notes and ideas, not code: its ` +
                "sessions are listed under Ideas, start with no worktree, " +
                "and show no pull requests or CI.",
          },
        ),
      ]
      : []),
  ];
  // What kind of session it is, over its repository's (`kinds.ts`).
  const kindItems: MenuItem[] = ([
    ["code", "Code", "A change to ship: pitches, pull requests and CI."],
    ["notes", "Notes", "A riff on ideas: a living draft, no pull requests."],
    [
      "question",
      "Question",
      "A conversation: its answer is shown in full to read and reply to, " +
      "and it is not archived when answered.",
    ],
  ] as const).map(([kind, label, title]) =>
    action(label, () => actions.setKind!(kind), {
      checked: (session.kind ?? "code") === kind,
      title,
    })
  );
  const given = session.machines ?? [];
  const machineItems: MenuItem[] = (context.machines ?? []).map(
    ({ name, connected, note }) => {
      const allowed = given.includes(name);
      const noted = note ? `${note}\n\n` : "";
      return action(
        connected ? name : `${name} (not connected)`,
        () => actions.setMachine(name, !allowed),
        {
          checked: allowed,
          disabled: !allowed && session.sandbox,
          title: noted +
            (session.sandbox
              ? "A sandboxed session cannot use another machine."
              : allowed
              ? "Takes it back, and stops what this session is running there."
              : "Lets this session run commands there, as its permission mode " +
                "allows."),
        },
      );
    },
  );

  // Another Mac reaches helm at its tailnet address only, which is HTTPS.
  const home = context.home;
  if (home?.startsWith("https://")) {
    machineItems.push(
      separator,
      action(
        "Copy the line that links a Mac",
        () =>
          actions.copy(`curl -fsSL ${home}/join | bash`, "the line to paste"),
        {
          title: "Paste it into Terminal on that Mac, once it is signed in " +
            "to your tailnet. It does the rest.",
        },
      ),
    );
  }

  const finished = everyNode(context.rail)
    .filter((node) => node.agent.state !== "running" && !node.cleared)
    .map((node) => node.agent.id);

  return tidy([
    ...(context.current ? [] : [action("Open", actions.open)]),
    ...(actions.openInTab
      ? [action("Open in new tab", actions.openInTab)]
      : []),
    separator,
    ...readItems(
      session,
      context.unread ?? (session.unread && !context.current),
      actions,
      key,
      action,
    ),
    separator,
    action("Rename", actions.rename, key("rename")),
    ...(active
      ? [
        action("Stop", actions.interrupt, {
          title: "Interrupt the turn",
          ...key("stop"),
        }),
        action("Interrupt with message…", actions.interruptWith, {
          title: "Stop the turn now, then give it your message",
        }),
      ]
      : []),
    ...(session.parentId && actions.detach
      ? [
        action("Make it a session of your own", actions.detach, {
          title: "It stops answering to the session that started it, " +
            "which is told. It is not stopped.",
        }),
      ]
      : []),
    ...(modeItems.length > 0 && !claims
      ? [
        {
          kind: "submenu",
          label: "Permission mode",
          items: modeItems,
        } as const,
      ]
      : []),
    ...(modelItems.length > 0 && !claims
      ? [{ kind: "submenu", label: "Model", items: modelItems } as const]
      : []),
    ...(moveItems.length > 0 && !claims
      ? [
        {
          kind: "submenu",
          label: "Move to account",
          items: moveItems,
          ...key("move"),
        } as const,
      ]
      : []),
    // The orchestrator works on helm's own checkout.
    ...(orchestrator || claims ? [] : [
      action("Move to directory…", actions.moveDirectory, {
        disabled: context.moving,
        title: "Its agent works in another directory from its next message.",
      }),
    ]),
    { kind: "submenu", label: "Show under", items: groupItems },
    ...(actions.setKind && !orchestrator && !claims
      ? [{ kind: "submenu", label: "Kind", items: kindItems } as MenuItem]
      : []),
    ...(context.browser && provider?.usesMachines && !claims
      ? [
        action(
          (session.browserSites
            ? `May use the browser on ${sitesLabel(session.browserSites)}`
            : "May use the browser") +
            (session.browser === "holding" ? " (using it now)" : ""),
          () => actions.setBrowser(!session.browser),
          {
            checked: session.browser !== undefined,
            disabled: !session.browser && session.sandbox,
            title: session.browser
              ? (session.browserSites
                ? `It asked for ${session.browserSites.join(", ")}. `
                : "") +
                "Takes it back: this session can no longer act in helm's " +
                "browser."
              : session.sandbox
              ? "A sandboxed session cannot use the browser."
              : "Lets this session act in helm's browser, as you on any " +
                "site you are signed in to there, as its permission mode " +
                "allows.",
          },
        ),
      ]
      : []),
    ...(machineItems.length > 0 && provider?.usesMachines && !claims
      ? [
        {
          kind: "submenu",
          label: "Machines it may use",
          items: machineItems,
        } as const,
      ]
      : []),
    separator,
    ...(finished.length > 0
      ? [
        action(
          "Clear finished sub-agents",
          () => actions.clearSubagents(finished),
          { title: "Hide them from the sidebar. Their work stays on record." },
        ),
      ]
      : []),
    ...(context.hiddenSubagents > 0 || context.showingCleared
      ? [
        action(
          context.showingCleared
            ? "Hide cleared sub-agents"
            : `Show cleared sub-agents (${context.hiddenSubagents})`,
          () => actions.showCleared(!context.showingCleared),
        ),
      ]
      : []),
    separator,
    action("Copy session ID", () => actions.copy(session.id, "the session ID")),
    action(
      "Copy working directory",
      () => actions.copy(session.cwd, "the working directory"),
      { title: session.cwd },
    ),
    separator,
    ...(orchestrator || claims ? [] : [
      action("Save as template…", actions.saveAsTemplate, {
        title: "Its directory, agent, profile, model, permissions and " +
          "system prompt, to start new sessions like it.",
      }),
      ...(context.template
        ? [
          action(
            `Update “${context.template}” from this session…`,
            actions.updateTemplate,
            {
              title: "The template it was started from takes this " +
                "session's directory, agent, account, model, permissions " +
                "and system prompt.",
            },
          ),
        ]
        : []),
      action(
        "Feedback about this session…",
        actions.feedback,
        key("feedback"),
      ),
    ]),
    ...(session.archived || claims ? [] : [
      action(
        session.parked ? "Unpark" : "Park until something new",
        () => actions.park(!session.parked),
        {
          title: session.parked
            ? "Put it back in Needs you and the next key."
            : "Not now: keep it, dimmed, out of Needs you and the next key " +
              "until something new needs you.",
          ...key("park"),
        },
      ),
      {
        kind: "submenu",
        label: "Park for",
        items: PARK_FOR.map(({ label, minutes }) =>
          action(label, () => actions.park(true, minutes), {
            title: "Not now: out of Needs you and the next key until then, " +
              "or until something new needs you. The agent is not told.",
          })
        ),
        ...key("park-for"),
      } as const,
    ]),
    ...(claims ? [] : [
      action(
        session.private ? "Let other sessions find it" : "Keep private",
        () => actions.setPrivate(!session.private),
        {
          title: session.private
            ? "Other sessions can list it, read it and message it again."
            : "No other session can find it, read it or message it, or " +
              "what it started, except to answer a message it sent. Its " +
              "own parent and children still reach it.",
        },
      ),
    ]),
    // The helm orchestrator stays for the next feedback: never archived.
    ...(session.role === "orchestrator" && !session.archived ? [] : [
      action(
        session.archived ? "Unarchive" : "Archive",
        () => actions.archive(!session.archived),
        key("archive"),
      ),
    ]),
  ]);
}

/** The last part of a path, as the sidebar names a group. */
export function lastPart(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

export interface SubagentActions {
  /** Stops it, leaving its session's turn running. */
  stop?: () => void;
  /** Makes it a session of its own. */
  promote?: () => void;
  /** Opens the session it was made into. */
  openSession?: (id: string) => void;
  open(): void;
  copy(text: string, what: string): void;
  /** Clears these from the sidebar, or with false puts them back. */
  clear(ids: string[], cleared: boolean): void;
}

/**
 * What a sub-agent's row offers. `above` is the chain of sub-agents over it,
 * nearest last, for putting back one that was cleared with them.
 */
export function subagentMenu(
  node: RailNode,
  above: RailNode[],
  actions: SubagentActions,
): MenuItem[] {
  const { agent } = node;
  const items: MenuItem[] = [
    { kind: "action", label: "Open transcript", run: actions.open },
  ];
  if (agent.promotedTo && actions.openSession) {
    const id = agent.promotedTo;
    items.push({
      kind: "action",
      label: "Open its session",
      run: () => actions.openSession!(id),
    });
  } else {
    if (agent.state === "running" && actions.stop) {
      items.push({
        kind: "action",
        label: "Stop",
        run: actions.stop,
        title: "Stops this sub-agent; its session goes on.",
      });
    }
    if (actions.promote) {
      items.push({
        kind: "action",
        label: "Make it a session",
        run: actions.promote,
        title: "A top-level session you talk to directly.",
      });
    }
  }
  items.push(separator);
  if (node.cleared) {
    // Cleared with the sub-agents over it, it comes back with them.
    const ids = [agent, ...above.map((each) => each.agent)]
      .filter((each) => each.cleared).map((each) => each.id);
    items.push({
      kind: "action",
      label: "Show in sidebar",
      run: () => actions.clear(ids, false),
    });
  } else if (agent.state !== "running") {
    items.push({
      kind: "action",
      label: "Clear from sidebar",
      run: () => actions.clear([agent.id], true),
      title: "Its work stays on record, and in the transcript.",
    });
  }
  items.push(
    separator,
    {
      kind: "action",
      label: "Copy description",
      run: () => actions.copy(agent.description, "the description"),
    },
    {
      kind: "action",
      label: "Copy ID",
      run: () => actions.copy(agent.id, "the sub-agent ID"),
    },
  );
  return tidy(items);
}

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** The space a menu keeps from the edge of the window. */
export const EDGE = 4;

/** Where one axis of a menu starts: after `start`, else before `end`. */
function along(
  start: number,
  end: number,
  length: number,
  room: number,
): number {
  if (start + length <= room - EDGE) return start;
  if (end - length >= EDGE) return end - length;
  // Fits neither way: as far as it fits, else at the edge it starts from.
  return Math.max(EDGE, room - EDGE - length);
}

/**
 * Where a menu opened at a point goes: below and right of it, flipped to the
 * other side where it would run off the window, and never off it.
 */
export function placeMenu(at: Point, size: Size, window: Size): Point {
  return {
    x: along(at.x, at.x, size.width, window.width),
    y: along(at.y, at.y, size.height, window.height),
  };
}

/**
 * Where a submenu goes beside the item that opened it: to its right, else
 * its left, level with it, and never off the window.
 */
export function placeSubmenu(
  item: { left: number; right: number; top: number; bottom: number },
  size: Size,
  window: Size,
): Point {
  return {
    x: along(item.right - 2, item.left + 2, size.width, window.width),
    // Its first item level with the one that opened it.
    y: along(item.top - EDGE, item.bottom + EDGE, size.height, window.height),
  };
}

/**
 * Where a menu opened from a button goes: under it, right edges level, else
 * over it or further along, and never off the window.
 */
export function placeUnder(
  button: { left: number; right: number; top: number; bottom: number },
  size: Size,
  window: Size,
): Point {
  const x = button.right - size.width;
  return {
    x: x >= EDGE ? Math.min(x, window.width - EDGE - size.width) : along(
      button.left,
      button.right,
      size.width,
      window.width,
    ),
    y: along(button.bottom + 2, button.top - 2, size.height, window.height),
  };
}

/** What the sidebar header's "⋯" menu does, and the state it shows. */
export interface HeaderMenuContext {
  /** How many things in Claims wait for the user to decide. */
  claimsWaiting: number;
  /** Whether a chime plays when a session finishes or needs the user. */
  sounds: boolean;
  openClaims(): void;
  /** Opens the dashboard (`#/dashboard`): needs you, working, quota. */
  openDashboard?: () => void;
  /** Opens the Dreams page: the backlog spare quota is spent on. */
  openDreams?: () => void;
  /** Opens the Allowed commands page: the user's allow rules. */
  openAllowed?: () => void;
  /** Opens helm's browser, on a helm that has one. */
  openBrowser?: () => void;
  /** How many agents' proposals in Dreams wait for the user's Accept. */
  dreamsProposed?: number;
  toggleSounds(): void;
  /** Copies the address of what is open, to open it elsewhere. */
  copyLink(): void;
  /** Present when the page has a window of its own, without a browser's. */
  openInBrowser?: () => void;
  /** Opens the list of keyboard shortcuts. */
  showShortcuts(): void;
  /** Opens the sheet that names this helm, gives it a mark and a colour. */
  nameHelm?(): void;
  /** This helm has a name, mark or colour already. */
  named?: boolean;
  /** Whether the user's demo quiet holds now (docs/quiet.md). */
  quiet?: boolean;
  /** Opens the sheet a demo's quiet starts from, or ends it. */
  toggleQuiet?: () => void;
  /** A quick pass is on (quick-pass.ts). */
  quickPass?: boolean;
  toggleQuickPass?: () => void;
  /** Keep awake, on a helm that can hold the Mac awake. */
  keepAwake?: KeepAwakeStatus;
  /** Turns keep awake on or off. */
  toggleKeepAwake?: () => void;
  /** Opens the Running panel: what is at work, and stopping it. */
  openRunning?: () => void;
  /** How many sessions have a turn running now. */
  running?: number;
  /** Opens Quota spend (24h): what spent each provider's quota (docs/spend.md). */
  openSpend?: () => void;
  /** Opens the Status light key, on a helm whose indicator has one. */
  openIndicatorKey?: () => void;
  /** Runs the idle sweep now (docs/idle-sweep.md), where it is on. */
  tidy?: () => void;
  /** A sweep is running. */
  tidying?: boolean;
  /**
   * Restart helm: the update banner then offers a restart onto the code
   * that runs now, when idle or now.
   */
  restartHelm?: () => void;
}

/**
 * The sidebar header's overflow menu: what is used now and then, so the
 * header keeps to one row however much is added here.
 */
export function headerMenu(context: HeaderMenuContext): MenuItem[] {
  const waiting = context.claimsWaiting;
  return [
    ...(context.openDashboard
      ? [{
        kind: "action" as const,
        label: "Dashboard",
        title: "What needs you, what is working, and quota",
        run: context.openDashboard,
        shortcut: "go-dashboard" as const,
      }]
      : []),
    ...(context.openRunning
      ? [{
        kind: "action" as const,
        label: context.running ? `Running (${context.running})` : "Running",
        title: "See what every session is running, and stop it",
        run: context.openRunning,
        shortcut: "go-running" as const,
      }]
      : []),
    ...(context.openSpend
      ? [{
        kind: "action" as const,
        label: "Quota spend (24h)",
        title: "Which sessions spent each provider's quota in the last day",
        run: context.openSpend,
      }]
      : []),
    ...(context.tidy
      ? [{
        kind: "action" as const,
        label: context.tidying
          ? "Tidying idle sessions…"
          : "Tidy idle sessions",
        title: "Look at sessions idle for a day or more now: archive what is " +
          "done, nudge what can finish, and ask you about the rest",
        run: context.tidy,
      }]
      : []),
    {
      kind: "action",
      label: waiting > 0 ? `Claims (${waiting} waiting)` : "Claims",
      title: "What helm takes you to have said about how agents should work",
      run: context.openClaims,
      shortcut: "go-claims",
    },
    ...(context.openDreams
      ? [{
        kind: "action" as const,
        label: context.dreamsProposed
          ? `Dreams (${context.dreamsProposed} proposed)`
          : "Dreams",
        title: "Work worth doing with quota that would go unused at a reset",
        run: context.openDreams,
      }]
      : []),
    ...(context.openBrowser
      ? [{
        kind: "action" as const,
        label: "Browser",
        title:
          "helm's own Chrome: sign in to sites here for the sessions you " +
          "let use it",
        run: context.openBrowser,
      }]
      : []),
    ...(context.openAllowed
      ? [{
        kind: "action" as const,
        label: "Allowed commands",
        title:
          "Shell commands Codex and Antigravity sessions run without asking",
        run: context.openAllowed,
      }]
      : []),
    separator,
    {
      kind: "action",
      label: "Sounds",
      checked: context.sounds,
      title: context.sounds
        ? "A chime when a session finishes or needs you, unless you are watching it"
        : "No chime when a session finishes or needs you",
      run: context.toggleSounds,
      shortcut: "sounds",
    },
    ...(context.toggleQuiet
      ? [{
        kind: "action" as const,
        label: context.quiet ? "End quiet" : "Quiet for a demo…",
        title: context.quiet
          ? "Let helm and its agents carry on as usual"
          : "No chimes, updates, tests or builds until a time you pick",
        run: context.toggleQuiet,
      }]
      : []),
    ...(context.toggleQuickPass
      ? [{
        kind: "action" as const,
        label: context.quickPass ? "End quick pass…" : "Quick pass…",
        title: context.quickPass
          ? "End the pass early"
          : "A few timed minutes on Needs you, one answer each, nothing new",
        run: context.toggleQuickPass,
        shortcut: "quick-pass" as const,
      }]
      : []),
    ...(context.keepAwake && context.toggleKeepAwake
      ? [{
        kind: "action" as const,
        label: "Keep Mac awake",
        checked: context.keepAwake.on,
        title: context.keepAwake.on
          ? `While agents work on good power, the Mac does not sleep. ${context.keepAwake.line}`
          : "The Mac sleeps as usual while agents work",
        run: context.toggleKeepAwake,
      }]
      : []),
    ...(context.nameHelm
      ? [{
        kind: "action" as const,
        label: context.named ? "Rename this helm…" : "Name this helm…",
        title:
          "A name, mark and colour, to tell this helm from your others at a glance",
        run: context.nameHelm,
      }]
      : []),
    ...(context.openIndicatorKey
      ? [{
        kind: "action" as const,
        label: "Status light key",
        title: "What each colour and pattern of your status light means",
        run: context.openIndicatorKey,
      }]
      : []),
    {
      kind: "action",
      label: "Keyboard shortcuts",
      run: context.showShortcuts,
      shortcut: "help",
    },
    separator,
    {
      kind: "action",
      label: "Copy link",
      title: "The address of what is open here, to open it on another device",
      run: context.copyLink,
    },
    ...(context.openInBrowser
      ? [{
        kind: "action" as const,
        label: "Open in browser",
        title: "Open what is open here in the system's browser",
        run: context.openInBrowser,
      }]
      : []),
    ...(context.restartHelm
      ? [separator, {
        kind: "action" as const,
        label: "Restart helm…",
        title: "Restart helm's server on the code it runs now, to apply a " +
          "changed config: when no session is mid-turn, or now",
        run: context.restartHelm,
      }]
      : []),
  ];
}

/** A session's sites, short enough for a menu's line. */
function sitesLabel(sites: readonly string[]): string {
  return sites.length > 2
    ? `${sites[0]} and ${sites.length - 1} more`
    : sites.join(" and ");
}
