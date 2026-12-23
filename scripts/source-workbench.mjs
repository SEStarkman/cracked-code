import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { defaultsManifest, workbenchManifest } from "./workbench-manifest.mjs";
import { installSourceAssets } from "./source-assets.mjs";
import { run, npmCli, binary } from "./source-paths.mjs";
import { nodeProblem } from "./node-support.mjs";

const BRAND = "crackedcode";

export function brandText(text) {
  return text
    .replaceAll("Visual Studio Code", BRAND)
    .replaceAll("Code - OSS", BRAND)
    .replace(/VS ?[Cc]ode/g, BRAND);
}

// Displayed upstream text that names the editor itself. A bare string becomes
// brandText(string); a pair is [search, replacement]. Every search must match.
const vsDir = "src/vs/";
const contribDir = vsDir + "workbench/contrib/";
const extensionsDir = "extensions/";
const themeFor = "theme for Visual Studio Code";
export const brandPatches = {
  [vsDir + "platform/contextkey/common/contextkeys.ts"]: [
    "Quality type of VS Code",
  ],
  [vsDir + "platform/environment/node/argv.ts"]: [
    "telemetry events which VS code collects",
  ],
  [vsDir + "platform/extensionManagement/node/extensionManagementService.ts"]: [
    "not compatible with VS Code '{1}'",
    "Please restart VS Code before reinstalling",
  ],
  [vsDir + "platform/externalTerminal/node/externalTerminalService.ts"]: [
    '"VS Code Console"',
  ],
  [vsDir + "platform/git/node/localGitService.ts"]: [
    "VS Code GitHub authentication requires",
  ],
  [vsDir + "platform/terminal/common/terminalPlatformConfiguration.ts"]: [
    "inherit their environment from VS Code",
  ],
  [vsDir + "platform/update/common/update.config.contribution.ts"]: [
    "install new VS Code versions",
  ],
  [vsDir + "workbench/browser/workbench.contribution.ts"]: [
    "operating system or VS Code.",
    "`${appName}`: e.g. VS Code.",
  ],
  [vsDir + "workbench/common/contextkeys.ts"]: [
    "Whether VS Code is running under automation",
  ],
  [vsDir + "workbench/electron-browser/desktop.contribution.ts"]: [
    "'VSCode static command line definition file'",
    "running VS Code as elevated",
  ],
  [vsDir +
  "workbench/services/extensions/electron-browser/nativeExtensionService.ts"]: [
    '"Relaunch VS Code"',
  ],
  [vsDir + "workbench/services/themes/browser/workbenchThemeService.ts"]: [
    "VS Code has a new default theme",
  ],
  [vsDir +
  "workbench/services/userDataProfile/browser/userDataProfileManagement.ts"]: [
    "requires reloading VS Code.",
  ],
  [contribDir +
  "browserView/electron-browser/features/browserEditorEmulationFeatures.ts"]: [
    "leave empty for VS Code default",
  ],
  [contribDir + "debug/browser/debugAdapterManager.ts"]: [
    "if a port is specified VS Code tries",
  ],
  [contribDir + "extensions/browser/extensions.contribution.ts"]: [
    "When enabled, VS Code installs only newly added",
    "When enabled, VS Code installs the pre-release",
    "When enabled, VS Code do not sync",
    "Please reload Visual Studio Code to enable",
  ],
  [contribDir + "extensions/browser/extensionsActions.ts"]: [
    "now built-in to VS Code.",
    "Please reload Visual Studio Code to complete",
  ],
  [contribDir + "extensions/common/extensionsFileTemplate.ts"]: [
    "List of extensions recommended by VS Code",
  ],
  [contribDir + "externalUriOpener/common/configuration.ts"]: [
    "Open using VS Code's standard opener.",
  ],
  [contribDir + "issue/browser/baseIssueReporterService.ts"]: [
    "localize('vscode', \"Visual Studio Code\")",
    ['"A VS Code extension"', '"An extension"'],
    "handles issues outside of VS Code",
  ],
  [contribDir + "issue/browser/issueReporterModel.ts"]: [
    "\nVS Code version: ${",
  ],
  [contribDir + "issue/browser/issueReporterOverlay.ts"]: [
    "Navigate VS Code and choose",
    "localize('vscode', \"Visual Studio Code\")",
    ['"A VS Code extension"', '"An extension"'],
    "'VS Code', modelData",
    "['VS Code Version', ",
  ],
  [contribDir + "issue/browser/issueReporterPage.ts"]: [
    "my VS Code version is not updated",
  ],
  [contribDir + "localization/common/localizationsActions.ts"]: [
    "Changes the locale of VS Code",
  ],
  [contribDir + "tasks/browser/abstractTaskService.ts"]: [
    "exiting VS Code might result",
  ],
  [contribDir + "tasks/common/jsonSchema_v2.ts"]: [
    "prompted when VS Code closes",
  ],
  [contribDir + "tasks/common/jsonSchemaCommon.ts"]: [
    "prompted when VS Code closes",
  ],
  [contribDir + "tasks/common/taskDefinitionRegistry.ts"]: [
    "Used by VS Code to associate",
  ],
  [contribDir + "tasks/electron-browser/taskService.ts"]: [
    "exiting VS Code might result",
  ],
  [contribDir + "terminal/browser/terminalView.ts"]: [
    "restart VS Code if this is a newly installed font",
  ],
  [contribDir + "terminal/common/terminalConfiguration.ts"]: [
    "since VS Code's terminal only supports",
    "Let VS Code detect which renderer",
    "always be handled by VS Code.",
    "(not VS Code)",
    "added to the VS Code process",
    "shipped with VS Code,",
    "gives VS Code insight",
  ],
  [contribDir +
  "terminalContrib/autoReplies/common/terminalAutoRepliesConfiguration.ts"]: [
    "Restart VS Code if new",
  ],
  [contribDir + "webview/browser/webviewFindAccessibilityHelp.ts"]: [
    "before VS Code's Find",
  ],
  [contribDir + "welcomeGettingStarted/browser/gettingStarted.contribution.ts"]:
    ["get started in VS Code.", "getting started with VS Code and extensions."],
  [contribDir + "welcomeGettingStarted/common/gettingStartedContent.ts"]: [
    ["'VS Code Copilot multi file edits'", "'Copilot multi file edits'"],
    '"Get started with VS Code"',
    "'Setup VS Code'",
    "for VS Code's key features",
    "'VS Code Settings'",
    '"Get Started with VS Code for the Web"',
    "'Setup VS Code Web'",
    "Extensions are VS Code's power-ups",
    ["'VS Code extension marketplace", "'Extension marketplace"],
    "any task in VS Code.",
    "get your files into VS Code.",
    "that make VS Code accessible",
    "'Setup VS Code Accessibility'",
    "Customize every aspect of VS Code",
  ],
  [contribDir + "welcomeOnboarding/browser/onboardingVariationA.ts"]: [
    '"Welcome to Visual Studio Code"',
    '"Welcome to VS Code"',
    "to access all VS Code commands.",
  ],
  [contribDir +
  "welcomeWalkthrough/browser/editor/vs_code_editor_walkthrough.ts"]: [
    "The core editor in VS Code is",
    [
      "editor features for VS Code and more head over to our [documentation]",
      "editor features, head over to the VS Code [documentation]",
    ],
    "Visual Studio Code comes with the powerful IntelliSense",
    "VS Code's IntelliSense uses JSDoc",
    "editing features in Visual Studio Code.",
    [
      "We have lots of additional [documentation]",
      "VS Code has lots of additional [documentation]",
    ],
  ],
  "build/lib/electron.ts": ["'VS Code workspace file'"],
  "resources/win32/VisualElementsManifest.xml": [
    'ShortDisplayName="Code - OSS"',
  ],
  [extensionsDir + "configuration-editing/src/configurationEditingMain.ts"]: [
    "folder opened in VS Code",
  ],
  [extensionsDir + "configuration-editing/src/settingsDocumentHelper.ts"]: [
    '"e.g. VS Code"',
  ],
  [extensionsDir + "css-language-features/package.nls.json"]: [
    "VS Code loads custom data",
    "By default, VS Code triggers",
    "between VS Code and the CSS",
  ],
  [extensionsDir + "emmet/package.nls.json"]: ["Emmet support for VS Code"],
  [extensionsDir + "git/package.nls.json"]: [
    "enable VS Code to be the authentication handler",
    "enable VS Code to be the Git editor",
    "source control in VS Code [read our docs]",
  ],
  [extensionsDir + "grunt/package.nls.json"]: [
    "Grunt capabilities to VS Code",
    "Grunt support for VS Code",
  ],
  [extensionsDir + "gulp/package.nls.json"]: [
    "Gulp capabilities to VSCode",
    "Gulp support for VSCode",
  ],
  [extensionsDir + "html-language-features/client/src/htmlClient.ts"]: [
    "VS Code now has built-in support",
  ],
  [extensionsDir + "html-language-features/package.nls.json"]: [
    "VS Code loads custom data",
    "between VS Code and the HTML",
  ],
  [extensionsDir + "jake/package.nls.json"]: [
    "Jake capabilities to VS Code",
    "Jake support for VS Code",
  ],
  [extensionsDir + "json-language-features/package.nls.json"]: [
    "between VS Code and the JSON",
  ],
  [extensionsDir + "markdown-language-features/package.nls.json"]: [
    "between VS Code and the Markdown",
    "In this case, VS Code automatically",
  ],
  [extensionsDir + "media-preview/package.nls.json"]: [
    "Provides VS Code's built-in",
  ],
  ...Object.fromEntries(
    ["audioPreview.ts", "videoPreview.ts", "imagePreview/index.ts"].map((f) => [
      extensionsDir + "media-preview/src/" + f,
      ["Open file using VS Code's standard"],
    ]),
  ),
  [extensionsDir + "mermaid-markdown-features/package.nls.json"]: [
    "current VS Code color theme",
  ],
  [extensionsDir + "npm/package.nls.json"]: ["NPM support for VS Code"],
  [extensionsDir + "terminal-suggest/package.nls.json"]: [
    "Terminal Suggest for VS Code",
  ],
  ...Object.fromEntries(
    [
      "abyss",
      "kimbie-dark",
      "monokai",
      "monokai-dimmed",
      "quietlight",
      "red",
      "solarized-dark",
      "solarized-light",
      "tomorrow-night-blue",
    ].map((t) => [
      extensionsDir + "theme-" + t + "/package.nls.json",
      [themeFor],
    ]),
  ),
  [extensionsDir + "theme-defaults/package.nls.json"]: [
    ['"Minimal (Visual Studio Code)"', '"Minimal"'],
  ],
  [extensionsDir + "theme-modern-icons/package.nls.json"]: [
    ['"VS Code Modern File Icons"', '"Modern File Icons"'],
    "file icon theme for Visual Studio Code",
    ['"VS Code Modern Icons"', '"Modern Icons"'],
  ],
  [extensionsDir + "theme-seti/package.nls.json"]: [
    ['"Seti (Visual Studio Code)"', '"Seti"'],
  ],
  [extensionsDir + "typescript-language-features/package.nls.json"]: [
    "Defaults to use VS Code's locale",
    "Use VS Code's configured display language",
    "rename or move a file in VS Code.",
    "Use VS Code's file watchers",
    "Requires that VS Code is running",
    "if you want VS Code to detect",
    "Make the most of Visual Studio Code's",
    "by using VS Code's debugger",
    "in Node.js with Visual Studio Code.",
    "JavaScript, Node.js, and VS Code?",
    "Node.js in Visual Studio Code.",
  ],
  [extensionsDir + "typescript-language-features/src/tsconfig.ts"]: [
    "Please open a folder in VS Code",
  ],
  [extensionsDir +
  "typescript-language-features/src/tsServer/versionManager.ts"]: [
    "Use VS Code's Version",
  ],
  [extensionsDir +
  "typescript-language-features/src/tsServer/versionProvider.electron.ts"]: [
    "VS Code\\'s tsserver was deleted",
    "Please reinstall VS Code.",
  ],
  [extensionsDir +
  "typescript-language-features/src/typescriptServiceClient.ts"]: [
    "filing an issue against VS Code.",
  ],
};

// First launch reads these before any extension has contributed its defaults, so
// without them a new user can be asked to sign in to GitHub Copilot.
export const defaultPatches = {
  [contribDir + "welcomeGettingStarted/browser/gettingStarted.contribution.ts"]:
    [
      [
        "default: true,\n\t\t\ttags: ['experimental'],\n\t\t\tdescription: localize('workbench.welcomePage.experimentalOnboarding'",
        "default: false,\n\t\t\ttags: ['experimental'],\n\t\t\tdescription: localize('workbench.welcomePage.experimentalOnboarding'",
      ],
      ["'default': 'welcomePage'", "'default': 'none'"],
    ],
  // Turning this off after launch makes the editor ask for a restart.
  [vsDir + "workbench/services/assignment/common/assignmentService.ts"]: [
    [
      "from a Microsoft online service.\"),\n\t\t\t'default': true,",
      "from a Microsoft online service.\"),\n\t\t\t'default': false,",
    ],
  ],
  // The agent needs a trusted folder, so ask the first time one is opened.
  [contribDir + "workspace/browser/workspace.contribution.ts"]: [
    [
      "[WORKSPACE_TRUST_STARTUP_PROMPT]: {\n\t\t\t\ttype: 'string',\n\t\t\t\tdefault: 'never',",
      "[WORKSPACE_TRUST_STARTUP_PROMPT]: {\n\t\t\t\ttype: 'string',\n\t\t\t\tdefault: 'once',",
    ],
  ],
  [contribDir + "chat/browser/chat.shared.contribution.ts"]: [
    [
      'including chat and inline suggestions."),\n\t\t\tdefault: false,',
      'including chat and inline suggestions."),\n\t\t\tdefault: true,',
    ],
  ],
};

export async function brandEditor(src, patches = brandPatches) {
  for (const [file, edits] of Object.entries(patches)) {
    const target = path.join(src, file);
    let text = await fs.readFile(target, "utf8");
    for (const edit of edits) {
      const [search, replacement] =
        typeof edit === "string" ? [edit, brandText(edit)] : edit;
      if (!text.includes(search))
        throw Error(
          `Review the crackedcode branding of ${file} against the Code - OSS source pin: ${JSON.stringify(search)} is missing.`,
        );
      text = text.replaceAll(search, replacement);
    }
    await fs.writeFile(target, text);
  }
}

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
    win32DirName: "crackedcode",
    win32NameVersion: "crackedcode",
    win32RegValueName: "crackedcode",
    win32ShellNameShort: "&crackedcode",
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
  const keymap = product.onboardingKeymaps?.find((k) => k.id === "vscode");
  if (keymap?.label !== "VS Code")
    throw Error(
      "Review the default keymap label against the Code - OSS source pin.",
    );
  keymap.label = BRAND;
  await fs.writeFile(file, JSON.stringify(product, null, 2));
  await brandEditor(src);
  await brandEditor(src, defaultPatches);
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
  // npm ci installs every directory in build/npm/dirs.ts. Copilot, the test
  // extensions, the test suites and VS Code's own repo tooling never ship (the
  // build excludes them), but installing them was over half of the build time.
  const dirsFile = path.join(src, "build/npm/dirs.ts");
  let dirs = await fs.readFile(dirsFile, "utf8");
  for (const dir of [
    "extensions/copilot",
    "extensions/vscode-api-tests",
    "extensions/vscode-colorize-tests",
    "extensions/vscode-colorize-perf-tests",
    "extensions/vscode-test-resolver",
    "test/automation",
    "test/integration/browser",
    "test/monaco",
    "test/smoke",
    "test/scenario",
    "test/mcp",
    ".vscode/extensions/vscode-selfhost-import-aid",
    ".vscode/extensions/vscode-selfhost-test-provider",
    ".vscode/extensions/vscode-extras",
    ".vscode/extensions/vscode-pr-pinger",
  ]) {
    const line = `\n\t'${dir}',`;
    if (dirs.split(line).length !== 2)
      throw Error(
        "Review the skipped install directories against the Code - OSS source pin.",
      );
    dirs = dirs.replace(line, "");
  }
  await fs.writeFile(dirsFile, dirs);
  for (const [icon, target] of [
    ["icon.icns", "resources/darwin/code.icns"],
    ["icon.ico", "resources/win32/code.ico"],
    ["icon.png", "resources/linux/code.png"],
  ])
    await fs.copyFile(path.join("workbench", icon), path.join(src, target));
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

// Everything the editor compile depends on. The crackedcode extension and the
// model runtimes are added afterwards, so changing them reuses the compile.
export async function editorKey(root) {
  const { commit } = JSON.parse(
    await fs.readFile(path.join(root, "workbench/source.json"), "utf8"),
  );
  const hash = createHash("sha256");
  for (const file of [
    "scripts/source-workbench.mjs",
    "scripts/node-support.mjs",
    "workbench/icon.icns",
    "workbench/icon.ico",
    "workbench/icon.png",
    ".node-version",
  ])
    hash.update(await fs.readFile(path.join(root, file)));
  return `editor-${process.platform}-${process.arch}-${commit.slice(0, 12)}-${hash.digest("hex").slice(0, 16)}`;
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
  // CI keeps the compiled editor between releases. User installs always compile.
  const cache = process.env.CRACKEDCODE_EDITOR_CACHE;
  const output = "VSCode-" + target;
  if (
    cache &&
    (await fs.access(path.join(cache, output)).then(
      () => true,
      () => false,
    ))
  ) {
    console.log("Using the cached editor compile");
    await fs.cp(cache, work, { recursive: true, verbatimSymlinks: true });
    return finishWorkbench(root, work, config);
  }
  if (process.platform === "win32") await configureWindowsSdk();
  const npm = await npmCli();
  const src = path.join(work, "vscode");
  await run("git", [
    "-c",
    "core.autocrlf=false",
    // The source patches match across lines, so Windows needs LF too.
    "-c",
    "core.eol=lf",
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
  if (cache) {
    await fs.cp(path.join(work, output), path.join(cache, output), {
      recursive: true,
      verbatimSymlinks: true,
    });
    // Linux reads the pinned Electron version from here.
    await fs.mkdir(path.join(cache, "vscode"), { recursive: true });
    await fs.copyFile(
      path.join(src, ".npmrc"),
      path.join(cache, "vscode/.npmrc"),
    );
  }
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
  const defaults = path.join(resources, "app/extensions/crackedcode-defaults");
  await fs.mkdir(defaults, { recursive: true });
  await fs.writeFile(
    path.join(defaults, "package.json"),
    JSON.stringify(await defaultsManifest(root), null, 2),
  );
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
  for (const name of [
    "source-paths.mjs",
    "source-update.mjs",
    "app-launcher.mjs",
  ])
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

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log("key=" + (await editorKey(process.cwd())));
