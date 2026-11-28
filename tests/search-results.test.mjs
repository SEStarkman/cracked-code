import test from "node:test";
import assert from "node:assert/strict";
import { relevantSearchResults } from "../server/search-results.mjs";
test("LG regression rejects generic landing pages but retains documented ad controls", () => {
  const irrelevant = {
    title: "LG USA",
    url: "https://www.lg.com/us/",
    snippet: "Shop home entertainment and appliances",
  };
  const relevant = {
    title: "LG webOS: Home Promotion",
    url: "https://www.lg.com/us/support/article",
    snippet: "Turn off home advertisements in Home Settings",
  };
  assert.deepEqual(
    relevantSearchResults("LG webOS Home Promotion disable ads", [
      irrelevant,
      relevant,
    ]),
    [relevant],
  );
  assert.deepEqual(relevantSearchResults("LG", [irrelevant]), [irrelevant]);
});
test("site scope is respected, duplicate fragments removed, and unsafe links rejected", () => {
  const result = {
    title: "Developer Mode app documentation",
    snippet: "Connect a TV",
    url: "https://webostv.developer.lge.com/develop/app",
  };
  const unrelated = { ...result, url: "https://example.com/app" };
  assert.deepEqual(
    relevantSearchResults("site:webostv.developer.lge.com developer mode app", [
      unrelated,
      result,
      { ...result, url: result.url + "#top" },
      { ...result, url: "javascript:alert(1)" },
    ]),
    [result],
  );
});
