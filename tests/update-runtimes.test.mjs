import test from "node:test";
import assert from "node:assert/strict";
import { parseArchitectures } from "../scripts/update-runtimes.mjs";

test("llama.cpp architecture table parsing skips placeholders", () => {
  const rows = Array.from(
    { length: 60 },
    (_, i) => `    { LLM_ARCH_M${i}, "m${i}" },`,
  );
  const text = `static const std::map<llm_arch, const char *> LLM_ARCH_NAMES = {
    { LLM_ARCH_CLIP, "clip" }, // dummy
${rows.join("\n")}
    { LLM_ARCH_UNKNOWN, "(unknown)" },
};`;
  const names = parseArchitectures(text);
  assert.equal(names.length, 60);
  assert.ok(!names.includes("clip") && !names.includes("(unknown)"));
});
