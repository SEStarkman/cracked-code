import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaultsManifest,
  workbenchManifest,
} from "../scripts/workbench-manifest.mjs";

test("editor defaults stay on in an untrusted folder", async () => {
  const agent = await workbenchManifest();
  const defaults = await defaultsManifest();
  // The editor disables extensions with code until the folder is trusted.
  assert.equal(agent.capabilities.untrustedWorkspaces.supported, false);
  assert.equal(agent.contributes.configurationDefaults, undefined);
  for (const key of ["main", "browser", "activationEvents"])
    assert.equal(defaults[key], undefined, key);
  const settings = defaults.contributes.configurationDefaults;
  assert.equal(settings["chat.disableAIFeatures"], true);
  assert.equal(settings["workbench.startupEditor"], "none");
  assert.equal(defaults.version, agent.version);
  assert.match(
    defaults.contributes.viewsWelcome[0].contents,
    /command:workbench\.trust\.manage/,
  );
});

test("every menu command is declared", async () => {
  const { commands, menus } = (await workbenchManifest()).contributes;
  const declared = new Set(commands.map((c) => c.command));
  for (const item of Object.values(menus).flat())
    assert.ok(declared.has(item.command), item.command);
});
