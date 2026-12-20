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
