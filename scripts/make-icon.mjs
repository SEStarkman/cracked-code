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
// Windows icons can hold PNG images directly.
const images = await Promise.all(
  [16, 32, 128, 256].map(async (size) => ({
    size,
    data: await fs.readFile(`.tmp/icon.iconset/icon_${size}x${size}.png`),
  })),
);
const header = Buffer.alloc(6 + 16 * images.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
let offset = header.length;
images.forEach(({ size, data }, i) => {
  const at = 6 + 16 * i;
  // 256 is written as 0.
  header.writeUInt8(size % 256, at);
  header.writeUInt8(size % 256, at + 1);
  header.writeUInt16LE(1, at + 4);
  header.writeUInt16LE(32, at + 6);
  header.writeUInt32LE(data.length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += data.length;
});
await fs.writeFile(
  "workbench/icon.ico",
  Buffer.concat([header, ...images.map((image) => image.data)]),
);
await fs.copyFile(".tmp/icon.iconset/icon_512x512.png", "workbench/icon.png");
console.log("Created workbench/icon.icns, icon.ico and icon.png");
