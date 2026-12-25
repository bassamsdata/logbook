import { expect, test } from "bun:test";
import type { ConversationPart } from "../shared/types.ts";
import { answerText, finalMessage, turnSegments } from "../src/lib/workBlocks.ts";

const say = (text: string, phase?: "commentary" | "final_answer"): ConversationPart => ({ kind: "text", text, ...(phase ? { phase } : {}) });
const work: ConversationPart = { kind: "tool", name: "Bash", summary: "ls", input: "{}", output: "", state: "ok" };
const thought: ConversationPart = { kind: "thinking", text: "hm" };
const final = (...parts: ConversationPart[]) => {
  const found = finalMessage(turnSegments(parts));
  return found === null ? null : [answerText(found.segment.parts), found.ended];
};

test("the final message is what follows the last of the work", () => {
  expect(final(say("Looking"), work, say("Found it"), work, say("## Done"), say("Run it."))).toEqual(["## Done\n\nRun it.", true]);
});
test("a reply with no work is its own final message", () => expect(final(say("Yes."))).toEqual(["Yes.", true]));
test("work after it means the turn hasn't ended on it", () => {
  expect(final(say("Looking"), work)).toEqual(["Looking", false]);
  expect(final(say("Done"), thought)).toEqual(["Done", true]);
});
test("commentary and failures are not a final message", () => {
  expect(final(say("Trying", "commentary"), work, say("Fixed", "final_answer"))).toEqual(["Fixed", true]);
  expect(final(work, { kind: "text", text: "API error", failed: true })).toBeNull();
});
