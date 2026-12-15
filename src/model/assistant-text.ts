// A compatible server can put a reasoning block or an echoed answer directly
// into the text channel. Only interpret tags at the start or on their own line.
const opening = "<think>";
const closing = "</think>";
const separator = /\r?\n<\/think>\r?\n/;

export function assistantTextStream(prefix = "") {
  let phase: "start" | "thinking" | "answer" | "body" | "echo" = "start";
  let pending = "";
  let shown = "";

  function push(delta: string): string {
    pending += delta;
    if (phase === "start") {
      const start = pending.trimStart();
      if (opening.startsWith(start) || closing.startsWith(start)) return "";
      if (start.startsWith(opening)) {
        phase = "thinking";
        pending = start.slice(opening.length);
      } else if (start.startsWith(closing)) {
        phase = "answer";
        pending = start.slice(closing.length);
      } else {
        phase = "body";
      }
    }
    if (phase === "thinking") {
      const end = pending.indexOf(closing);
      if (end < 0) {
        pending = pending.slice(1 - closing.length);
        return "";
      }
      pending = pending.slice(end + closing.length);
      phase = "answer";
    }
    if (phase === "answer") {
      pending = pending.trimStart();
      if (!pending) return "";
      phase = "body";
    }
    if (phase === "echo") return "";

    const match = separator.exec(pending);
    let end = pending.length;
    if (match) {
      phase = "echo";
      end = match.index;
    } else {
      // Hold only a suffix that could still complete a delimiter in the next chunk.
      const newline = pending.lastIndexOf("\n");
      if (newline >= 0 && (closing + "\r").startsWith(pending.slice(newline + 1))) {
        end = pending[newline - 1] === "\r" ? newline - 1 : newline;
      } else if (pending.endsWith("\r")) end--;
    }
    const ready = pending.slice(0, end);
    shown += ready;
    pending = pending.slice(end);
    return ready;
  }

  function finish(): string {
    if (phase === "thinking" || (phase === "start" && [opening, closing].includes(pending.trim()))) return "";
    if (phase === "echo" && shown.trim() === pending.replace(separator, "").trim()) return "";
    return pending;
  }

  // Rebuild the accepted prefix on each retry without emitting it a second time.
  if (prefix) push(prefix);
  return { push, finish };
}

export function visibleAssistantText(text: string) {
  const stream = assistantTextStream();
  return stream.push(text) + stream.finish();
}
