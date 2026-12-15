import { createHash } from "node:crypto";

/**
 * JSON with object keys sorted, so two values that are equal as data have one
 * spelling and therefore one digest.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const members = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${members.join(",")}}`;
}

/**
 * The identity of an act a provider asked permission for. An answer names this
 * digest, so it can only release the act the human was shown.
 */
export function actDigest(
  toolName: string,
  input: Record<string, unknown>,
): string {
  return createHash("sha256")
    .update(canonicalJson({ toolName, input }))
    .digest("hex");
}
