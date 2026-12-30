// Runs only in the installer's temporary, isolated editor profile.
const fs = require("node:fs/promises");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
exports.verify = async (context, vscode, models) => {
  const result = {
    nonce: process.env.CRACKEDCODE_SOURCE_PROBE,
    version: context.extension.packageJSON.version,
  };
  try {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) throw Error("The test workspace did not open.");
    const uri = vscode.Uri.joinPath(folder.uri, "smoke.js");
    await vscode.workspace.fs.writeFile(uri, Buffer.from("const n = 1;"));
    const editor = await vscode.window.showTextDocument(
      await vscode.workspace.openTextDocument(uri),
    );
    const changed = await editor.edit((edit) =>
      edit.replace(new vscode.Range(0, 10, 0, 11), "2"),
    );
    if (
      !changed ||
      !(await editor.document.save()) ||
      Buffer.from(await vscode.workspace.fs.readFile(uri)).toString() !==
        "const n = 2;"
    )
      throw Error("Editing and saving a project file failed.");
    await vscode.commands.executeCommand("crackedcode.modelLibrary.focus");
    const catalog = await models.modelCatalog();
    if (!catalog.assets.runtime || !catalog.entries.length)
      throw Error("The model library or its native runtime is missing.");
    if (
      process.env.CRACKEDCODE_QUALIFY_CODING === "1" &&
      catalog.hardware.memoryGB < 8
    ) {
      const entry = catalog.entries.find((entry) => entry.id === "qwen3-06b");
      if (entry?.compatible || !entry?.unavailable?.includes("8 GB"))
        throw Error("The library did not identify insufficient system RAM.");
      try {
        await models.installCatalogModel("qwen3-06b");
        throw Error("Installed on unsupported hardware");
      } catch (error) {
        if (!error.message.includes("8 GB")) throw error;
      }
      result.hardwareRefusal = true;
    } else if (process.env.CRACKEDCODE_QUALIFY_CODING === "1") {
      const item = await models.installCatalogModel("qwen3-06b");
      const deadline = Date.now() + 900000;
      let model;
      while (Date.now() < deadline) {
        if (item.error) throw Error(item.error);
        model = (await models.discoverModels()).find(
          (m) => m.filename === item.filename && item.status === "complete",
        );
        if (model) break;
        await sleep(1000);
      }
      if (!model) throw Error("Verified model download did not complete.");
      const active = await models.loadModel(model.id);
      // Exercise the same template, token budgeting and streaming path as chat.
      const { completion } = await import(
        pathToFileURL(
          path.join(context.extensionPath, "server", "completion.mjs"),
        ).href
      );
      const reply = await completion(
        active.endpoint,
        [
          {
            role: "user",
            content:
              "Complete this JavaScript function. Return only a single line of code: function twice(n) { return",
          },
        ],
        [],
        AbortSignal.timeout(120000),
        () => {},
        undefined,
        { fitContext: true, temperature: 0, maxTokens: 128 },
      );
      if (!/(?:n\s*\*\s*2|2\s*\*\s*n|n\s*\+\s*n)/.test(reply.content))
        throw Error("The local model did not complete the coding example.");
      result.coding = true;
    }
  } catch (error) {
    result.error = error.message;
  } finally {
    await models.stopModel();
  }
  await fs.mkdir(context.globalStorageUri.fsPath, { recursive: true });
  await fs.writeFile(
    path.join(context.globalStorageUri.fsPath, "source-probe.json"),
    JSON.stringify(result),
  );
};
