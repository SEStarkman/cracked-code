// Live diagnostics for installed MLX models. This does not certify general coding quality.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
const root = path.resolve(".tmp/mlx-models-" + Date.now());
await fs.mkdir(root, { recursive: true });
process.env.CRACKEDCODE_DATA_DIR = root + "/state";
const { discoverModels, loadModel, stopModel } =
  await import("../server/models.mjs");
const { ensureMLX, mlxManifest } = await import("../server/mlx-runtime.mjs");
const { completion } = await import("../server/completion.mjs");
const python = await ensureMLX(),
  imagePath = root + "/vision.png";
execFileSync(
  python,
  [
    "-I",
    "-c",
    'from PIL import Image,ImageDraw; import sys; im=Image.new("RGB",(640,400),"white"); d=ImageDraw.Draw(im); d.rectangle((65,60,245,240),fill="red"); d.ellipse((380,60,560,240),fill="blue"); d.text((270,290),"73",fill="black",font_size=64); im.save(sys.argv[1])',
    imagePath,
  ],
  { env: { PATH: "/usr/bin:/bin" } },
);
const image = (await fs.readFile(imagePath)).toString("base64");
const sourceFiles = [
  "mlx-worker.py",
  "mlx-runtime.mjs",
  "mlx-runtime.json",
  "mlx-models.mjs",
  "models.mjs",
  "completion.mjs",
  "context.mjs",
];
const report = {
  startedAt: new Date().toISOString(),
  runtime: mlxManifest.version,
  checks:
    "Actual inference, structured tool format and image understanding. Tools are inspected, not executed. Native reviewed edits are qualified separately.",
  source: Object.fromEntries(
    await Promise.all(
      sourceFiles.map(async (f) => [
        f,
        crypto
          .createHash("sha256")
          .update(await fs.readFile("server/" + f))
          .digest("hex"),
      ]),
    ),
  ),
  models: [],
};
const save = () =>
  fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2));
const requested = process.argv.slice(2),
  signal = new AbortController().signal;
const tools = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a workspace file",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
    },
  },
];
const ask = (endpoint, messages, tools = []) =>
  completion(
    endpoint,
    messages,
    tools,
    signal,
    () => {},
    () => {},
    { fitContext: true },
  );
try {
  for (const m of (await discoverModels()).filter(
    (m) =>
      m.format === "MLX" &&
      (!requested.length || requested.includes(m.filename)),
  )) {
    const r = { name: m.filename, architecture: m.architecture };
    report.models.push(r);
    console.log("Testing", m.filename);
    try {
      const a = await loadModel(m.id);
      r.loaded = true;
      const c = await ask(a.endpoint, [
        { role: "user", content: "What is 7 plus 5? Reply briefly." },
      ]);
      assert.match(c.content, /12/);
      r.chat = c.content;
      const t = await ask(
        a.endpoint,
        [
          {
            role: "user",
            content:
              "Use read_file to inspect math.js. Do not answer without calling the tool.",
          },
        ],
        tools,
      );
      assert.equal(t.tool_calls[0]?.function.name, "read_file");
      assert.equal(
        JSON.parse(t.tool_calls[0].function.arguments).path,
        "math.js",
      );
      r.structuredTool = true;
      if (m.vision) {
        const v = await ask(a.endpoint, [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Name both shapes and their colors from left to right, and the printed number below them.",
              },
              {
                type: "image_url",
                image_url: { url: "data:image/png;base64," + image },
              },
            ],
          },
        ]);
        for (const expected of [/red/i, /blue/i, /square/i, /circle/i, /73/])
          assert.match(v.content, expected);
        r.vision = v.content;
      }
      r.passed = true;
    } catch (e) {
      r.error = e.message;
    } finally {
      await stopModel();
      await save();
    }
  }
  assert.ok(report.models.length, "No requested MLX models were discovered");
  report.passed = report.models.every((m) => m.passed);
  await save();
  console.log(root + "/report.json");
  if (!report.passed) process.exitCode = 1;
} finally {
  await stopModel();
  await save();
}
