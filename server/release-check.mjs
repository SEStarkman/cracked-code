// Parse the stable source identity before offering a user-initiated build.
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
  if (
    value.draft !== false ||
    value.prerelease !== false ||
    value.html_url !== releasePage
  )
    throw Error("Invalid public stable release");
  const commit = value.target_commitish;
  if (!/^[a-f0-9]{40}$/.test(commit || ""))
    throw Error("The release must target an exact source commit");
  return { version, commit, releasePage };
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
  // A prompt waits for the user, sometimes forever once it moves to the
  // notification list, so it is reported after the check has finished.
  function report(...args) {
    try {
      Promise.resolve(notify(...args)).catch((e) =>
        log("Release notice: " + e.message),
      );
    } catch (e) {
      log("Release notice: " + e.message);
    }
  }
  async function check(manual = false) {
    // Background checks share one in flight; a manual check runs its own after it.
    while (pending) {
      await pending;
      if (!manual) return;
    }
    if (stopped) return;
    pending = (async () => {
      try {
        if (await offline()) return manual ? ["offline"] : undefined;
        if (
          !manual &&
          (!enabled() ||
            now() - (state.get("releaseCheckAt") || 0) < 24 * 60 * 60 * 1000)
        )
          return;
        if (
          !["darwin", "linux", "win32"].includes(platform) ||
          !["arm64", "x64"].includes(arch)
        )
          return manual ? ["unsupported"] : undefined;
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
          return manual ? ["current"] : undefined;
        if (!manual && state.get("releaseNotified") === value.version) return;
        await state.update("releaseNotified", value.version);
        return ["available", value];
      } catch (e) {
        if (stopped) return;
        log("Release check: " + e.message);
        if (manual) return ["unavailable"];
      }
    })();
    let result;
    try {
      result = await pending;
    } finally {
      pending = undefined;
    }
    if (result && !stopped) report(...result);
  }
  return {
    check,
    dispose() {
      stopped = true;
      controller?.abort();
    },
  };
}
