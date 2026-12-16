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
