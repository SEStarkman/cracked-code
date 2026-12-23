import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  brandEditor,
  brandPatches,
  brandText,
  configureEditor,
  defaultPatches,
} from "../scripts/source-workbench.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pinned = JSON.parse(
  await fs.readFile(path.join(root, "workbench/source.json"), "utf8"),
).commit;
// A local checkout of the pinned source, e.g. left behind by a source build.
const checkouts = [
  process.env.CRACKEDCODE_VSCODE_SOURCE,
  path.join(root, ".tmp/source-build/vscode"),
];
try {
  const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  checkouts.push(
    path.join(path.resolve(root, common), "../.tmp/source-build/vscode"),
  );
} catch {}
const upstream = /VS ?[Cc]ode|Visual Studio Code|Code - OSS/;
// Upstream names that stay: identifiers, comments, translator notes, nls keys,
// links to the VS Code docs and text about the VS Code extension API.
const kept = [
  /^\s*(\/\/|\*|\/\*)/,
  /[\w.]VSCode|VSCode\w|^\s*VSCode = /g,
  /\/\/ VS Code default/,
  /localize\('VS Code for Web'/,
  /\[(Emmet|JavaScript) in VS Code\]/g,
  /the VS Code \[documentation\]/,
  /VS Code has lots of additional/,
  /VS Code extension tests/,
  /'VS Code HelpBook'/g,
  /internal command syntax for VS Code/,
];

function leftovers(text) {
  return text.split("\n").filter((line) => {
    if (kept[0].test(line)) return false;
    for (const pattern of kept.slice(1)) line = line.replace(pattern, "");
    return upstream.test(line);
  });
}

function readPinned(checkout, file) {
  return execFileSync("git", ["-C", checkout, "show", `${pinned}:${file}`], {
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

test("branding replaces displayed text and fails loudly on drift", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cc-branding-"));
  try {
    await fs.mkdir(path.join(dir, "src"));
    await fs.writeFile(
      path.join(dir, "src/a.ts"),
      `localize('k', "Get started with VS Code");\nlocalize('t', 'Theme for Visual Studio Code');\nIssueSource.VSCode;\n`,
    );
    await brandEditor(dir, {
      "src/a.ts": [
        "Get started with VS Code",
        ["'Theme for Visual Studio Code'", "'Theme'"],
      ],
    });
    assert.equal(
      await fs.readFile(path.join(dir, "src/a.ts"), "utf8"),
      `localize('k', "Get started with crackedcode");\nlocalize('t', 'Theme');\nIssueSource.VSCode;\n`,
    );
    await assert.rejects(
      brandEditor(dir, { "src/a.ts": ["Welcome to VS Code"] }),
      /branding of src\/a\.ts .*"Welcome to VS Code" is missing/,
    );
    assert.equal(
      brandText("Visual Studio Code, VS Code, VSCode and Code - OSS"),
      "crackedcode, crackedcode, crackedcode and crackedcode",
    );
    assert.deepEqual(
      leftovers('x = IssueSource.VSCode;\n"Relaunch VS Code"\n// VS Code'),
      ['"Relaunch VS Code"'],
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("pinned Code - OSS source ships crackedcode branding", async (t) => {
  const checkout = checkouts.find((dir) => {
    try {
      return dir && readPinned(dir, "product.json");
    } catch {
      return false;
    }
  });
  if (!checkout) return t.skip("pinned Code - OSS checkout is not available");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cc-branding-pin-"));
  const cwd = process.cwd();
  try {
    const files = [
      "product.json",
      "build/gulpfile.vscode.ts",
      "build/npm/dirs.ts",
      ...new Set([
        ...Object.keys(brandPatches),
        ...Object.keys(defaultPatches),
      ]),
    ];
    for (const file of files) {
      await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await fs.writeFile(path.join(dir, file), readPinned(checkout, file));
    }
    for (const os of ["darwin", "win32", "linux"])
      await fs.mkdir(path.join(dir, "resources", os), { recursive: true });
    process.chdir(root);
    await configureEditor(dir);

    const product = JSON.parse(
      await fs.readFile(path.join(dir, "product.json"), "utf8"),
    );
    for (const key of [
      "nameShort",
      "nameLong",
      "win32DirName",
      "win32NameVersion",
      "win32RegValueName",
    ])
      assert.equal(product[key], "crackedcode", key);
    assert.equal(product.win32ShellNameShort, "&crackedcode");
    for (const [file, edits] of Object.entries(defaultPatches)) {
      const text = await fs.readFile(path.join(dir, file), "utf8");
      for (const [search, replacement] of edits) {
        assert.ok(!text.includes(search), search);
        assert.equal(text.split(replacement).length, 2, replacement);
      }
    }
    const dirs = await fs.readFile(path.join(dir, "build/npm/dirs.ts"), "utf8");
    assert.ok(!dirs.includes("'extensions/copilot'"));
    assert.ok(!dirs.includes("'test/smoke'"));
    assert.ok(dirs.includes("'extensions/git'"));
    assert.equal(
      product.onboardingKeymaps.find((k) => k.id === "vscode").label,
      "crackedcode",
    );

    for (const [file, edits] of Object.entries(brandPatches)) {
      const text = await fs.readFile(path.join(dir, file), "utf8");
      if (file.endsWith(".json")) JSON.parse(text);
      for (const edit of edits) {
        const replacement =
          typeof edit === "string" ? brandText(edit) : edit[1];
        assert.ok(text.includes(replacement), `${file}: ${replacement}`);
      }
      assert.deepEqual(leftovers(text), [], file);
    }
    const welcome = await fs.readFile(
      path.join(
        dir,
        "src/vs/workbench/contrib/welcomeGettingStarted/common/gettingStartedContent.ts",
      ),
      "utf8",
    );
    assert.match(welcome, /"Get started with crackedcode"/);
  } finally {
    process.chdir(cwd);
    await fs.rm(dir, { recursive: true, force: true });
  }
});
