// Full PDF → registered HPGL → Plot flow with a private store and fake transport.
import {chromium,firefox} from 'playwright';
import {spawn,execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,rename} from 'node:fs/promises';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const root=resolve(import.meta.dirname,'../..');
await mkdir(root+'/build',{recursive:true});
const state=await mkdtemp(root+'/build/pdf-loaded-paper-');
const reserve=createServer();
await new Promise(r=>reserve.listen(0,'127.0.0.1',r));
const port=reserve.address().port;
await new Promise(r=>reserve.close(r));
const base=`http://127.0.0.1:${port}`,headers={'X-Plotline-Request':'1'};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const near=(actual,want)=>assert(Math.abs(actual-want)<1e-8,`${actual} != ${want}`);
const limits=[-7541,-5014,7542,5014];
async function controls(settings={}) {
  await writeFile(state+'/next.json',JSON.stringify({limits,delay_ms:0,...settings}));
  await rename(state+'/next.json',state+'/controls.json');
}
const fixture=async()=>JSON.parse(await readFile(state+'/fixture.json'));
const json=body=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
async function api(path,options={}) {
  const r=await fetch(base+path,{...options,headers:{...headers,...options.headers}});
  const data=await r.json();
  assert(r.ok,JSON.stringify(data));
  return data;
}
// Ink almost reaches the short edges. Fitting to the nominal profile alone
// overflows the simulated platen, even with the normal authoring inset.
const pdf=execFileSync(root+'/.venv/bin/python',['-c',`
import pymupdf as pdf,sys
doc=pdf.open()
mm=72/25.4
p=doc.new_page(width=272*mm,height=345*mm)
p.draw_rect(pdf.Rect(.25*mm,.25*mm,271.75*mm,344.75*mm),width=.358*mm)
sys.stdout.buffer.write(doc.tobytes())
`]);
await controls();
await writeFile(state+'/connection.json',JSON.stringify({fixture_dir:state,plotting_enabled:true}));
const server=spawn(root+'/controller/target/release/plotline-studios',[
  '--state',state+'/jobs','--listen',`127.0.0.1:${port}`,'--device-config',state+'/connection.json',
  '--device-helper',root+'/controller/scripts/fake-plotter.py',
],{env:{...process.env,PLOTLINE_PDF_PROJECT:root},stdio:['ignore','ignore','pipe']});
let logs='',browser;
server.stderr.on('data',data=>logs+=data);
try {
  for(let i=0;;i++){
    try {if((await fetch(base+'/api/status')).ok)break;} catch {}
    if(i>100)throw Error(logs);
    await sleep(50);
  }
  const inventory=await api('/api/carousel');
  inventory.slots[1]={state:'loaded',label:'Black',color:'#000000',width_mm:.358,speed_cm_s:5,force:4};
  await api('/api/carousel',{...json(inventory),method:'PUT'});
  const form=new FormData();
  form.append('document',new Blob([pdf]),'Border.pdf');
  const upload=await api('/api/v1/documents',{method:'POST',body:form});
  browser=await (process.env.PLOTLINE_BROWSER==='firefox'?firefox:chromium).launch();
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/pdf?document='+upload.id);
  const field=id=>page.locator('#'+id);
  await page.waitForFunction(()=>!document.getElementById('convert-button').disabled);
  const selection=()=>page.evaluate(()=>{
    const s=JSON.parse(sessionStorage.getItem('plotline-pdf-workspace'));
    return s.documents.find(e=>e.key===s.active).recipe.pages[0];
  });
  const caps=await api('/api/v1/capabilities');
  assert.equal(await field('media').inputValue(),'source','A custom PDF starts on its own sheet');
  assert.equal(await field('media').locator('option').count(),9,'Source and eight standard sheets');
  await field('turn-sheet').click();
  assert.equal(await field('media').inputValue(),'intent','A turned custom sheet stays distinct');
  const target=caps.media_profiles.findIndex(m=>m.id==='hp7585-tabloid-landscape');
  await field('media').selectOption(String(target));
  assert.equal(await field('media').locator('option').count(),9,'Changing paper drops the one-off row');
  await field('turn-sheet').click();
  await field('stroke-mode').selectOption('pen');
  const initial=await selection(),[w,h]=initial.source_size_mm;
  assert.equal(initial.target_media.orientation_deg,90);
  const position=async id=>{
    await field(id).click();
    await page.waitForFunction(()=>!document.getElementById('fit').disabled);
  };
  async function preview() {
    await field('convert-button').click();
    await page.waitForFunction(()=>!document.getElementById('update-plot').disabled,null,{timeout:60000});
    return (await api(upload.status_url)).draft.jobs[0].job_id;
  }
  assert(await field('use-loaded-paper').isChecked());
  await field('use-loaded-paper').uncheck();
  await position('fit-printable');
  near((await selection()).placement.scale,251.6/w);
  const old=await preview();
  assert.equal((await api('/api/device')).observation,null,'Opening and offline fitting never measure');
  const body={job_id:old,setup:await api('/api/jobs/'+old+'/setup')};
  const refused=await api('/api/plotter/check-paper',json(body));
  assert.match(refused.fit_error,/does not fit|footprint exceeds/);
  assert.match(refused.fit_error,/Fit to paper in PDF Studio/);
  assert.match(logs,/Paper check refused job/);
  const invalid=await fetch(base+'/api/plotter/check-paper',{
    ...json({...body,target_media:initial.target_media}),headers:{...headers,'Content-Type':'application/json'},
  });
  assert.equal(invalid.status,422);
  const badMedia={...initial.target_media,printable_rect_mm:[20,20,400,100]};
  const bad=await fetch(base+'/api/plotter/check-paper',{
    ...json({target_media:badMedia}),headers:{...headers,'Content-Type':'application/json'},
  });
  assert.equal(bad.status,422);
  assert.equal((await fixture()).opens,1);

  // A failed query cannot substitute either the nominal or the saved window.
  await field('use-loaded-paper').check();
  await field('scale').fill('0.9');
  await field('offset-x').fill('0.64');
  await field('offset-y').fill('2.69');
  const manual=await selection();
  near(manual.placement.offset_mm[0],16.256);near(manual.placement.offset_mm[1],68.326);
  assert(await field('convert').evaluate(f=>f.reportValidity()));
  await controls({offline:true});
  await position('fit');
  assert.match(await field('placement-status').textContent(),/Placement unchanged.*Uncheck/);
  assert.deepEqual(await selection(),manual);

  // Hold a real response until a later edit has superseded its request.
  await controls();
  let release;
  const hold=new Promise(r=>release=r);
  await page.route('**/api/plotter/check-paper',async route=>{
    const response=await route.fetch();await hold;await route.fulfill({response});
  },{times:1});
  const ready=page.waitForRequest('**/api/plotter/check-paper');
  await field('fit').click();
  await ready;
  assert(await field('convert-button').isDisabled());
  assert(await field('update-plot').isDisabled());
  for(const id of ['fit','fit-printable','center-paper','center'])assert(await field(id).isDisabled());
  await field('offset-y').fill('2.7');
  const sent=page.waitForResponse('**/api/plotter/check-paper');
  release();await sent;
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(r)));
  near((await selection()).placement.offset_mm[1],68.58);

  // An asymmetric reading must move the center. Rotation affects only the page.
  await controls({limits:[-7490,-4960,7520,5008]});
  await field('rotation').selectOption('90');
  await position('center');
  const centered=(await selection()).placement;
  assert.equal(centered.scale,.9);assert.equal(centered.rotation_deg,90);
  assert.match(await field('placement-status').textContent(),/extends beyond.*Fit to printable area/);
  near(centered.offset_mm[0],142.2-h*.45);near(centered.offset_mm[1],228.275-w*.45);
  await field('undo').click();near((await selection()).placement.offset_mm[1],68.58);
  await field('redo').click();assert.deepEqual((await selection()).placement,centered);
  // The same observation changes the safe area, never the center of the sheet.
  // The rotated page fits the nominal margins but crosses the measured left edge.
  await field('scale').fill('0.71');
  await position('center-paper');
  const onPaper=await selection();
  assert.deepEqual(onPaper.target_media,initial.target_media);
  assert.equal(onPaper.placement.scale,.71);assert.equal(onPaper.placement.rotation_deg,90);
  near(onPaper.placement.offset_mm[0],(279.4-h*.71)/2);
  near(onPaper.placement.offset_mm[1],(431.8-w*.71)/2);
  assert.match(await field('placement-status').textContent(),/Measured.*extends beyond.*Fit to paper/s);
  // The measured left edge is at 17.6 mm. Leave 1 mm inside that edge
  // and the same 18.6 mm margin on the opposite side of the sheet.
  await position('fit');
  const rotated=(await selection()).placement;
  near(rotated.scale,242.2/h);
  near(rotated.offset_mm[0],18.6);
  near(rotated.offset_mm[1],(431.8-w*rotated.scale)/2);
  assert.equal(rotated.rotation_deg,90);
  assert.doesNotMatch(await field('placement-status').textContent(),/extends beyond/);
  await field('undo').click();assert.deepEqual(await selection(),onPaper);
  await field('use-loaded-paper').uncheck();
  await position('center-paper');
  assert.deepEqual(await selection(),onPaper);
  assert(await field('placement-status').isHidden());
  await field('use-loaded-paper').check();
  await field('rotation').selectOption('0');
  // A valid but very narrow window can miss the physical center entirely.
  const previous=await selection();
  await controls({limits:[-7541,0,7542,5014]});
  await position('fit');
  assert.match(await field('placement-status').textContent(),/Placement unchanged.*paper center.*Fit to printable area/);
  assert.deepEqual(await selection(),previous);
  await position('fit-printable');
  near((await selection()).placement.scale,123.35/w);
  assert.doesNotMatch(await field('placement-status').textContent(),/unchanged|extends beyond/);
  await controls();
  await position('fit-printable');
  const printable=(await selection()).placement;
  near(printable.scale,248.7/w);
  near(printable.offset_mm[0],17.25);
  near(printable.offset_mm[1],227.9-h*printable.scale/2);
  await position('fit');
  const fitted=await selection(),scale=244.9/w;
  near(fitted.placement.scale,scale);
  near(fitted.placement.offset_mm[0],17.25);
  near(fitted.placement.offset_mm[1],215.9-h*scale/2);
  assert.deepEqual(fitted.target_media,initial.target_media);
  await position('center-paper');
  assert.deepEqual(await selection(),fitted);
  assert.doesNotMatch(await field('placement-status').textContent(),/extends beyond/);
  assert((await field('scale').inputValue()).length<=10);
  await page.locator('.studio-preferences').evaluate(e=>e.open=true);
  await field('paper-unit').selectOption('mm');
  await page.locator('.studio-preferences').evaluate(e=>e.open=false);
  assert.deepEqual(await selection(),fitted);
  assert.match(await field('placement-status').textContent(),/Measured 250.7 × 377.075 mm/);
  assert.match(await field('placement-status').textContent(),/250.7 × 376.95 mm/);
  assert.equal(await field('offset-y').inputValue(),String(Number(fitted.placement.offset_mm[1].toFixed(5))));
  await page.screenshot({path:state+'/measured.png'});
  await page.setViewportSize({width:412,height:880});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:state+'/narrow.png',fullPage:true});
  await page.setViewportSize({width:1440,height:1000});
  const job=await preview();
  assert.notEqual(job,old);
  const revision=await api('/api/v1/conversions/'+(await api(upload.status_url)).draft.current_conversion_id);
  assert.deepEqual(revision.intent.pages[0].placement,fitted.placement,'Rounded field displays must not round the submitted placement');
  const before=await fixture();
  assert.deepEqual(before.writes,[]);assert.equal(before.starts,0);
  assert.deepEqual(before.queries,Array(10).fill(['OI;','OH;']).flat());
  const popup=context.waitForEvent('page');
  await field('update-plot').click();
  const hpgl=await popup;
  hpgl.on('pageerror',e=>errors.push(e.message));
  await hpgl.waitForURL(base+'/hpgl#'+job);
  await hpgl.waitForFunction(()=>!document.getElementById('plot-open').disabled);
  // Plot reads the fake plotter again, with a slightly different loading.
  await controls({limits:[-7537,-5013,7537,5013]});
  await hpgl.locator('#plot-open').click();
  await hpgl.waitForFunction(()=>document.getElementById('plot-status').textContent==='Plot finished · confirmed by plotter',null,{timeout:20000});
  const after=await fixture();
  assert.equal(after.starts,1);
  assert.deepEqual(after.queries.slice(before.queries.length, before.queries.length+2),['OI;','OH;']);
  assert.deepEqual(errors,[]);
  console.log('PASS nominal refusal, decimal edits, offline and late replies, both measured fits, unreachable sheet center, registered preview and fake Plot',state);
} catch(error) {
  console.error(state,logs);
  throw error;
} finally {
  await browser?.close();
  if(server.exitCode===null){server.kill('SIGTERM');await new Promise(r=>server.once('exit',r));}
}
