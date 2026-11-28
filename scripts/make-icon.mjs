import { chromium } from "playwright";
import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
await fs.mkdir(".tmp/icon.iconset", { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1024, height: 1024 },
  deviceScaleFactor: 1,
});
await page.setContent(
  "<style>body{margin:0}</style>" +
    (await fs.readFile("workbench/icon.svg", "utf8")),
);
await page.screenshot({ path: ".tmp/icon-1024.png", omitBackground: true });
await browser.close();
for (const size of [16, 32, 128, 256, 512])
  for (const scale of [1, 2]) {
    const name = `.tmp/icon.iconset/icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`;
    execFileSync(
      "sips",
      [
        "-z",
        String(size * scale),
        String(size * scale),
        ".tmp/icon-1024.png",
        "--out",
        name,
      ],
      { stdio: "ignore" },
    );
  }
execFileSync("iconutil", [
  "-c",
  "icns",
  ".tmp/icon.iconset",
  "-o",
  "workbench/icon.icns",
]);
console.log("Created workbench/icon.icns");
