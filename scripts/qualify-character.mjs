import {candidateApp} from "./qa-inputs.mjs";
// Native UI + actual bundled diffusion inference. Model cache must contain verified pinned packs.
import fs from "node:fs/promises";
import path from "node:path";
import { constants } from "node:fs";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { bundleHash } from "./artifact.mjs";
const source = path.resolve(
    process.argv[2] || candidateApp,
  ),
  cache = process.argv[3];
if (!cache) throw Error("Pass the verified native models directory");
const root = path.resolve(".tmp/character-ui-" + Date.now()),
  app = path.join(root, "Applications/crackedcode.app"),
  workspace = path.join(root, "workspace"),
  profile = path.join(root, "profile"),
  media = path.join(
    profile,
    "User/globalStorage/starklabs.crackedcode-local/media",
  );
await fs.cp(source, app, {
  recursive: true,
  verbatimSymlinks: true,
  mode: constants.COPYFILE_FICLONE,
});
await fs.mkdir(workspace);
await fs.writeFile(
  path.join(workspace, "app.ts"),
  "export const nativeMediaTest = true;\n",
);
await fs.writeFile(".tmp/character-ui-latest-root.txt", root);
const report = {
    root,
    app,
    bundleSha256: await bundleHash(app),
    startedAt: new Date().toISOString(),
    checks: {},
  },
  save = () =>
    fs.writeFile(
      path.join(root, "report.json"),
      JSON.stringify(report, null, 2),
    ),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser, page, frame, child;
const log = await fs.open(path.join(root, "app.log"), "a"),
  port = 9358,
  args = [
    "--user-data-dir",
    profile,
    "--shared-data-dir",
    path.join(root, "shared"),
    "--extensions-dir",
    path.join(root, "extensions"),
    "--skip-welcome",
    "--skip-release-notes",
    "--disable-workspace-trust",
    "--remote-debugging-port=" + port,
    workspace,
  ];
async function launch() {
  child = spawn(path.join(app, "Contents/MacOS/VSCodium"), args, {
    env: { ...process.env, CRACKEDCODE_ISOLATED: "1", PATH: "/usr/bin:/bin" },
    stdio: ["ignore", log.fd, log.fd],
  });
  for (let i = 0; i < 200 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
    } catch {
      await sleep(100);
    }
  }
  assert.ok(browser);
  for (let i = 0; i < 200 && !page; i++) {
    page = browser.contexts()[0].pages()[0];
    if (!page) await sleep(100);
  }
  assert.ok(page);
  let ready = false;
  for (let i = 0; i < 200 && !ready; i++) {
    for (const f of page.frames())
      if (
        await f
          .locator('textarea[aria-label="Message crackedcode"]')
          .count()
          .catch(() => 0)
      )
        ready = true;
    if (!ready) await sleep(100);
  }
  assert.ok(ready);
}
async function create() {
  await page.bringToFront();
  await page
    .getByRole("button", { name: /Create Image or Video/ })
    .first()
    .click();
  for (let i = 0; i < 200 && !frame; i++) {
    for (const f of page.frames())
      if (
        await f
          .locator(".media-studio")
          .count()
          .catch(() => 0)
      )
        frame = f;
    if (!frame) await sleep(100);
  }
  assert.ok(frame);
  await frame.getByRole("status").filter({ hasText: "On device" }).waitFor();
}
async function quit() {
  if (browser) {
    try {
      await (await browser.newBrowserCDPSession()).send("Browser.close");
    } catch {}
    await browser.close().catch(() => {});
    browser = page = frame = null;
  }
  await sleep(1000);
}
async function rpc(route) {
  return frame.evaluate(
    async (route) => await (await fetch("/api" + route)).json(),
    route,
  );
}

async function trainingJob(){return (await rpc("/media/training/status")).jobs[0];}
async function waitTraining(predicate,limit=300){for(let i=0;i<limit;i++){const j=await trainingJob();if(j?.status==='failed')throw Error(j.error);if(predicate(j))return j;await sleep(2000);}throw Error('Training wait timed out');}
async function generation(prompt){const before=new Set((await rpc('/media/native/jobs')).jobs.map(j=>j.id));await frame.getByRole('textbox',{name:'Creation prompt'}).fill(prompt);await frame.getByRole('button',{name:'Generate',exact:true}).click();let id;for(let i=0;i<900;i++){const jobs=(await rpc('/media/native/jobs')).jobs;const j=id?jobs.find(j=>j.id===id):jobs.find(j=>j.prompt===prompt&&!before.has(j.id));if(j)id=j.id;if(j?.status==='failed')throw Error(j.error);if(j?.status==='cancelled')throw Error('Generation cancelled');if(j?.stage==='Decoding video')report.checks.liveDecodingPhase=true;if(j?.status==='complete')return j;await sleep(2000);}throw Error('Generation timed out');}
try{
  // Fresh install: one download action covers image + training dependencies, and closing
  // the form must not discard already uploaded photos or the name.
  await launch();await create();await frame.getByRole('button',{name:'Train character',exact:true}).click();
  const firstDialog=frame.getByRole('dialog',{name:'Train character'}),firstPhotos=JSON.parse(await fs.readFile('.tmp/training-fixture.json','utf8'));
  await firstDialog.getByRole('textbox',{name:'Character name'}).fill('Draft retention test');
  await firstDialog.getByLabel('Upload face photos',{exact:true}).setInputFiles(firstPhotos.face[0].file);
  await firstDialog.getByAltText('Face photo 1',{exact:true}).waitFor();
  await firstDialog.getByRole('button',{name:'Download tools',exact:true}).click();
  await firstDialog.getByRole('button',{name:'Pause download',exact:true}).waitFor();
  await firstDialog.getByRole('button',{name:'Pause download',exact:true}).click();
  await firstDialog.getByRole('button',{name:'Resume download',exact:true}).waitFor({timeout:30000});
  await firstDialog.screenshot({path:path.join(root,'fresh-setup.png')});
  await frame.getByRole('button',{name:'Close character training'}).click();await frame.getByRole('button',{name:'Train character',exact:true}).click();
  assert.equal(await frame.getByRole('textbox',{name:'Character name'}).inputValue(),'Draft retention test');await frame.getByAltText('Face photo 1',{exact:true}).waitFor();report.checks.freshCombinedDownloadsAndRetainedPhotoDraft=true;await save();
  await quit();
  await fs.mkdir(path.dirname(path.join(media,'native')),{recursive:true});
  await fs.cp(path.resolve(cache),path.join(media,'native'),{recursive:true,verbatimSymlinks:true,mode:constants.COPYFILE_FICLONE});
  const packs=JSON.parse(await fs.readFile('server/native-media-catalog.json','utf8')),trainPacks=JSON.parse(await fs.readFile('server/training-model-catalog.json','utf8'));
  for(const [catalog,base] of [[packs,path.join(media,'native/models')],[trainPacks,path.join(media,'native/training/models')]])for(const p of catalog)for(const a of p.files){const f=path.join(base,p.id,a.filename),r=JSON.parse(await fs.readFile(f+'.verified.json','utf8'));assert.equal(r.sha256,a.sha256);assert.equal((await fs.stat(f)).size,a.size);await fs.writeFile(f+'.verified.json',JSON.stringify({sha256:a.sha256,mtime:(await fs.stat(f)).mtimeMs}));}
  await launch();await create();
  await frame.getByRole('button',{name:'Train character',exact:true}).click();
  const dialog=frame.getByRole('dialog',{name:'Train character'});await dialog.waitFor();
  await dialog.getByRole('textbox',{name:'Character name'}).fill('Auburn training acceptance');
  const photos=JSON.parse(await fs.readFile('.tmp/training-fixture.json','utf8'));
  await dialog.getByLabel('Upload face photos',{exact:true}).setInputFiles(photos.face.map(p=>p.file));
  await dialog.getByAltText('Face photo 3',{exact:true}).waitFor({timeout:30000});
  await dialog.getByLabel('Upload full-body photos',{exact:true}).setInputFiles(photos.body.map(p=>p.file));
  await dialog.getByAltText('Full-body photo 3',{exact:true}).waitFor({timeout:30000});
  await dialog.screenshot({path:path.join(root,'photos.png')});
  report.checks.actualSixPhotoUpload=true;await save();
  await dialog.getByRole('button',{name:'Train character',exact:true}).click();
  const progressing=await waitTraining(j=>j?.status==='training'&&j.step>=10);
  report.checks.realOptimizerProgress=progressing.step;await dialog.screenshot({path:path.join(root,'training.png')});await save();
  await dialog.getByRole('button',{name:'Pause',exact:true}).click();
  const paused=await waitTraining(j=>j?.status==='paused');assert.ok(paused.step>=10);report.paused=paused;report.checks.cooperativeCheckpointPause=true;await save();
  await quit();await launch();await create();await frame.getByRole('button',{name:'Train character',exact:true}).click();
  const restored=await trainingJob();assert.equal(restored.id,paused.id);assert.equal(restored.status,'paused');assert.equal(restored.step,paused.step);report.checks.checkpointAfterRestart=true;
  await frame.getByRole('dialog',{name:'Train character'}).getByRole('button',{name:'Resume',exact:true}).click();
  const resumed=await waitTraining(j=>j?.status==='training'&&j.step>paused.step+3);report.checks.resumedOptimizerProgress=resumed.step;await save();console.log('Character training resumed from',paused.step,'to',resumed.step,'root',root);
  let last=0;
  const trained=await waitTraining(j=>{if(j?.step>=last+25){last=j.step;console.log('Optimizer',j.step,'/',j.steps,j.stage);}return j?.status==='complete';},1500);
  report.trained=trained;assert.equal(trained.step,500);assert.equal(trained.adapter.tensors,40);assert.equal(trained.previews.length,2);report.checks.actual500StepTrainingAndAllTensorValidation=true;
  await sleep(3000);await frame.getByRole('dialog',{name:'Train character'}).screenshot({path:path.join(root,'trained.png')});await save();
  await frame.getByRole('button',{name:'Close character training'}).click();
  await frame.getByRole('combobox',{name:'Character',exact:true}).selectOption(trained.characterId);
  report.image=await generation('The same person in a green sweater, standing in a quiet art gallery, full-body photograph, natural light.');
  assert.equal(report.image.adapter.sha256,trained.adapter.sha256);assert.equal(report.image.outputs[0].mime,'image/png');report.checks.trainedCharacterPlainEnglishImage=true;await frame.locator('.media-studio').screenshot({path:path.join(root,'character-image.png')});await save();
  await frame.getByRole('tab',{name:'Video',exact:true}).click();
  const advanced=frame.locator('.media-advanced');await advanced.locator('summary').click();for(const [name,value]of Object.entries({Width:512,Height:320,Seed:79}))await frame.getByRole('spinbutton',{name,exact:true}).fill(String(value));await advanced.locator('summary').click();
  report.video=await generation('A 6 second medium close-up video of the same person standing in a sunlit garden, gently smiling and looking at the camera, natural subtle movement.');assert.equal(report.video.outputs[0].mime,'video/mp4');assert.equal(report.video.shots.reduce((s,a)=>s+a.seconds,0),6);report.checks.realSixSecondMultiShotVideo=true;
  await frame.getByLabel('Generated video').waitFor();await frame.getByLabel('Generated video').evaluate(v=>v.play());await frame.locator('.media-studio').screenshot({path:path.join(root,'long-video.png')});await save();
  await frame.getByRole('button',{name:'Train character',exact:true}).click();
  await page.setViewportSize({width:650,height:1000});await sleep(500);const bounds=await frame.getByRole('dialog',{name:'Train character'}).evaluate(el=>({scroll:el.scrollWidth,client:el.clientWidth,width:innerWidth}));assert.ok(bounds.scroll<=bounds.client+1);await frame.getByRole('dialog',{name:'Train character'}).screenshot({path:path.join(root,'narrow.png')});report.checks.narrowTrainingDialog=bounds;await save();
  await quit();await launch();await create();const history=await rpc('/media/native/jobs');assert.ok(history.characters.some(c=>c.id===trained.characterId&&c.training.sha256===trained.adapter.sha256));assert.ok(history.jobs.some(j=>j.id===report.video.id&&j.status==='complete'));report.checks.characterWeightsAndMediaAfterRestart=true;
  await quit();assert.equal(await bundleHash(app),report.bundleSha256);report.passed=true;report.completedAt=new Date().toISOString();await save();console.log('Character acceptance passed:',root);
}catch(e){report.error=e.stack;await save();console.error(e.stack);process.exitCode=1;}finally{await quit();if(child?.exitCode===null)child.kill('SIGTERM');await log.close();}
