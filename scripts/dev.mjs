import { spawn } from "node:child_process";
const children = [
  spawn(process.execPath, ["server/index.mjs"], { stdio: "inherit" }),
  spawn("npm", ["run", "dev:web"], { stdio: "inherit" }),
];
for (const p of children)
  p.on("exit", (code) => {
    if (code) for (const child of children) child.kill("SIGTERM");
  });
for (const s of ["SIGINT", "SIGTERM"])
  process.on(s, () => {
    for (const p of children) p.kill(s);
    process.exit();
  });
