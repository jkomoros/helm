/**
 * An HTML page an agent's message names by its absolute path (a preview, a
 * report), for the page to open in a tab or a side panel. Agents write such
 * pages to show the user something that moves; a path in inline code could
 * not be opened at all, and never from another device.
 *
 * helm serves the page and the files beside it at
 * `<prefix><session id><absolute path>`, so the page's relative links (its
 * css, js, images) resolve to the same route. What it serves, and from
 * where, is in `local-files.ts`; how, in `src/web/server.ts`.
 */

/** Where the page asks for a session's local file. */
export const LOCAL_FILES = "/local-files/";

/** An absolute path to an HTML file, alone: what a code span or link holds. */
const WHOLE = /^\/[^\s<>"'`]*\.html?$/i;

/**
 * Absolute paths to HTML files in running text, as `imagePathsIn` finds
 * images: starting the text or after a space or an opening bracket, ending
 * before a space, a closing bracket or a sentence's last mark.
 */
const IN_TEXT =
  /(?:^|(?<=[\s(\[]))\/[^\s<>"'`()\[\]]*\.html?(?=$|[\s.,;:!?)\]])/gi;

/**
 * Absolute paths to HTML files anywhere in a message's markdown source,
 * code spans and links included: what the host reads a message for.
 */
const IN_SOURCE = /(?<![\w./~:-])\/[^\s<>"'`()\[\]]*\.html?(?![\w-])/gi;

/** The text, trimmed, if it is an absolute path to an HTML file. */
export function wholeHtmlPath(text: string): string | undefined {
  const trimmed = text.trim();
  return WHOLE.test(trimmed) ? trimmed : undefined;
}

/** Every absolute path to an HTML file in running text, in order, once. */
export function htmlPathsIn(text: string): string[] {
  return [...new Set(text.match(IN_TEXT) ?? [])];
}

/** Every absolute path to an HTML file a message's source names. */
export function htmlPathsInSource(text: string): string[] {
  return [...new Set(text.match(IN_SOURCE) ?? [])];
}

/** Where the page asks for a local file, for one session. */
export function localFileHref(sessionId: string, path: string): string {
  return `${LOCAL_FILES}${encodeURIComponent(sessionId)}${
    path.split("/").map(encodeURIComponent).join("/")
  }`;
}

/**
 * The session and absolute path a request's path names, or undefined if it
 * is not a plain one: every segment present, none `.` or `..`, and none
 * hiding a slash or a NUL behind its encoding.
 */
export function parseLocalFileHref(
  pathname: string,
): { sessionId: string; path: string } | undefined {
  if (!pathname.startsWith(LOCAL_FILES)) return undefined;
  const [session, ...rest] = pathname.slice(LOCAL_FILES.length).split("/");
  if (!session || rest.length === 0) return undefined;
  try {
    const sessionId = decodeURIComponent(session);
    const segments = rest.map(decodeURIComponent);
    const plain = (segment: string) =>
      segment !== "" && segment !== "." && segment !== ".." &&
      !segment.includes("/") && !segment.includes("\\") &&
      !segment.includes("\0");
    if (!segments.every(plain)) return undefined;
    return { sessionId, path: `/${segments.join("/")}` };
  } catch {
    return undefined;
  }
}

/**
 * The kinds of file served beside a page, by extension: what a web page is
 * made of. Anything else in the directory (a `.env`, a key, source) is not
 * served, whatever the page asks for.
 */
const WEB_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  wasm: "application/wasm",
};

/** The content type a local file's name says it has, if helm serves it. */
export function webFileType(path: string): string | undefined {
  const base = path.split("/").at(-1)!;
  if (!base.includes(".")) return undefined;
  return WEB_TYPES[base.split(".").at(-1)!.toLowerCase()];
}
