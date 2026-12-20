/**
 * Words shared by the page and the API for a change to helm.config.json an
 * agent proposed (`propose_config_change`; src/host/config-change.ts).
 */

/** What Decline tells the agent, as the user's words. */
export const DECLINED_CONFIG_TEXT =
  "Declined: don't change helm.config.json. Don't edit the file or hand me " +
  "a script for it.";

/** What the card says of when helm restarts after Apply. */
export const CONFIG_RESTART_NOTE =
  "Apply restarts helm to load it, once no session is mid-turn.";

/** One edit: set `path` to `value`, or remove it. */
export interface ConfigEdit {
  /**
   * Where, into the config's JSON: keys by dots, array indexes and keys
   * with dots or slashes in brackets (`browser.enabled`,
   * `repos["~/Code/app"].kind`, `allowedLogins[0]`).
   */
  path: string;
  /** The new value. Left out with `remove`. */
  value?: unknown;
  /** Removes the key (or array element) instead. */
  remove?: true;
}

/** One changed key, as the card shows it: JSON before and after. */
export interface ConfigDiffRow {
  path: string;
  /** Left out: the key was not there. */
  before?: string;
  /** Left out: the key is removed. */
  after?: string;
}

/**
 * What the card carries (`ApprovalAsk.config`): the edits as proposed, the
 * diff they made against the config when proposed, and a warning for each
 * key that loosens what agents may do or who can reach helm.
 */
export interface ConfigAsk {
  /**
   * This proposal, as Apply names it: a newer one replaces it, and Apply of
   * a card the user saw before then is refused.
   */
  id: string;
  edits: ConfigEdit[];
  diff: ConfigDiffRow[];
  warnings: string[];
}
