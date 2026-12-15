import assert from "node:assert/strict";
import test from "node:test";
import { assistantTextStream, visibleAssistantText } from "../../src/model/assistant-text.js";

test("assistant deltas and final text agree across reasoning delimiters and literal markup", () => {
  for (const [pieces, expected] of [
    [["Ready", "\n</thi", "nk>\n\nRe", "ady"], "Ready"],
    [["<think>scratch</think>Ready", "\n</think>\nReady"], "Ready"],
    [["</thi", "nk>\nDone"], "Done"],
    [["Intro\n<em>OK</em>\n</think>\n", "Intro\n<em>OK</em>"], "Intro\n<em>OK</em>"],
    [["<thi", "nk>hidden", "</think>", "\nDone"], "Done"],
    [["Show `</think>`", " in a reply"], "Show `</think>` in a reply"],
    [["```xml\n<think>example", "\n</think>\n```"], "```xml\n<think>example\n</think>\n```"],
    [["A\n</thi", "nk>\nB"], "A\n</think>\nB"],
  ] as const) {
    const raw = pieces.join("");
    assert.equal(visibleAssistantText(raw), expected);
    for (const fragments of [pieces, [...raw]]) {
      const stream = assistantTextStream();
      assert.equal(fragments.map(stream.push).join("") + stream.finish(), expected);
    }
  }
});

test("streamed XML resumes as soon as a partial delimiter resolves to markup", () => {
  const stream = assistantTextStream();
  const first = stream.push("Example\n<");
  assert.equal(first + stream.push("score-partwise>"), "Example\n<score-partwise>");
});

test("unfinished reasoning stays out of a partial answer when continuations end", () => {
  assert.equal(visibleAssistantText("<think>unfinished"), "");
});
