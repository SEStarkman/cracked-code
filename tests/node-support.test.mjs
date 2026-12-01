import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { NODE_FLOORS, nodeProblem } from "../scripts/node-support.mjs";

test("current Node.js lines build crackedcode only when patched", () => {
  for (const v of [
    "24.22.3",
    "24.23.0",
    "26.13.1",
    "26.14.2",
    "27.0.0",
    "28.1.0",
  ])
    assert.equal(nodeProblem(v), null, v);
  for (const v of ["22.20.0", "24.18.0", "25.9.0", "26.8.1"])
    assert.match(nodeProblem(v), /needs Node\.js 26\.13\.1 or later/, v);
  assert.match(nodeProblem("26.8.1"), /missing security fixes/);
});

test("install scripts state the same Node.js floors", async () => {
  for (const file of ["scripts/install.sh", "scripts/install.ps1"]) {
    const script = await fs.readFile(file, "utf8");
    for (const floor of Object.values(NODE_FLOORS))
      assert.ok(
        script.split(floor).length >= 3,
        file + " should state " + floor,
      );
  }
});
