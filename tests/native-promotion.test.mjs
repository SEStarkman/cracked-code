import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeCatalog } from "../ci/native-release.mjs";
const a = {
    version: "0.13.0",
    sourceCommit: "a".repeat(40),
    sha256: "a".repeat(64),
  },
  b = {
    version: "0.13.1",
    sourceCommit: "b".repeat(40),
    sha256: "b".repeat(64),
  };
test("publication retries reuse the same immutable release; stale or conflicting promotions cannot downgrade the channel", () => {
  const first = mergeCatalog(null, a);
  assert.equal(mergeCatalog(first, a), first);
  const next = mergeCatalog(first, b);
  assert.equal(next.latest, b.version);
  assert.throws(
    () => mergeCatalog(next, { ...a, sha256: "c".repeat(64) }),
    /immutable/,
  );
  assert.throws(
    () =>
      mergeCatalog(next, { version: "0.12.9", sourceCommit: "c".repeat(40) }),
    /backward/,
  );
  assert.throws(
    () => mergeCatalog(next, { ...b, version: "0.13.2" }),
    /Source/,
  );
  assert.equal(mergeCatalog(next, a), next);
});
