import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";

export async function copyProductionDependencies(root, destination) {
  root = await fs.realpath(root);
  const result = spawnSync("npm", ["ls", "--omit=dev", "--all", "--json"], {
    cwd: root,
    encoding: "utf8",
  });
  let tree;
  try {
    tree = JSON.parse(result.stdout);
  } catch {
    throw Error(
      "Cannot inspect runtime dependencies. Run npm ci before building.",
    );
  }
  function clean(node) {
    if (node.extraneous || node.invalid || node.missing) return false;
    return Object.values(node.dependencies || {}).every(clean);
  }
  if (result.status !== 0 || !clean(tree))
    throw Error(
      "Runtime dependencies contain missing, invalid or extraneous packages. Run npm ci before building; unrelated local packages are never bundled.",
    );
  const paths = spawnSync("npm", ["ls", "--omit=dev", "--parseable", "--all"], {
    cwd: root,
    encoding: "utf8",
  });
  if (paths.status !== 0)
    throw Error(
      "Cannot enumerate runtime dependencies. Run npm ci before building.",
    );
  const modules = path.join(root, "node_modules"),
    copied = [];
  async function safeLinks(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = await fs.realpath(file).catch(() => null);
        if (
          !target ||
          !(target === modules || target.startsWith(modules + path.sep))
        )
          throw Error(
            "Runtime dependency has an escaping or broken symlink. Use a clean npm ci installation.",
          );
      } else if (entry.isDirectory()) await safeLinks(file);
    }
  }
  for (const dep of paths.stdout
    .trim()
    .split("\n")
    .filter((p) => p !== root)
    .sort((a, b) => a.length - b.length)) {
    if (copied.some((p) => dep.startsWith(p + path.sep))) continue;
    const relative = path.relative(root, dep);
    if (relative.startsWith("..") || path.isAbsolute(relative))
      throw Error("Runtime dependency escaped the source tree");
    await safeLinks(dep);
    await fs.cp(dep, path.join(destination, relative), {
      recursive: true,
      verbatimSymlinks: true,
    });
    copied.push(dep);
  }
  return copied.length;
}
