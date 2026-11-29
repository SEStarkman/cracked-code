// Release notifications only: never download or execute a remote payload.
export const releaseFeed = "https://starklabs-crackedcode.web.app/release.json";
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
  parts(value?.version);
  if (
    value.status !== "released" ||
    value.distributionAllowed !== true ||
    value.signing !== "Developer ID" ||
    value.notarized !== true ||
    value.freshInstallPassed !== true ||
    value.platform !== "darwin" ||
    value.arch !== "arm64" ||
    !/^[a-f0-9]{64}$/.test(value.sha256)
  )
    throw Error("No qualified Mac release available");
  const base = `https://starklabs-crackedcode.web.app/downloads/${value.version}/${value.sha256}/`;
  const artifact =
    base + `crackedcode-${value.version}-macos-arm64-release.zip`;
  if (
    value.artifact !== artifact ||
    value.checksum !== artifact + ".sha256" ||
    value.manifest !== base + "manifest.json"
  )
    throw Error("Untrusted release links");
  return { version: value.version, artifact, repository };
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
            headers: { Accept: "application/json" },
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
              if (size > 32768) throw Error("Release metadata is too large");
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
