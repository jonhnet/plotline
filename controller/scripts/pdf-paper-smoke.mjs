// Real conversion/registration in isolated state. No plotter connection.
import {chromium,firefox} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createServer} from 'node:net';
import assert from 'node:assert/strict';
const root=resolve(import.meta.dirname,'../..'),project=process.env.PLOTLINE_TEST_PROJECT||root;
await mkdir(root+'/build',{recursive:true});const state=await mkdtemp(root+'/build/pdf-paper-');
const reserve=createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
const base=`http://127.0.0.1:${port}`,headers={'X-Plotline-Request':'1'};
const server=spawn(process.env.PLOTLINE_TEST_BINARY||root+'/controller/target/release/plotline-studios',['--state',state,'--listen',`127.0.0.1:${port}`],{env:{...process.env,PLOTLINE_PDF_PROJECT:project},stdio:['ignore','ignore','pipe']});
let logs='',browser;server.stderr.on('data',data=>logs+=data);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function api(path,options={}){const r=await fetch(base+path,{...options,headers:{...headers,...options.headers}});const v=await r.json();assert(r.ok,JSON.stringify(v));return v;}
async function done(path){for(let n=0;n<300;n++){const v=await api(path);if(!['received','inspecting','queued','running'].includes(v.status))return v;await sleep(100);}throw Error('Worker timed out');}
const near=(actual,want)=>{assert.equal(actual.length,want.length);actual.forEach((v,i)=>assert(Math.abs(v-want[i])<1e-5,`${actual} != ${want}`));};
try{
 for(let n=0;;n++){try{if((await fetch(base+'/api/status')).ok)break;}catch{}if(n>100)throw Error(logs);await sleep(100);}
 const pdf=await readFile(project+'/build/pdf-boundary-v1/boundary.pdf'),intent=JSON.parse(await readFile(project+'/build/pdf-boundary-v1/boundary.print-intent.json'));
 const form=new FormData();form.append('document',new Blob([pdf]),'Paper loading.pdf');form.append('intent',new Blob([JSON.stringify(intent)]),'intent.json');
 const doc=await done((await api('/api/v1/documents',{method:'POST',body:form})).status_url);assert.equal(doc.status,'ready');
 browser=await(process.env.PLOTLINE_BROWSER==='firefox'?firefox:chromium).launch();const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/pdf?document='+doc.id);await page.waitForFunction(()=>!document.getElementById('convert-button').disabled);
 const selection=()=>page.evaluate(()=>{const s=JSON.parse(sessionStorage.getItem('plotline-pdf-workspace'));const d=s.documents.find(d=>d.key===s.active);return d.recipe.pages.find(p=>p.page_index===Number(document.getElementById('page').value));});
 const initial=await selection(),original=initial.target_media,placement=initial.placement;
 assert(await page.locator('#loaded-paper-option').isHidden(),'No plotter queries on a preview-only server');
 await page.locator('#scale').fill('0.7');
 await page.locator('#center').click();
 const centered=(await selection()).placement,[x,y,w,h]=original.printable_rect_mm;
 const size=[...initial.source_size_mm];if(placement.rotation_deg%180)size.reverse();
 assert.equal(centered.scale,.7);near(centered.offset_mm,[x+(w-.7*size[0])/2,y+(h-.7*size[1])/2]);
 // Center the full page, including its asymmetric whitespace. Only its offsets change.
 await page.getByRole('button',{name:'Center on paper'}).click();
 const onPaper=await selection();
 assert.deepEqual(onPaper.target_media,original);
 assert.equal(onPaper.placement.scale,.7);near(onPaper.placement.offset_mm,[64.77,41.91]);
 assert(await page.locator('#placement-status').isHidden());
 await page.locator('#undo').click();assert.deepEqual((await selection()).placement,centered);
 await page.locator('#redo').click();assert.deepEqual(await selection(),onPaper);
 await page.locator('#convert-button').click();await page.waitForFunction(()=>!document.getElementById('update-plot').disabled,null,{timeout:120000});
 const draftOnPaper=(await api('/api/v1/documents/'+doc.id)).draft;
 const revision=await api('/api/v1/conversions/'+draftOnPaper.current_conversion_id);
 assert.deepEqual(revision.intent.pages[0],onPaper);
 // The 100 mm ruler's end ticks now sit at (106.77,66.41) and (176.77,66.41)
 // on the sheet. Check their device X positions after registered conversion.
 const commands=await(await fetch(base+'/api/jobs/'+draftOnPaper.jobs[0].job_id+'/source.hpgl')).text();
 for(const x of [-4845,-2045])assert(commands.includes(`${x},2912;`)&&commands.includes(`${x},2800;`));
 await page.screenshot({path:state+'/center-on-paper.png'});
 await page.locator('#center').click();assert(await page.locator('#update-plot').isDisabled());
 await page.locator('#undo').click();assert(await page.locator('#update-plot').isEnabled());
 for(let i=0;i<3;i++)await page.locator('#undo').click();
 assert.deepEqual((await selection()).placement,placement);
 // A sheet turn composes the calibrated transform; it never rotates the PDF.
 await page.locator('#turn-sheet').click();let changed=await selection();
 near(changed.target_media.sheet_size_mm,[279.4,431.8]);assert.equal(changed.target_media.orientation_deg,90);assert.deepEqual(changed.placement,placement);
 near(changed.target_media.printable_rect_mm,[14.8,39.425,253.6,376.95]);
 near(changed.target_media.calibration.sheet_to_device_units,[0,40,40,0,-9116,-5664]);
 await page.locator('#convert-button').click();await page.waitForFunction(()=>!document.getElementById('update-plot').disabled,null,{timeout:120000});
 const turnedDraft=(await api('/api/v1/documents/'+doc.id)).draft;
 const turnedJob=await api('/api/jobs/'+turnedDraft.jobs[0].job_id);
 near(turnedJob.pdf.registration.sheet_to_device_units,changed.target_media.calibration.sheet_to_device_units);
 near(turnedJob.pdf.registration.limits,original.calibration.hard_clip_units);
 await page.locator('#undo').click();assert.deepEqual((await selection()).target_media,original);
 await page.locator('#redo').click();near((await selection()).target_media.sheet_size_mm,[279.4,431.8]);
 await page.locator('#turn-sheet').click();await page.locator('#turn-sheet').click();await page.locator('#turn-sheet').click();
 near((await selection()).target_media.printable_rect_mm,original.printable_rect_mm);
 near((await selection()).target_media.calibration.sheet_to_device_units,original.calibration.sheet_to_device_units);
 const caps=await api('/api/v1/capabilities');
 const loadings=()=>page.locator('#sheet-loading option').evaluateAll(options=>options.map(o=>Number(o.value)));
 const sizes=()=>page.locator('#media option').allTextContents();
 const sheetNames=['Same as PDF page','Letter · 8.5 × 11 in','Tabloid · 11 × 17 in','ANSI C · 17 × 22 in','ANSI D · 22 × 34 in','ANSI E · 34 × 44 in','ARCH C · 18 × 24 in','ARCH D · 24 × 36 in','ARCH E · 36 × 48 in'];
 assert.deepEqual(await sizes(),sheetNames,'Turning or restoring Tabloid does not add a second row');
 assert.deepEqual(await loadings(),[0,180],'Tabloid needs 11 inches across the platen');
 await page.locator('#sheet-loading').selectOption('180');
 assert.deepEqual((await selection()).target_media.calibration.hard_clip_units,original.calibration.hard_clip_units);
 await page.locator('#fit').click();
 const onTabloid=(await selection()).placement;
 near([onTabloid.scale],[(size[0]-2*40.425)/size[0]]);
 await page.locator('#undo').click();
 await page.locator('#undo').click();
 assert.deepEqual((await selection()).placement,placement);
 // ANSI D is twice the source size and supports either feed edge.
 const ansiD=caps.media_profiles.findIndex(p=>p.sheet_size_mm[0]===558.8&&p.sheet_size_mm[1]===863.6);
 await page.locator('#media').selectOption(String(ansiD));
 await page.locator('#turn-sheet').click();
 assert.deepEqual(await loadings(),[0,90,180,270]);
 assert.deepEqual(await sizes(),sheetNames);
 for(const angle of [90,180,270,0]){
  await page.locator('#sheet-loading').selectOption(String(angle));changed=await selection();
  assert.equal(changed.target_media.orientation_deg,angle);near(changed.target_media.sheet_size_mm,[863.6,558.8]);assert.deepEqual(changed.placement,placement);
  assert(!changed.target_media.calibration,'Changing platen/feed dimensions must drop the old measurement');
  // A page smaller than the drawing window can still cross the wide margin.
  const scale=angle%180 ? 1.76 : 1.85;
  assert(size.every((v,i)=>v*scale<changed.target_media.printable_rect_mm[i+2]));
  await page.locator('#scale').fill(String(scale));await page.locator('#center-paper').click();
  const edge=(await selection()).placement;
  assert.equal(edge.scale,scale);near(edge.offset_mm,size.map(v=>v*(2-scale)/2));
  assert.match(await page.locator('#placement-status').textContent(),/extends beyond the printable area.*Fit to paper/);
  await page.locator('#center').click();assert(await page.locator('#placement-status').isHidden());
  // Both fits are single actions. The wider 39 mm margin plus the 1 mm
  // inset limits a paper-centered page on whichever edge we loaded first.
  await page.getByRole('button',{name:'Fit to printable area',exact:true}).click();
  const printable=(await selection()).placement,[l,t,pw,ph]=changed.target_media.printable_rect_mm;
  const maxScale=Math.min((pw-2)/size[0],(ph-2)/size[1]);
  near([printable.scale,...printable.offset_mm],[maxScale,l+(pw-size[0]*maxScale)/2,t+(ph-size[1]*maxScale)/2]);
  await page.locator('#center').click();assert.deepEqual((await selection()).placement,printable);
  await page.getByRole('button',{name:'Fit to paper',exact:true}).click();
  const fitted=await selection(),span=size[angle%180?1:0],paperScale=(2*span-2*40)/span;
  assert.deepEqual(fitted.target_media,changed.target_media);
  near([fitted.placement.scale,...fitted.placement.offset_mm],[paperScale,...size.map(v=>v*(2-paperScale)/2)]);
  assert(paperScale<maxScale);
  await page.locator('#center-paper').click();assert.deepEqual(await selection(),fitted);
  assert(await page.locator('#placement-status').isHidden());
  await page.locator('#undo').click();assert.deepEqual((await selection()).placement,printable);
  await page.locator('#redo').click();assert.deepEqual(await selection(),fitted);
  await page.locator('#convert-button').click();await page.waitForFunction(()=>!document.getElementById('update-plot').disabled,null,{timeout:120000});
  const draft=(await api('/api/v1/documents/'+doc.id)).draft,job=await api('/api/jobs/'+draft.jobs[0].job_id);
  const reg=job.pdf.registration;assert.equal(reg.rotation,angle);near(reg.sheet_size_mm,[863.6,558.8]);
  near(reg.sheet_to_device_units.slice(0,4),({0:[40,0,0,-40],90:[0,40,40,0],180:[-40,0,0,40],270:[0,-40,-40,0]})[angle]);
  const setup=await api('/api/jobs/'+job.id+'/setup');near([setup.paper_x_mm,setup.paper_y_mm],angle%180?[558.8,863.6]:[863.6,558.8]);
  const hpgl=await(await fetch(base+'/api/jobs/'+job.id+'/source.hpgl')).text();
  const points=[...hpgl.matchAll(/(?:PU|PD)(-?\d+),(-?\d+);/g)];assert(points.length>0);
  for(const [,x,y] of points){const [l,b,r,t]=reg.limits;assert(Number(x)>=l&&Number(x)<=r&&Number(y)>=b&&Number(y)<=t,'Registered output stays inside device limits');}
  // Reset placement separately so the next loading change can prove it is unchanged.
  await page.locator('#scale').fill(String(placement.scale));
  await page.locator('#offset-x').fill(String(placement.offset_mm[0]/25.4));await page.locator('#offset-y').fill(String(placement.offset_mm[1]/25.4));
 }
 // Every sheet offers just the roller widths supported by the 7585B.
 for(const [i,widths] of [[11],[11],[22],[22,34],[34],[24],[24,36],[36]].entries()){
  await page.locator('#media').selectOption(String(i));
  for(let turn=0;turn<2;turn++){
   const offered=await page.locator('#sheet-loading option').evaluateAll(options=>options.map(o=>parseFloat(o.text)));
   assert.deepEqual(offered.sort((a,b)=>a-b),widths.flatMap(w=>[w,w]));
   assert(await page.locator('#sheet-loading-issue').isHidden());
   assert.deepEqual(await sizes(),sheetNames);
   await page.locator('#turn-sheet').click();
  }
 }
 const letter=caps.media_profiles.findIndex(p=>Math.abs(p.sheet_size_mm[0]-279.4)<.01&&Math.abs(p.sheet_size_mm[1]-215.9)<.01);
 await page.locator('#media').selectOption(String(letter));assert.equal(await page.locator('#sheet-loading').inputValue(),'90');
 assert.deepEqual(await loadings(),[90,270]);
 near((await selection()).target_media.sheet_size_mm,[279.4,215.9]);
 await page.locator('#turn-sheet').click();near((await selection()).target_media.sheet_size_mm,[215.9,279.4]);assert.equal(await page.locator('#sheet-loading').inputValue(),'180');
 await page.locator('#rotation').selectOption('270');assert.equal((await selection()).target_media.orientation_deg,180);
 await page.locator('#scale').fill('0.4');await page.locator('#center-paper').click();
 const rotated=(await selection()).placement;
 near(rotated.offset_mm,[(215.9-.4*size[1])/2,(279.4-.4*size[0])/2]);
 await page.locator('#fit').click();
 const letterFit=(await selection()).placement;
 near([letterFit.scale,...letterFit.offset_mm],[135.9/size[1],40,(279.4-135.9*size[0]/size[1])/2]);
 assert.equal(letterFit.rotation_deg,270);
 await page.locator('#undo').click();assert.deepEqual((await selection()).placement,rotated);
 await page.reload();await page.waitForFunction(()=>document.getElementById('sheet-loading').value==='180');assert.equal(await page.locator('#rotation').inputValue(),'270');
 assert.deepEqual((await selection()).placement,rotated);
 await page.locator('#save').click();await page.locator('#save-name').fill('Loading recipe');await page.locator('#save-form button[type=submit]').click();await page.waitForFunction(()=>document.getElementById('saved-state').textContent==='Saved');
 await page.locator('#turn-sheet').click();await page.locator('#revert').click();assert.equal(await page.locator('#sheet-loading').inputValue(),'180');
 assert.deepEqual((await selection()).placement,rotated);
 await page.locator('#page').selectOption('1');await page.locator('#page').selectOption('0');assert.equal(await page.locator('#sheet-loading').inputValue(),'180');
 const large=caps.media_profiles.findIndex(p=>Math.abs(p.sheet_size_mm[0]-863.6)<.01&&Math.abs(p.sheet_size_mm[1]-1117.6)<.01);
 await page.locator('#media').selectOption(String(large));assert.deepEqual(await loadings(),[90,270]);
 await page.locator('#turn-sheet').click();assert.equal(await page.locator('#sheet-loading').inputValue(),'180');assert.deepEqual(await loadings(),[0,180]);
 await page.locator('#revert').click();
 const selector=await page.locator('#media').boundingBox(),turn=await page.locator('#turn-sheet').boundingBox();
 assert(selector.width>220);assert(turn.y+turn.height<=selector.y,'Turn sheet stays in the label row, clear of the paper selector');
 await page.screenshot({path:state+'/desktop.png'});
 await page.setViewportSize({width:420,height:900});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:state+'/mobile.png',fullPage:true});
 // An older saved Letter loading can be invalid even with a finished preview.
 // Its blocking reason must win over the generic stale-preview message.
 const snapshot=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('plotline-pdf-workspace')));
 const entry=snapshot.documents.find(d=>d.key===snapshot.active),sheet=entry.recipe.pages.find(p=>p.page_index===entry.page);
 sheet.target_media={schema:'plotline.media-profile/1',id:'legacy-letter',revision:1,label:'Old Letter',sheet_size_mm:[215.9,279.4],printable_rect_mm:[15,39,185.9,225.4],content_inset_mm:1};
 const stale=await context.newPage();stale.on('pageerror',e=>errors.push(e.message));
 await stale.addInitScript(snapshot=>sessionStorage.setItem('plotline-pdf-workspace',JSON.stringify(snapshot)),snapshot);
 await stale.goto(base+'/pdf?document='+doc.id);await stale.locator('#review-paper').waitFor();
 assert(await stale.locator('#convert-button').isDisabled());
 for(const id of ['fit','fit-printable','center-paper','center'])assert(await stale.locator('#'+id).isDisabled());
 assert.match(await stale.locator('#work-detail').textContent(),/cannot grip 8\.5 in across the platen/);
 assert.doesNotMatch(await stale.locator('#work-detail').textContent(),/earlier choices/);
 assert.equal(await stale.locator('#work-progress').getAttribute('value'),'0');
 const statusHeight=(await stale.locator('#work-status').boundingBox()).height;
 await stale.setViewportSize({width:420,height:900});await stale.locator('#edit-inks').click();
 await stale.locator('#review-paper').click();assert(await stale.locator('#ink-drawer').isHidden());
 assert.equal(await stale.evaluate(()=>document.activeElement.id),'sheet-loading');
 await stale.locator('#sheet-loading').selectOption('0');
 assert(await stale.locator('#convert-button').isEnabled());assert(await stale.locator('#review-paper').isHidden());
 assert.equal((await stale.locator('#work-status').boundingBox()).height,statusHeight);
 const corrected=await stale.evaluate(()=>{const s=JSON.parse(sessionStorage.getItem('plotline-pdf-workspace'));return s.documents.find(d=>d.key===s.active).recipe.pages[0];});
 assert.deepEqual(corrected.placement,sheet.placement,'Resolving paper loading does not edit artwork placement');
 assert.deepEqual(errors,[]);console.log('PASS both fits and exact-scale centering, all four registered axes, clipping, rotated Letter/E limits, undo/redo/reload/save/revert/page switching, stale-layout blocking reason and focused correction, mobile; artifacts',state);
}catch(error){console.error(logs);throw error;}finally{await browser?.close();server.kill('SIGTERM');await new Promise(r=>server.once('exit',r));}
