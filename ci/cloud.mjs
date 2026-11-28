import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
const project = "starklabs-crackedcode";
let cached;
export async function accessToken() {
  if (cached && cached.until > Date.now()) return cached.token;
  if (process.env.GOOGLE_OAUTH_ACCESS_TOKEN)
    return process.env.GOOGLE_OAUTH_ACCESS_TOKEN;
  if (process.env.GCE_METADATA_HOST) {
    const host = process.env.GCE_METADATA_HOST;
    const r = await fetch(
      "http://" +
        host +
        "/computeMetadata/v1/instance/service-accounts/default/token",
      {
        headers: { "Metadata-Flavor": "Google" },
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!r.ok) throw Error("CI identity is unavailable");
    const d = await r.json();
    cached = {
      token: d.access_token,
      until: Date.now() + Math.max(0, d.expires_in - 60) * 1000,
    };
    return cached.token;
  }
  // Administrator staging only. Never save tokens, print them, or pass them in argv.
  const token = execFileSync("gcloud", ["auth", "print-access-token"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  cached = { token, until: Date.now() + 45 * 60000 };
  return token;
}
export async function request(url, options = {}) {
  const r = await fetch(url, {
    ...options,
    headers: {
      Authorization: "Bearer " + (await accessToken()),
      "x-goog-user-project": project,
      ...options.headers,
    },
  });
  if (!r.ok) {
    const body = await r.text();
    throw Error("Cloud request failed " + r.status + " " + body.slice(0, 800));
  }
  return r;
}
export const sha256 = (bytes) =>
  crypto.createHash("sha256").update(bytes).digest("hex");
export async function put(bucket, name, bytes) {
  const url =
    "https://storage.googleapis.com/upload/storage/v1/b/" +
    bucket +
    "/o?" +
    new URLSearchParams({ uploadType: "media", name, ifGenerationMatch: "0" });
  const r = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + (await accessToken()),
      "Content-Type": "application/octet-stream",
      "x-goog-user-project": project,
    },
    body: bytes,
  });
  if (r.status === 412) {
    const prior = await get(bucket, name);
    if (sha256(prior) !== sha256(bytes))
      throw Error(
        "Immutable object already exists with different bytes: " + name,
      );
    return;
  }
  if (!r.ok)
    throw Error(
      "Artifact upload failed " +
        r.status +
        " " +
        (await r.text()).slice(0, 500),
    );
}
export async function get(bucket, name, { optional = false, generation } = {}) {
  const r = await fetch(
    "https://storage.googleapis.com/storage/v1/b/" +
      bucket +
      "/o/" +
      encodeURIComponent(name) +
      "?" +
      new URLSearchParams({
        alt: "media",
        ...(generation ? { generation } : {}),
      }),
    {
      headers: {
        Authorization: "Bearer " + (await accessToken()),
        "x-goog-user-project": project,
      },
    },
  );
  if (optional && r.status === 404) return null;
  if (!r.ok) throw Error("Artifact read failed " + r.status);
  return Buffer.from(await r.arrayBuffer());
}
export async function replaceIndex(bucket, name, bytes) {
  const base =
    "https://storage.googleapis.com/storage/v1/b/" +
    bucket +
    "/o/" +
    encodeURIComponent(name);
  const prior = await fetch(base, {
    headers: { Authorization: "Bearer " + (await accessToken()) },
  });
  if (prior.status !== 404 && !prior.ok)
    throw Error("Cannot read current release generation");
  const generation = prior.ok ? (await prior.json()).generation : "0";
  const r = await request(
    "https://storage.googleapis.com/upload/storage/v1/b/" +
      bucket +
      "/o?" +
      new URLSearchParams({
        uploadType: "media",
        name,
        ifGenerationMatch: generation,
      }),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bytes,
    },
  );
  return (await r.json()).generation;
}

// Compare-and-swap callers must validate the SAME generation they replace.
export async function snapshot(bucket, name) {
  const url =
    "https://storage.googleapis.com/storage/v1/b/" +
    bucket +
    "/o/" +
    encodeURIComponent(name);
  const r = await fetch(url, {
    headers: { Authorization: "Bearer " + (await accessToken()) },
  });
  if (r.status === 404) return { value: null, generation: "0" };
  if (!r.ok) throw Error("Cannot inspect release generation");
  const m = await r.json();
  const bytes = await get(bucket, name, { generation: m.generation });
  return { value: JSON.parse(bytes), generation: m.generation };
}
export async function compareAndSwap(bucket, name, value, generation) {
  const r = await request(
    "https://storage.googleapis.com/upload/storage/v1/b/" +
      bucket +
      "/o?" +
      new URLSearchParams({
        uploadType: "media",
        name,
        ifGenerationMatch: generation,
      }),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
    },
  );
  return (await r.json()).generation;
}
