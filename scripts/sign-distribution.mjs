// Developer ID signing/notarization preparation. Credentials stay in a configured keychain profile.
import fs from "node:fs/promises";
import { realpathSync } from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { signAsync } from "@electron/osx-sign";
import { bundleHash } from "./artifact.mjs";
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
for (const flag of [
  "--input",
  "--output",
  "--identity",
  "--team",
  "--notary-profile",
])
  if (!process.argv.includes(flag) || !arg(flag))
    throw Error("Required " + flag);
const input = path.resolve(arg("--input")),
  output = path.resolve(arg("--output")),
  identity = arg("--identity"),
  team = arg("--team"),
  profile = arg("--notary-profile");
if (
  !identity.startsWith("Developer ID Application: ") ||
  !/^\w{10}$/.test(team)
)
  throw Error(
    "Use the intended Developer ID Application identity and ten-character team ID",
  );
if (input === output || !output.endsWith(".app"))
  throw Error("Choose a new .app staging path");
try {
  await fs.access(output);
  throw Error("Output already exists; use a new immutable candidate path");
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const identities = execFileSync(
  "/usr/bin/security",
  ["find-identity", "-v", "-p", "codesigning"],
  { encoding: "utf8" },
);
if (!identities.includes('"' + identity + '"'))
  throw Error(
    "The requested signing identity is not available. Import its certificate and private key through the approved Apple setup.",
  );
const root = path.resolve(".tmp/signing-" + Date.now());
await fs.mkdir(root, { recursive: true });
const receipt = {
  inputBundleSha256: await bundleHash(input),
  team,
  output,
  phase: "copying",
  startedAt: new Date().toISOString(),
};
const save = () =>
  fs.writeFile(root + "/receipt.json", JSON.stringify(receipt, null, 2));
await save();
execFileSync("/usr/bin/ditto", [input, output]);
// Additional inference/browser Mach-O binaries are part of the sealed app, not an external machine install.
const binaries = [];
async function walk(dir) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) await walk(f);
    else {
      const h = await fs.open(f, "r"),
        buf = Buffer.alloc(4);
      try {
        await h.read(buf, 0, 4, 0);
      } finally {
        await h.close();
      }
      if (
        [0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(
          buf.readUInt32LE(0),
        )
      )
        binaries.push(f);
    }
  }
}
await walk(output + "/Contents");
const machO = new Set(binaries.map((file) => realpathSync(file)));
receipt.machOFiles = machO.size;
console.log(
  "Signing",
  machO.size,
  "Mach-O components and their enclosing bundles",
);
receipt.phase = "signing";
await save();
await signAsync({
  app: output,
  identity,
  type: "distribution",
  platform: "darwin",
  ignore: (file) =>
    !file.endsWith(".app") &&
    !file.endsWith(".framework") &&
    !machO.has(realpathSync(file)),
  preAutoEntitlements: false,
  preEmbedProvisioningProfile: false,
  optionsForFile: (file) => ({
    hardenedRuntime: true,
    entitlements: path.resolve(
      "workbench/entitlements",
      file === output
        ? "app.plist"
        : file.includes("(Plugin).app")
          ? "plugin.plist"
          : "helper.plist",
    ),
  }),
});
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", output]);
const info = spawnSync("/usr/bin/codesign", ["-dv", "--verbose=4", output], {
  encoding: "utf8",
}).stderr;
if (
  !info.includes("TeamIdentifier=" + team) ||
  !info.includes("Authority=Developer ID Application:")
)
  throw Error("Signed team or authority did not match");
receipt.phase = "startup-check";
await save();
execFileSync(process.execPath, ["scripts/qualify-startup.mjs", output], {
  stdio: "inherit",
});
receipt.startupPassed = true;
await save();
receipt.phase = "submitting";
receipt.signedBundleSha256 = await bundleHash(output);
await save();
const zip = root + "/notarization.zip";
execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", output, zip]);
const submit = JSON.parse(
  execFileSync(
    "/usr/bin/xcrun",
    [
      "notarytool",
      "submit",
      zip,
      "--keychain-profile",
      profile,
      "--output-format",
      "json",
    ],
    { encoding: "utf8" },
  ),
);
if (!submit.id) throw Error("Notarization did not return a submission ID");
receipt.submissionId = submit.id;
receipt.phase = "notarizing";
await save();
for (let i = 0; i < 360; i++) {
  const status = JSON.parse(
    execFileSync(
      "/usr/bin/xcrun",
      [
        "notarytool",
        "info",
        submit.id,
        "--keychain-profile",
        profile,
        "--output-format",
        "json",
      ],
      { encoding: "utf8" },
    ),
  );
  receipt.notaryStatus = status.status;
  await save();
  if (status.status === "Accepted") break;
  if (status.status !== "In Progress")
    throw Error(
      "Notarization failed; inspect the submission log using the saved ID",
    );
  await new Promise((r) => setTimeout(r, 10000));
}
if (receipt.notaryStatus !== "Accepted")
  throw Error(
    "Notarization is still pending; resume the saved submission rather than submitting again",
  );
execFileSync("/usr/bin/xcrun", ["stapler", "staple", output]);
execFileSync("/usr/bin/xcrun", ["stapler", "validate", output]);
execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", output]);
receipt.phase = "signed-and-notarized";
receipt.bundleSha256 = await bundleHash(output);
receipt.completedAt = new Date().toISOString();
await save();
console.log(root + "/receipt.json");
console.log(
  "Qualify this exact signed bundle before packaging; signing changed its digest.",
);
