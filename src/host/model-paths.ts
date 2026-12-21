/**
 * 3D model paths in an agent's messages (`docs/rich-views.md`, slice 5): a
 * message naming `/abs/out/part.stl` gets a View 3D control, which opens a
 * viewer of helm's own beside the session. Shared by the page, which finds
 * the paths, and the server, which serves the viewer and the files it reads.
 *
 * The viewer is a page of helm's own (one `<helm-model>`), served only to
 * helm's page, under a capability for the model's directory and session:
 * it reads that model and what it names beside it (a glTF's `.bin`, an
 * OBJ's materials, textures), models and textures only, inside the
 * session's directories.
 */

/** Where the page asks for the viewer of a model a message names. */
export const MODEL_VIEW = "/model-view/";
/** Where the viewer reads the model and the files beside it. */
export const MODEL_FILES = "/model-files/";

const EXTENSIONS = "stl|obj|ply|pcd|glb|gltf|3mf|gcode|gco";

/** An absolute path to a model, alone: what a code span or link holds. */
const WHOLE = new RegExp(`^/[^\\s<>"'\`]*\\.(?:${EXTENSIONS})$`, "i");

/** Absolute paths to models in running text, as `imagePathsIn` finds images. */
const IN_TEXT = new RegExp(
  `(?:^|(?<=[\\s(\\[]))/[^\\s<>"'\`()\\[\\]]*\\.(?:${EXTENSIONS})(?=$|[\\s,;:!?)\\]]|\\.(?:$|\\s))`,
  "gi",
);

/** The text, trimmed, if it is an absolute path to a model. */
export function wholeModelPath(text: string): string | undefined {
  const trimmed = text.trim();
  return WHOLE.test(trimmed) ? trimmed : undefined;
}

/** Every absolute path to a model in running text, in order, once each. */
export function modelPathsIn(text: string): string[] {
  return [...new Set(text.match(IN_TEXT) ?? [])];
}

/** The viewer of one session's model. */
export function modelViewHref(sessionId: string, path: string): string {
  return `${MODEL_VIEW}${encodeURIComponent(sessionId)}?path=${
    encodeURIComponent(path)
  }`;
}

/** The directory a model is in: what its viewer's capability covers. */
export function modelDirectory(path: string): string {
  const at = path.lastIndexOf("/");
  return at <= 0 ? "/" : path.slice(0, at);
}
