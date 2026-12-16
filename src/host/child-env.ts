/**
 * The environment a provider's process starts from: helm's own, less what
 * must not reach a session of any provider.
 */

/**
 * Claude Code's session variables, which helm has when a Claude session
 * started it, would make a `claude` the agent runs believe it is nested or
 * name a profile helm did not choose. The two Anthropic credential variables
 * would let it run on an API key rather than the profile's login.
 * `XPC_SERVICE_NAME` is how helm knows launchd will restart it: a helm an
 * agent starts to try a change must not believe that of itself.
 */
const STRIPPED = [
  /^CLAUDECODE$/,
  /^CLAUDE_CODE_/,
  /^CLAUDE_PID$/,
  /^CLAUDE_EFFORT$/,
  /^CLAUDE_CONFIG_DIR$/,
  /^CLAUDE_KEEP_ALIVE$/,
  /^AI_AGENT$/,
  /^XPC_SERVICE_NAME$/,
  /^ANTHROPIC_API_KEY$/,
  /^ANTHROPIC_AUTH_TOKEN$/,
];

/** `also`: the variables a provider's own sessions must not see. */
export function childEnv(
  base: Record<string, string>,
  also: RegExp[] = [],
): Record<string, string> {
  const stripped = [...STRIPPED, ...also];
  return Object.fromEntries(
    Object.entries(base).filter(([name]) =>
      !stripped.some((pattern) => pattern.test(name))
    ),
  );
}
