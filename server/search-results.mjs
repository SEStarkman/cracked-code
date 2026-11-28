const stop = new Set([
  "how",
  "what",
  "which",
  "does",
  "this",
  "that",
  "the",
  "and",
  "for",
  "with",
  "from",
  "please",
  "tell",
  "about",
  "would",
  "could",
  "should",
  "can",
  "you",
  "your",
  "are",
  "get",
  "getting",
]);
const alternatives = {
  ads: ["ads", "advertis", "promotion"],
  disable: ["disabl", "off", "remov"],
  docs: ["docs", "documentation"],
  customize: ["customiz", "customis", "edit"],
};
// HTTP success and generic brand landing pages are not evidence of a successful topic search.
export function relevantSearchResults(query, results) {
  const sites = [...query.matchAll(/site:([^\s]+)/gi)].map((m) =>
    m[1].replace(/^https?:\/\//, "").replace(/\/$/, ""),
  );
  const words =
    query
      .replace(/site:[^\s]+/gi, "")
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) || [];
  let terms = [...new Set(words.filter((w) => w.length >= 3 && !stop.has(w)))];
  if (!terms.length)
    terms = [...new Set(words.filter((w) => w.length >= 2 && !stop.has(w)))];
  const minimum = Math.min(2, terms.length);
  const seen = new Set();
  return results.flatMap((result) => {
    let u;
    try {
      u = new URL(result.url);
    } catch {
      return [];
    }
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
      return [];
    if (
      sites.length &&
      !sites.some(
        (site) =>
          u.hostname === site.split("/")[0] ||
          u.hostname.endsWith("." + site.split("/")[0]),
      )
    )
      return [];
    u.hash = "";
    for (const key of [...u.searchParams.keys()])
      if (/^(utm_|fbclid|gclid)/i.test(key)) u.searchParams.delete(key);
    if (seen.has(u.href)) return [];
    const content = (result.title + " " + (result.snippet || "") + " " + u.href)
      .normalize("NFKC")
      .toLowerCase();
    const matches = terms.filter((t) =>
      (alternatives[t] || [t]).some((v) => content.includes(v)),
    ).length;
    if (matches < minimum) return [];
    seen.add(u.href);
    return [result];
  });
}
