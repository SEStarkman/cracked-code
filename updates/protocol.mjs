// Code - OSS / Squirrel.Mac server contract. No user data or credentials.
export const site = "https://starklabs-crackedcode.web.app";
export function version(value) {
  if (
    typeof value !== "string" ||
    !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value) ||
    value.split(".").some((x) => String(Number(x)) !== x)
  )
    throw Error("Invalid desktop version");
  return value.split(".").map(Number);
}
export function compare(a, b) {
  const x = version(a),
    y = version(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return Math.sign(x[i] - y[i]);
  return 0;
}
export function release(entry) {
  version(entry?.version);
  if (
    !/^[a-f0-9]{40}$/.test(entry.sourceCommit) ||
    !/^[a-f0-9]{64}$/.test(entry.sha256) ||
    !Number.isSafeInteger(entry.size) ||
    entry.size < 1 ||
    entry.size > 4 * 1024 ** 3 ||
    !Number.isFinite(Date.parse(entry.publishedAt))
  )
    throw Error("Invalid update artifact");
  const url = `${site}/downloads/${entry.version}/${entry.sha256}/crackedcode-${entry.version}-macos-arm64-release.zip`;
  if (entry.url !== url)
    throw Error("Update must use the qualified first-party archive");
  return entry;
}
export function catalog(value) {
  if (
    value?.schema !== 1 ||
    !Array.isArray(value.releases) ||
    !value.releases.length ||
    value.releases.length > 500
  )
    throw Error("Invalid release catalog");
  const versions = new Set(),
    commits = new Set();
  for (const e of value.releases) {
    release(e);
    if (versions.has(e.version) || commits.has(e.sourceCommit))
      throw Error("Duplicate release identity");
    versions.add(e.version);
    commits.add(e.sourceCommit);
  }
  const sorted = [...value.releases].sort((a, b) =>
    compare(b.version, a.version),
  );
  if (value.latest !== sorted[0].version)
    throw Error("Catalog cannot advertise an older release");
  return sorted;
}
export function responseFor(path, value) {
  const match = /^\/api\/update\/darwin-arm64\/stable\/([a-f0-9]{40})$/.exec(
    path,
  );
  if (!match) return { status: 404 };
  const releases = catalog(value),
    current = releases.find((e) => e.sourceCommit === match[1]),
    latest = releases[0];
  if (!current || compare(latest.version, current.version) <= 0)
    return { status: 204 };
  return {
    status: 200,
    body: {
      url: latest.url,
      version: latest.sourceCommit,
      productVersion: latest.version,
      name: `crackedcode ${latest.version}`,
      notes: "A verified crackedcode release is available.",
      pub_date: latest.publishedAt,
      timestamp: Date.parse(latest.publishedAt),
      sha256: latest.sha256,
      size: latest.size,
    },
  };
}
