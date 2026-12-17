/**
 * Which attached files are images, for the host, which gives a provider that
 * takes images those, and serves them, and for the page, which shows them.
 */

/** Where the page asks for an attached image, by its `ref`. */
export const ATTACHED_IMAGES = "/attachments/";

/** The kinds of image a page is given back, by extension. Not SVG: a script. */
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/** The image type a file's name says it is, if it is one. */
export function imageType(name: string): string | undefined {
  if (!name.includes(".")) return undefined;
  return IMAGE_TYPES[name.split(".").at(-1)!.toLowerCase()];
}

/**
 * Where the page asks for an image an agent's message names by its path:
 * `<prefix><session id>?path=<absolute path>`. helm serves it only from the
 * directories that session works in (`local-images.ts`).
 */
export const LOCAL_IMAGES = "/local-images/";

/**
 * The kinds of local image a page shows. SVG too: it is only ever drawn by
 * an `<img>`, or opened under a policy that runs no script.
 */
const LOCAL_TYPES: Record<string, string> = {
  ...IMAGE_TYPES,
  svg: "image/svg+xml",
};

/** The image type a local file's name says it is, if it is one. */
export function localImageType(name: string): string | undefined {
  const base = name.split("/").at(-1)!;
  if (!base.includes(".")) return undefined;
  return LOCAL_TYPES[base.split(".").at(-1)!.toLowerCase()];
}

const EXTENSIONS = "png|jpe?g|gif|webp|svg";

/** An absolute path to an image, alone: what a code span or link may hold. */
const WHOLE = new RegExp(`^/[^\\s<>"'\`]*\\.(?:${EXTENSIONS})$`, "i");

/**
 * Absolute paths to images in running text. A path starts the text or
 * follows a space or an opening bracket, holds no space, and ends before a
 * space, a closing bracket or a sentence's last mark.
 */
const IN_TEXT = new RegExp(
  `(?:^|(?<=[\\s(\\[]))/[^\\s<>"'\`()\\[\\]]*\\.(?:${EXTENSIONS})(?=$|[\\s.,;:!?)\\]])`,
  "gi",
);

/** The text, trimmed, if it is an absolute path to an image. */
export function wholeImagePath(text: string): string | undefined {
  const trimmed = text.trim();
  return WHOLE.test(trimmed) ? trimmed : undefined;
}

/** Every absolute path to an image in running text, in order, once each. */
export function imagePathsIn(text: string): string[] {
  return [...new Set(text.match(IN_TEXT) ?? [])];
}

/** Where the page asks for a local image, for one session. */
export function localImageHref(sessionId: string, path: string): string {
  return `${LOCAL_IMAGES}${encodeURIComponent(sessionId)}?path=${
    encodeURIComponent(path)
  }`;
}
