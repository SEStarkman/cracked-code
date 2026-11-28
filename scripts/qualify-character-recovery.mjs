import {candidateApp,requireQaInput} from "./qa-inputs.mjs";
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
const originRoot=requireQaInput(process.argv[4],"previous isolated character QA run");
if (!cache) throw Error("Pass the verified native models directory");
const root = path.resolve(".tmp/character-recovery-ui-" + Date.now()),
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
await fs.writeFile(".tmp/character-recovery-ui-latest-root.txt", root);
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


const originReport=JSON.parse(await fs.readFile(path.join(originRoot,'report.json'),'utf8'));
const trainingCode=async app=>{const source=await fs.readFile(path.join(app,'Contents/Resources/app/extensions/crackedcode-local/server/training/worker.py'),'utf8');return source.slice(source.indexOf('def train():'),source.indexOf('def convert():'));};
assert.equal(await trainingCode(app),await trainingCode(originReport.app),'Do not reuse optimizer acceptance when training code changed');
report.qualificationMode='Fresh setup UI + update/recovery of a completed 500-step synthetic character run; updated inference and video on this exact bundle';
report.trainingOrigin={report:path.join(originRoot,'report.json'),bundleSha256:originReport.bundleSha256,checks:originReport.checks,unchangedTrainingFunction:true};
report.checks.resumedOptimizerProgress=originReport.checks.resumedOptimizerProgress;
try{
  await launch();await create();await frame.getByRole('button',{name:'Train character',exact:true}).click();
  const dialog=frame.getByRole('dialog',{name:'Train character'}),fixture=JSON.parse(await fs.readFile('.tmp/training-fixture.json','utf8'));
  await dialog.getByRole('textbox',{name:'Character name'}).fill('Draft retention test');
  await dialog.getByLabel('Upload face photos',{exact:true}).setInputFiles(fixture.face[0].file);await dialog.getByAltText('Face photo 1',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'Download tools',exact:true}).click();await dialog.getByRole('button',{name:'Pause download',exact:true}).waitFor();await dialog.getByRole('button',{name:'Pause download',exact:true}).click();await dialog.getByRole('button',{name:'Resume download',exact:true}).waitFor({timeout:30000});
  await dialog.screenshot({path:path.join(root,'fresh-setup.png')});await frame.getByRole('button',{name:'Close character training'}).click();await frame.getByRole('button',{name:'Train character',exact:true}).click();assert.equal(await frame.getByRole('textbox',{name:'Character name'}).inputValue(),'Draft retention test');await frame.getByAltText('Face photo 1',{exact:true}).waitFor();report.checks.freshCombinedDownloadsAndRetainedPhotoDraft=true;await save();await quit();
  for(const [flag,value]of [['--user-data-dir',path.join(originRoot,'profile')],['--shared-data-dir',path.join(originRoot,'shared')],['--extensions-dir',path.join(originRoot,'extensions')]])args[args.indexOf(flag)+1]=value;
  args[args.length-1]=path.join(originRoot,'workspace');
  report.media=path.join(originRoot,'profile/User/globalStorage/starklabs.crackedcode-local/media');
  await launch();await create();await frame.getByRole('button',{name:'Train character',exact:true}).click();
  const paused=await trainingJob();assert.ok(['paused','failed','interrupted','complete'].includes(paused.status));assert.equal(paused.step,500);assert.equal(paused.photos.length,6);
  const trainLog=await fs.readFile(path.join(report.media,'native/training/jobs',paused.id,'train.log'),'utf8');assert.match(trainLog,/"trained": true, "step": 500/);report.checks.real500StepTrainingOrigin=true;
  if(paused.status!=='complete'){await frame.getByRole('button',{name:'Resume',exact:true}).click();}
  console.log('Validating completed optimizer checkpoint and local media update:',root);
  const trained=await waitTraining(j=>j?.status==='complete',1500);assert.equal(trained.step,500);assert.equal(trained.adapter.tensors,40);assert.equal(trained.identity.passed,true);assert.equal(trained.previews.length,2);report.trained=trained;report.checks.actual500StepTrainingAndAllTensorValidation=true;report.checks.completedCheckpointAndPortraitValidationRecovered=true;report.validationOrigin={completedAt:trained.completedAt,reusedPublishedCharacter:paused.status==='complete',note:'The 500-step optimizer checkpoint and completed portrait diagnostic are recovered from the persisted character. New inference in this exact bundle separately checks all adapter tensors and renders a novel image and video.'};await save();await sleep(2500);await frame.getByRole('dialog',{name:'Train character'}).screenshot({path:path.join(root,'trained.png')});
  await frame.getByRole('button',{name:'Close character training'}).click();await frame.getByRole('combobox',{name:'Character',exact:true}).selectOption(trained.characterId);
  report.image=await generation('A full-body vertical portrait photograph of the same person in a green sweater, standing in a quiet art gallery, natural light.');assert.equal(report.image.adapter.sha256,trained.adapter.sha256);assert.equal(report.image.adapter.engine,'mlx');assert.equal(report.image.references.length,2);report.checks.trainedCharacterPlainEnglishImage=true;await frame.locator('.media-studio').screenshot({path:path.join(root,'character-image.png')});await save();
  await frame.getByRole('tab',{name:'Video',exact:true}).click();const advanced=frame.locator('.media-advanced');await advanced.locator('summary').click();for(const [name,value]of Object.entries({Width:512,Height:320,Seed:79}))await frame.getByRole('spinbutton',{name,exact:true}).fill(String(value));await advanced.locator('summary').click();
  report.video=await generation('A 6 second medium close-up video of the same person standing in a sunlit garden, gently smiling and looking at the camera, wearing a teal shirt, natural subtle movement.');assert.equal(report.video.outputs[0].mime,'video/mp4');assert.equal(report.video.shots.reduce((s,a)=>s+a.seconds,0),6);assert.equal(report.video.fps,24);assert.equal(report.video.model,'ltx');report.checks.realSixSecondMultiShotVideo=true;await frame.getByLabel('Generated video').waitFor();await frame.getByLabel('Generated video').evaluate(v=>v.play());await frame.locator('.media-studio').screenshot({path:path.join(root,'long-video.png')});await save();
  await frame.getByRole('button',{name:'Train character',exact:true}).click();await page.setViewportSize({width:650,height:1000});await sleep(500);const bounds=await frame.getByRole('dialog',{name:'Train character'}).evaluate(el=>({scroll:el.scrollWidth,client:el.clientWidth,width:innerWidth}));assert.ok(bounds.scroll<=bounds.client+1);await frame.getByRole('dialog',{name:'Train character'}).screenshot({path:path.join(root,'narrow.png')});report.checks.narrowTrainingDialog=bounds;await save();
  await quit();await launch();await create();const history=await rpc('/media/native/jobs');assert.ok(history.characters.some(c=>c.id===trained.characterId&&c.training.sha256===trained.adapter.sha256));assert.ok(history.jobs.some(j=>j.id===report.video.id&&j.status==='complete'));report.checks.characterWeightsAndMediaAfterRestart=true;await quit();assert.equal(await bundleHash(app),report.bundleSha256);report.passed=true;report.completedAt=new Date().toISOString();await save();console.log('Character recovery + media acceptance passed:',root);
}catch(e){report.error=e.stack;await save();console.error(e.stack);process.exitCode=1;}finally{await quit();if(child?.exitCode===null)child.kill('SIGTERM');await log.close();}
