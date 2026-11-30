// One switch for how agent web tools reach the internet.
//   offline: no external requests
//   private: only through the bundled Tor client, never a direct fallback
//   direct:  from this device
import { state } from "./state.mjs";
import { tor, socksFetch, readerHeaders } from "./tor.mjs";

export const networkModes = ["offline", "private", "direct"];

export function networkMode() {
  return networkModes.includes(state.network)
    ? state.network
    : state.offline
      ? "offline"
      : "direct";
}

export function setNetworkMode(mode, client = tor) {
  if (!networkModes.includes(mode)) throw Error("Unknown network mode");
  state.network = mode;
  state.offline = mode === "offline";
  if (mode === "private") void client.start();
  else client.stop();
}

/** Ports of a ready Tor client. Throws instead of falling back. */
export async function privatePorts({ signal, client = tor } = {}) {
  if (networkMode() !== "private") throw Error("Private web is off");
  return client.ready({ signal });
}

/**
 * Fetch for agent web tools. Redirects are returned, not followed, so every hop
 * goes through the caller's URL checks.
 */
export async function webFetch(
  url,
  { headers = {}, signal, isolation, client = tor } = {},
) {
  const mode = networkMode();
  if (mode === "offline") throw Error("Web access is disabled in offline mode");
  const merged = { ...readerHeaders, ...headers };
  if (mode === "private") {
    const { http } = await privatePorts({ signal, client });
    return socksFetch(url, {
      proxyPort: http,
      isolation: isolation ?? "crackedcode",
      headers: merged,
      signal,
    });
  }
  return fetch(url, { redirect: "manual", headers: merged, signal });
}
