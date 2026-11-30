// The desktop host supplies the token from SecretStorage. Never send it to a webview.
let token = "";
let generation = 0;
export function setHubToken(value) {
  const next = value?.trim() || "";
  if (next !== token) generation++;
  token = next;
}
export const hubConnected = () => Boolean(token);
export const hubSession = () => generation;
export function hubFetch(url, options = {}) {
  const headers = new Headers(options.headers);
  if (token && new URL(url).origin === "https://huggingface.co")
    headers.set("Authorization", "Bearer " + token);
  // Fetch strips Authorization on cross-origin redirects to Hub storage.
  return fetch(url, { ...options, headers });
}
export function accessProblem(status) {
  if (status === 401 || status === 403)
    return token
      ? "Access denied. Request access on Hugging Face and check that your read token includes this repository."
      : "Connect Hugging Face with a read token. For a gated model, request access on its publisher page first.";
  if (status === 404)
    return "Repository or file not found. Check its name and connect an account with read access if it is private.";
}
export const validHubRepo = (r) =>
  typeof r === "string" &&
  /^[\w-][\w.-]*(\/[\w-][\w.-]*)?$/.test(r) &&
  r.length <= 192;
