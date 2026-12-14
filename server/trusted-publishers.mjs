// Model search shows established labs and long-running GGUF/MLX converters by
// default, so look-alike or tampered uploads don't appear next to them.
// Hugging Face's own verified badge is missing on major labs such as Qwen.
import fs from "node:fs/promises";
import { hub } from "./hub.mjs";
const lists = JSON.parse(
  await fs.readFile(
    new URL("./trusted-publishers.json", import.meta.url),
    "utf8",
  ),
);
const lower = (names) => new Set(names.map((a) => a.toLowerCase()));
const sets = Object.fromEntries(
  Object.entries(lists).map(([kind, { labs, converters }]) => [
    kind,
    { labs: lower(labs), converters: lower(converters) },
  ]),
);
const owner = (repo) => String(repo).split("/")[0].toLowerCase();
// Labs are trusted for anything they publish. Converters only for conversions
// of a lab's model, since they also repackage community finetunes. Some of
// those are tagged as plain conversions of the lab's model, so names that
// announce removed safeguards are excluded too.
const modified =
  /uncensor|decensor|abliterat|obliterat|heretic|jailbr|unfilter/i;
export function trustedPublisher(model, kind = "coding") {
  const { labs, converters } = sets[kind];
  const id = typeof model === "string" ? model : model.id;
  if (labs.has(owner(id))) return true;
  if (!converters.has(owner(id)) || modified.test(id)) return false;
  const bases = (model.tags || [])
    .filter((t) => t.startsWith("base_model:"))
    .map((t) => t.split(":").at(-1));
  return bases.length > 0 && bases.every((b) => labs.has(owner(b)));
}

async function list(params) {
  const result = await (
    await hub("https://huggingface.co/api/models?" + params)
  ).json();
  if (!Array.isArray(result)) throw Error("Invalid model results");
  return result;
}

const order = {
  createdAt: (m) => Date.parse(m.createdAt || 0),
  lastModified: (m) => Date.parse(m.lastModified || 0),
  downloads: (m) => m.downloads || 0,
};

// Returns up to `limit` models for the query, newest/most popular first.
// With trusted set, a wide search is filtered to trusted publishers; when
// that leaves too few, each publisher is asked directly (one author per query).
export async function hubModels(params, { kind, trusted }) {
  const limit = Number(params.get("limit"));
  if (!trusted) {
    const models = await list(params);
    return { models, hasMore: models.length === limit };
  }
  const wide = new URLSearchParams(params);
  wide.set("limit", "100");
  const all = await list(wide);
  const found = new Map(
    all.filter((m) => trustedPublisher(m, kind)).map((m) => [m.id, m]),
  );
  let hasMore = all.length === 100;
  if (found.size < limit && all.length === 100) {
    hasMore = false;
    const authors = [...lists[kind].labs, ...lists[kind].converters];
    const errors = [];
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        while (authors.length) {
          const p = new URLSearchParams(params);
          p.set("author", authors.shift());
          try {
            const models = await list(p);
            hasMore ||= models.length === limit;
            for (const m of models)
              if (trustedPublisher(m, kind)) found.set(m.id, m);
          } catch (e) {
            errors.push(e);
          }
        }
      }),
    );
    if (!found.size && errors.length) throw errors[0];
  }
  const key = order[params.get("sort")] || order.createdAt;
  const models = [...found.values()].sort((a, b) => key(b) - key(a));
  return {
    models: models.slice(0, limit),
    hasMore: hasMore || models.length > limit,
  };
}
