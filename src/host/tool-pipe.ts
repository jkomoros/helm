/**
 * The MCP server a Codex or Antigravity session is given, as a program the
 * provider runs over stdio. It is a pipe, not a server: it connects to helm's
 * loopback socket, sends one line with its session's key, then copies bytes both
 * ways until either side closes. helm speaks MCP itself, at the far end
 * (`tool-socket.ts`), so this file never changes with what helm offers.
 *
 * It imports nothing, so that it runs with `--no-config` and no network but helm's port.
 */

const port = Number(Deno.env.get("HELM_TOOLS_PORT"));
const key = Deno.env.get("HELM_TOOLS_KEY");
if (!port || !key) {
  console.error("helm tools: HELM_TOOLS_PORT and HELM_TOOLS_KEY are needed.");
  Deno.exit(2);
}

const socket = await Deno.connect({ hostname: "127.0.0.1", port });
const writer = socket.writable.getWriter();
await writer.write(new TextEncoder().encode(key + "\n"));
writer.releaseLock();

await Promise.race([
  Deno.stdin.readable.pipeTo(socket.writable).catch(() => {}),
  socket.readable.pipeTo(Deno.stdout.writable, { preventClose: true })
    .catch(() => {}),
]);
Deno.exit(0);
