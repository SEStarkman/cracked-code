// Release notifications only: never download or execute a remote payload.
export const releaseFeed =
  "https://api.github.com/repos/SEStarkman/cracked-code/releases/latest";
export const repository = "https://github.com/SEStarkman/cracked-code";
const parts = (value) => {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)
  )
    throw Error("Invalid stable version");
  const result = value.split(".").map(Number);
  if (result.some((n) => !Number.isSafeInteger(n)))
    throw Error("Invalid stable version");
  return result;
};
export function compareVersions(a, b) {
  const x = parts(a),
    y = parts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}
export function qualifiedRelease(value) {
  const tag = value?.tag_name;
  if (typeof tag !== "string" || !tag.startsWith("v"))
    throw Error("Invalid release tag");
  const version = tag.slice(1);
  parts(version);
  const releasePage = repository + "/releases/tag/" + tag;
  const name = "crackedcode-macos-arm64.zip";
  const artifact = repository + "/releases/download/" + tag + "/" + name;
  if (
    value.draft !== false ||
    value.prerelease !== false ||
    value.html_url !== releasePage ||
    !Array.isArray(value.assets)
  )
    throw Error("Invalid public stable release");
  const asset = value.assets.find((entry) => entry?.name === name);
  if (
    asset?.state !== "uploaded" ||
    asset.browser_download_url !== artifact ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest)
  )
    throw Error("No complete Apple silicon download in this release");
  return { version, artifact, releasePage };
}
export function createReleaseChecker({
  currentVersion,
  state,
  offline,
  enabled = () => true,
  notify,
  log = () => {},
  fetchImpl = fetch,
  now = Date.now,
  platform = process.platform,
  arch = process.arch,
}) {
  parts(currentVersion);
  let pending,
    stopped = false,
    controller;
  async function check(manual = false) {
    if (stopped) return;
    if (pending) return pending;
    pending = (async () => {
      try {
        if (await offline()) return manual ? notify("offline") : undefined;
        if (
          !manual &&
          (!enabled() ||
            now() - (state.get("releaseCheckAt") || 0) < 24 * 60 * 60 * 1000)
        )
          return;
        if (platform !== "darwin" || arch !== "arm64")
          return manual ? notify("unsupported") : undefined;
        // Persist attempts too, so network failures do not cause a request on every restart.
        await state.update("releaseCheckAt", now());
        controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        let value;
        try {
          const response = await fetchImpl(releaseFeed, {
            redirect: "error",
            signal: controller.signal,
            cache: "no-store",
            headers: {
              Accept: "application/vnd.github+json",
              "User-Agent": "crackedcode-release-check",
            },
          });
          if (!response.ok) throw Error("Release service unavailable");
          const reader = response.body.getReader(),
            chunks = [];
          let size = 0;
          try {
            for (;;) {
              const { done, value: chunk } = await reader.read();
              if (done) break;
              size += chunk.byteLength;
              if (size > 256 * 1024)
                throw Error("Release metadata is too large");
              chunks.push(Buffer.from(chunk));
            }
          } finally {
            await reader.cancel();
          }
          value = qualifiedRelease(
            JSON.parse(Buffer.concat(chunks).toString("utf8")),
          );
        } finally {
          clearTimeout(timeout);
          controller = undefined;
        }
        if (stopped || (await offline())) return;
        if (compareVersions(value.version, currentVersion) <= 0)
          return manual ? notify("current") : undefined;
        if (!manual && state.get("releaseNotified") === value.version) return;
        await state.update("releaseNotified", value.version);
        return notify("available", value);
      } catch (e) {
        if (stopped) return;
        log("Release check: " + e.message);
        if (manual) return notify("unavailable");
      }
    })();
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  }
  return {
    check,
    dispose() {
      stopped = true;
      controller?.abort();
    },
  };
}
