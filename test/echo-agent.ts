/**
 * A stand-in agent for the keeper's tests: each line of JSON on stdin comes
 * back on stdout as `{"echo": <it>}`; `{"say": n}` writes n lines at once.
 */
const decoder = new TextDecoder();
const encoder = new TextEncoder();
let buffer = "";
for await (const chunk of Deno.stdin.readable) {
  buffer += decoder.decode(chunk, { stream: true });
  let end;
  while ((end = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    const message = JSON.parse(line);
    const out = typeof message.say === "number"
      ? Array.from({ length: message.say }, (_, i) => ({ said: i }))
      : [{ echo: message }];
    for (const item of out) {
      await Deno.stdout.write(encoder.encode(JSON.stringify(item) + "\n"));
    }
  }
}
