import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { workbenchManifest } from "./workbench-manifest.mjs";
import { installSourceAssets } from "./source-assets.mjs";
import { run, npmCli, binary } from "./source-paths.mjs";
import { nodeProblem } from "./node-support.mjs";

export async function configureEditor(src) {
  const file = path.join(src, "product.json");
  const product = JSON.parse(await fs.readFile(file, "utf8"));
  Object.assign(product, {
    nameShort: "crackedcode",
    nameLong: "crackedcode",
    applicationName: "crackedcode",
    dataFolderName: ".crackedcode-workbench",
    sharedDataFolderName: ".crackedcode-workbench-shared",
    darwinBundleIdentifier: "com.starklabs.crackedcode.workbench",
    urlProtocol: "crackedcode",
    win32MutexName: "crackedcode",
    win32AppUserModelId: "StarkLabs.crackedcode",
    linuxDesktopName: "crackedcode",
    enableTelemetry: false,
    extensionsGallery: {
      serviceUrl: "https://open-vsx.org/vscode/gallery",
      itemUrl: "https://open-vsx.org/vscode/item",
    },
    reportIssueUrl: "https://github.com/SEStarkman/cracked-code/issues",
    builtInExtensions: [],
  });
  delete product.updateUrl;
  await fs.writeFile(file, JSON.stringify(product, null, 2));
  // The public Code - OSS configuration omits the Copilot extension. Its upstream
  // packaging task unconditionally prepares a shim for that absent extension.
  const tasks = path.join(src, "build/gulpfile.vscode.ts");
  const text = await fs.readFile(tasks, "utf8");
  let patched = text;
  for (const task of [
    ",\n\t\t\tprepareCopilotRipgrepShimTask(platform, arch, destinationFolderName)",
    "\n\t\t\tcompileCopilotExtensionBuildTask,",
  ]) {
    if (patched.split(task).length !== 2)
      throw Error(
        "Review the optional Copilot tasks against the Code - OSS source pin.",
      );
    patched = patched.replace(task, "");
  }
  await fs.writeFile(tasks, patched);
  await fs.copyFile(
    "workbench/icon.icns",
    path.join(src, "resources/darwin/code.icns"),
  );
}

async function configureWindowsSdk() {
  const sdk =
    process.env.WindowsSdkDir ||
    path.join(
      process.env["ProgramFiles(x86)"] || process.env.ProgramFiles,
      "Windows Kits",
      "10",
    );
  const bin = path.join(sdk, "bin");
  const versions = (await fs.readdir(bin).catch(() => []))
    .filter((name) => /^10\.\d+\.\d+\.\d+$/.test(name))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  const candidates = [
    ...process.env.PATH.split(path.delimiter),
    ...versions.map((version) => path.join(bin, version, process.arch)),
  ];
  for (const dir of candidates) {
    if (
      dir &&
      (await fs.stat(path.join(dir, "signtool.exe")).then(
        (s) => s.isFile(),
        () => false,
      ))
    ) {
      process.env.PATH = dir + path.delimiter + process.env.PATH;
      return;
    }
  }
  throw Error(
    "Install the Windows SDK Signing Tools with Visual Studio Build Tools, then retry. Code - OSS uses signtool to verify native dependencies.",
  );
}

export async function buildWorkbench(root, work) {
  const config = JSON.parse(
    await fs.readFile(path.join(root, "workbench/source.json"), "utf8"),
  );
  const target = process.platform + "-" + process.arch;
  if (target !== "darwin-arm64" && !Object.hasOwn(config.runtimes, target))
    throw Error("Unsupported desktop target: " + target);
  const problem = nodeProblem();
  if (problem) throw Error(problem);
  if (process.platform === "win32") await configureWindowsSdk();
  const npm = await npmCli();
  const src = path.join(work, "vscode");
  await run("git", [
    "-c",
    "core.autocrlf=false",
    "clone",
    "--quiet",
    "--depth=1",
    "--branch",
    config.tag,
    config.repository,
    src,
  ]);
  const sha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: src,
    encoding: "utf8",
  }).trim();
  if (sha !== config.commit)
    throw Error("Code - OSS source revision differs from the pin");
  await configureEditor(src);
  // Code - OSS refuses any Node.js major other than the one in its .nvmrc.
  // Newer supported lines build it correctly, so skip that check for them.
  const upstreamMajor = Number(
    (await fs.readFile(path.join(src, ".nvmrc"), "utf8")).split(".")[0],
  );
  if (Number(process.versions.node.split(".")[0]) !== upstreamMajor)
    process.env.VSCODE_SKIP_NODE_VERSION_CHECK = "1";
  await run(
    process.execPath,
    [npm, "ci", "--include=dev", "--no-audit", "--no-fund"],
    {
      cwd: src,
    },
  );
  await run(process.execPath, [npm, "run", "gulp", "vscode-" + target], {
    cwd: src,
  });
  return finishWorkbench(root, work, config);
}

export async function finishWorkbench(root, work, config) {
  const dir = path.join(
    work,
    "VSCode-" + process.platform + "-" + process.arch,
  );
  await fs.access(binary(dir));
  if (process.platform === "linux") {
    const shipped = path.join(dir, "chrome-sandbox");
    const npmrc = await fs.readFile(path.join(work, "vscode/.npmrc"), "utf8");
    const electron = /^target="([0-9.]+)"$/m.exec(npmrc)?.[1];
    if (!electron) throw Error("Cannot identify the pinned Electron sandbox.");
    const system = path.join(
      "/usr/local/lib/crackedcode",
      "electron-" + electron,
      "chrome-sandbox",
    );
    const stat = await fs.stat(system).catch(() => null);
    if (stat) {
      if (
        !stat.isFile() ||
        stat.uid !== 0 ||
        (stat.mode & 0o7777) !== 0o4755 ||
        !(await fs.readFile(system)).equals(await fs.readFile(shipped))
      )
        throw Error(
          "Reinstall the matching sandbox helper with sudo sh scripts/install-linux-sandbox.sh",
        );
      await fs.unlink(shipped);
      await fs.symlink(system, shipped);
    } else if (
      (
        await fs
          .readFile(
            "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
            "utf8",
          )
          .catch(() => "")
      ).trim() === "1"
    ) {
      throw Error(
        "This system restricts user namespaces. From the repository, run sudo sh scripts/install-linux-sandbox.sh once, then retry the install.",
      );
    }
  }
  const resources =
    process.platform === "darwin"
      ? path.join(dir, "crackedcode.app/Contents/Resources")
      : path.join(dir, "resources");
  const appRoot = path.join(resources, "app");
  for (const name of [
    "copilot",
    "github-authentication",
    "microsoft-authentication",
    "github",
    "remote-server",
  ]) {
    await fs.rm(path.join(appRoot, "extensions", name), {
      recursive: true,
      force: true,
    });
  }
  const ext = path.join(resources, "app/extensions/crackedcode-local");
  await fs.mkdir(ext, { recursive: true });
  const manifest = await workbenchManifest(root);
  for (const name of [
    "bridge.js",
    "extension.cjs",
    "code.svg",
    "models.svg",
    "source-probe.cjs",
  ])
    await fs.copyFile(path.join(root, "workbench", name), path.join(ext, name));
  await fs.copyFile(
    path.join(root, "workbench/default-settings.json"),
    path.join(ext, "profile-defaults.json"),
  );
  await fs.cp(path.join(root, "dist"), path.join(ext, "media"), {
    recursive: true,
  });
  await fs.cp(path.join(root, "server"), path.join(ext, "server"), {
    recursive: true,
    filter: (p) => !p.endsWith(".pyc") && !p.endsWith("__pycache__"),
  });
  // Install only the locked, pure JavaScript runtime dependencies inside the extension.
  await fs.copyFile(
    path.join(root, "package.json"),
    path.join(ext, "package.json"),
  );
  await fs.copyFile(
    path.join(root, "package-lock.json"),
    path.join(ext, "package-lock.json"),
  );
  await run(
    process.execPath,
    [
      await npmCli(),
      "ci",
      "--omit=dev",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    { cwd: ext },
  );
  await fs.unlink(path.join(ext, "package-lock.json"));
  await fs.writeFile(
    path.join(ext, "package.json"),
    JSON.stringify(manifest, null, 2),
  );
  await installSourceAssets(path.join(ext, "native-assets"), config, work);
  for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"])
    await fs.copyFile(path.join(root, name), path.join(ext, name));
  const scripts = path.join(ext, "source-tools");
  await fs.mkdir(scripts, { recursive: true });
  for (const name of ["source-paths.mjs", "source-update.mjs"])
    await fs.copyFile(
      path.join(root, "scripts", name),
      path.join(scripts, name),
    );
  if (process.platform === "darwin") {
    const app = path.join(dir, "crackedcode.app");
    await run("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", app]);
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  }
  return { dir, ext };
}
