import { test } from "node:test";
import assert from "node:assert/strict";
import { compare, responseFor, site } from "../updates/protocol.mjs";
const entry = (v, c) => ({
  version: v,
  sourceCommit: c.repeat(40),
  sha256: c.repeat(64),
  size: 100,
  publishedAt: "2026-11-27T12:00:00Z",
  url: `${site}/downloads/${v}/${c.repeat(64)}/crackedcode-${v}-macos-arm64-release.zip`,
});
const feed = {
    schema: 1,
    latest: "0.13.1",
    releases: [entry("0.13.0", "a"), entry("0.13.1", "b")],
  },
  path = (c) => "/api/update/darwin-arm64/stable/" + c.repeat(40);
test("native feed offers only a strictly newer qualified first-party build to known clients", () => {
  const r = responseFor(path("a"), feed);
  assert.equal(r.status, 200);
  assert.equal(r.body.version, "b".repeat(40));
  assert.equal(r.body.productVersion, "0.13.1");
  assert.equal(r.body.sha256, "b".repeat(64));
  assert.equal(responseFor(path("b"), feed).status, 204);
  assert.equal(responseFor(path("c"), feed).status, 204);
  assert.equal(
    responseFor("/api/update/linux/stable/" + "a".repeat(40), feed).status,
    404,
  );
});
test("release ordering and metadata fail closed on rollback, conflicting identities or foreign archives", () => {
  assert.equal(compare("0.13.10", "0.13.9"), 1);
  for (const v of ["01.2.3", "1.2", "1.0.0-beta", "9999999.1.1"])
    assert.throws(() => compare(v, "1.0.0"));
  assert.throws(() => responseFor(path("a"), { ...feed, latest: "0.13.0" }));
  assert.throws(() =>
    responseFor(path("a"), {
      ...feed,
      releases: [
        feed.releases[0],
        { ...feed.releases[1], url: "https://evil.example/app.zip" },
      ],
    }),
  );
  assert.throws(() =>
    responseFor(path("a"), {
      ...feed,
      releases: [feed.releases[1], feed.releases[1]],
    }),
  );
});
