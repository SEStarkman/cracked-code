import { parseHTML } from "linkedom";
export function documentContent(raw, baseURL) {
  const u = new URL(baseURL),
    { document } = parseHTML(raw);
  const title = document.querySelector("title")?.textContent || u.hostname;
  const target = u.hash
    ? document.getElementById(decodeURIComponent(u.hash.slice(1)))
    : null;
  if (u.hash && !target)
    throw new Error(
      "The requested document section was not found. Read the page without the fragment to inspect its links.",
    );
  // Capture links before removing navigation, which may contain a manual's table of contents.
  const links = [...document.querySelectorAll("a[href]")]
    .flatMap((e) => {
      try {
        const url = new URL(e.getAttribute("href"), u);
        return /^https?:$/.test(url.protocol)
          ? [{ text: e.textContent.trim().slice(0, 100), url: url.href }]
          : [];
      } catch {
        return [];
      }
    })
    .slice(0, 35);
  for (const e of document.querySelectorAll(
    "script,style,nav,footer,header,svg",
  ))
    e.remove();
  let scope =
    target?.closest("section") ||
    document.querySelector("main,article") ||
    document.body ||
    document;
  let text = scope.textContent || "";
  if (target && !target.closest("section")) {
    const start = text.indexOf(target.textContent || "");
    if (start >= 0) text = text.slice(start);
  }
  return {
    title,
    text: text.replace(/\s+/g, " ").trim().slice(0, 14000),
    links,
  };
}
