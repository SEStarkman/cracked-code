import test from "node:test";
import assert from "node:assert/strict";
import { documentContent } from "../server/document-content.mjs";
test("long manual fragments read the requested section instead of truncating the beginning", () => {
  const raw =
    '<html><title>TV guide</title><body><nav><a href="#home">Home Settings</a></nav><main><section><h2>Beginning</h2>' +
    "unrelated ".repeat(2000) +
    '</section><section><h2 id="home">Home Settings</h2><p>Home Promotion: Off</p></section><section><h2>Next</h2><p>Unrelated</p></section></main></body></html>';
  const result = documentContent(raw, "https://example.com/manual#home");
  assert.match(result.text, /Home Promotion: Off/);
  assert.ok(!result.text.includes("Beginning"));
  assert.ok(!result.text.includes("Next"));
  assert.equal(result.links[0].url, "https://example.com/manual#home");
  assert.throws(
    () => documentContent(raw, "https://example.com/manual#missing"),
    /section was not found/,
  );
});
