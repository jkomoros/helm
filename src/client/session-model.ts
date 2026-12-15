/** Which model a session is on, as the page names it. */

import type { ModelDescription, SessionRecord } from "../host/types.ts";

/**
 * The offered model a session is on, if it is listed. The provider reports a
 * full model id; a choice made in helm may be the shorter name it lists that
 * model under.
 */
export function offeredModel(
  session: Pick<SessionRecord, "model">,
  models: ModelDescription[],
): ModelDescription | undefined {
  return models.find((model) => model.id === session.model) ??
    models.find((model) => model.resolved === session.model);
}

/**
 * The service and full model id in one name, such as `claude-opus-5-5`. Only
 * the service until the model is known.
 */
export function serviceAndModel(
  session: Pick<SessionRecord, "model" | "provider">,
  models: ModelDescription[],
): string {
  const id = offeredModel(session, models)?.resolved ?? session.model;
  if (!id) return session.provider;
  return id.startsWith(`${session.provider}-`)
    ? id
    : `${session.provider} ${id}`;
}
