// Exercise real saved conversions and slow/out-of-order delivery, without hardware.
// Only the derived review SVGs in this temporary spool get extra synthetic strokes.
import {chromium,firefox} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,unlink,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {createServer} from 'node:net';
import {gzipSync} from 'node:zlib';
import assert from 'node:assert/strict';

const root=resolve(import.meta.dirname,'../..'),project=process.env.PLOTLINE_TEST_PROJECT||root;
const state=await mkdtemp(resolve(tmpdir(),'plotline-dense-'));
const reserve=createServer();
await new Promise(r=>reserve.listen(0,'127.0.0.1',r));
const port=reserve.address().port;
await new Promise(r=>reserve.close(r));
const base=`http://127.0.0.1:${port}`;
const server=spawn(process.env.PLOTLINE_TEST_BINARY||root+'/controller/target/release/plotline-studios',
  ['--state',state,'--listen',`127.0.0.1:${port}`],
  {env:{...process.env,PLOTLINE_PDF_PROJECT:project},stdio:['ignore','ignore','pipe']});
let logs='',browser;
server.stderr.on('data',data=>logs+=data);
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function api(path,options={}) {
  const response=await fetch(base+path,{...options,headers:{'X-Plotline-Request':'1',...options.headers}});
  const value=await response.json();
  assert(response.ok,JSON.stringify(value));
  return value;
}
async function done(path) {
  for(let i=0;i<600;i++) {
    const value=await api(path);
    if(!['received','inspecting','queued','running'].includes(value.status)){
      assert.equal(value.status,'ready',value.error);
      return value;
    }
    await pause(100);
  }
  throw Error('Timed out waiting for '+path);
}

try {
  for(let n=0;;n++){
    try{if((await fetch(base+'/api/status')).ok)break;}catch{}
    if(n>100)throw Error(logs);
    await pause(50);
  }
  const fixture=project+'/build/pdf-boundary-v1/boundary';
  const pdf=await readFile(fixture+'.pdf'),intent=JSON.parse(await readFile(fixture+'.print-intent.json'));
  async function upload(name) {
    const form=new FormData();
    form.append('document',new Blob([pdf]),name);
    form.append('intent',new Blob([JSON.stringify(intent)]),'intent.json');
    return done((await api('/api/v1/documents',{method:'POST',body:form})).status_url);
  }
  const other=await upload('Other.pdf'),doc=await upload('Dense.pdf');
  const submission=await api('/api/v1/documents/'+doc.id+'/conversions',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(intent)
  });
  const conversion=await done(submission.status_url);
  const folder=state+'/conversions/'+conversion.id, directory=folder+'/page-0';
  const original=await readFile(folder+'/record.json');
  const plot=await readFile(directory+'/plot.hpgl');
  const url='/api/v1/conversions/'+conversion.id+'/pages/0/';
  const amount=Number(process.env.PLOTLINE_PREVIEW_STROKES||60000);
  const strokes=[];
  for(let i=0;i<amount;i++){
    const x=100+(i%500),y=(110+Math.floor(i/500)*0.25).toFixed(2);
    strokes.push(`<path d="M ${x}.00 ${y} L ${x+1}.50 ${y} "/>`);
  }
  const extra='<g fill="none" stroke="rgb(0,155,210)" stroke-width="0.70866" stroke-linecap="round" stroke-linejoin="round" style="mix-blend-mode:multiply">'+strokes.join('')+'</g>';
  for(const mode of ['pen','logical']){
    const file=directory+'/'+mode+'.svg';
    const drawing=await readFile(file,'utf8');
    // These fine cyan lines merge in the overview. They must be distinct
    // and separated by white paper on the actual display at 100×.
    const [vx,vy,w,h]=drawing.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
    const x=vx+w/2,y=vy+h/2,d=w/10000;
    const lines=Array.from({length:50},(_,i)=>{
      const row=y+2*d*(i-25);
      return `<path d="M ${x-50*d} ${row} L ${x+50*d} ${row} "/>`;
    }).join('');
    const swatch=`<rect x="${x-50*d}" y="${y-50*d}" width="${100*d}" height="${100*d}" fill="white"/>
      <g fill="none" stroke="rgb(0,155,210)" stroke-width="${d}" stroke-linecap="round" stroke-linejoin="round" style="mix-blend-mode:multiply">${lines}</g>`;
    const svg=drawing.replace('</svg>',extra+swatch+'</svg>');
    assert(svg.length>2*1024*1024);
    if(mode==='pen'){
      await writeFile(file+'.gz',gzipSync(svg));
      await unlink(file);
    }else await writeFile(file,svg);
  }
  const [first,second]=(await api(submission.status_url)).result.pages;
  assert.equal(first.artifacts.pen_preview,url+'pen.png');
  assert.equal(first.artifacts.logical_preview,url+'logical.png');
  assert(!first.artifacts.source_preview && !second.artifacts.pen_preview);
  assert.equal((await fetch(base+url+'pen.png?crop=0,0,1,1')).status,422);
  assert.equal((await fetch(base+url+'source.png')).status,404);

  browser=await (process.env.PLOTLINE_BROWSER==='firefox'?firefox:chromium).launch();
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const errors=[],requests=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    if(r.url().includes(url))requests.push(r.url().slice(base.length));
    if(r.method()!=='GET')writes.push(r.url());
  });
  // Restore the two tabs with the small document in front.
  await page.addInitScript(data=>sessionStorage.setItem('plotline-pdf-workspace',JSON.stringify(data)),
    {version:1,active:'other',documents:[{key:'other',documentId:other.id},{key:'dense',documentId:doc.id,currentId:conversion.id}]});
  const field=id=>page.locator('#'+id),tab=name=>page.getByRole('tab',{name:new RegExp(name)});
  const ready=src=>page.waitForFunction(src=>{
    const img=document.getElementById('preview');
    return document.getElementById('review').dataset.previewState==='ready' && img.complete &&
      img.getAttribute('src')===src && img.currentSrc===img.src;
  },src);
  const otherURL='/api/v1/documents/'+other.id+'/pages/0?v=2';
  await page.goto(base+'/pdf');
  await ready(otherURL);
  // Stall the new artwork. It must never be possible to see the old page
  // behind the loading message, even when that late response finally arrives.
  let resume;
  const gate=new Promise(r=>resume=r);
  await page.route(base+url+'pen.png',async route=>{await gate;await route.continue();},{times:1});
  await tab('Dense').click();
  await field('preview-loading').waitFor();
  assert.equal(await field('review').getAttribute('aria-busy'),'true');
  assert.match(await field('preview-message').textContent(),/Loading pen footprints/);
  assert(await field('preview').isHidden() && await field('preview-link').isHidden());
  assert(await field('loss-overlay').isHidden());
  await tab('Other').click();
  await ready(otherURL);
  resume();
  await page.waitForTimeout(100);
  assert.equal(await field('preview').getAttribute('src'),otherURL);
  assert(await field('preview').isVisible());
  const start=Date.now();
  await tab('Dense').click();
  await ready(url+'pen.png');
  const overviewMs=Date.now()-start;
  assert.equal(await field('preview-open').getAttribute('href'),url+'pen.svg');
  assert.equal(await field('review').getAttribute('aria-busy'),'false');
  assert(await field('preview-loading').isHidden());
  assert.equal(await field('preview').evaluate(img=>Math.max(img.naturalWidth,img.naturalHeight)),1600);

  const cropRequests=()=>requests.filter(r=>r.includes('?crop='));
  const zoom=(steps=16)=>field('review').evaluate(async (review,steps)=>{
    const b=review.getBoundingClientRect(),start=performance.now();
    for(let n=0;n<steps;n++){
      review.dispatchEvent(new WheelEvent('wheel',{deltaY:-45,clientX:b.x+b.width/2,
        clientY:b.y+b.height/2,bubbles:true,cancelable:true}));
      await new Promise(requestAnimationFrame);
    }
    return Math.round(performance.now()-start);
  },steps);
  const zoomMs=await zoom();
  assert.equal(cropRequests().length,0,'No requests during continuous wheel events');
  const wait=Date.now();
  // Sample on animation frames. Locator retry backoff can add hundreds of
  // milliseconds to the reported refinement time on large drawings.
  await page.waitForFunction(()=>document.getElementById('preview-detail')?.naturalWidth>0);
  const detailMs=Date.now()-wait;
  assert.equal(cropRequests().length,1);
  const checkDetail=async()=>{
    const detail=await field('preview-detail').evaluate(img=>{
      const bounds=img.getBoundingClientRect(),page=img.parentElement.getBoundingClientRect();
      return {edge:Math.max(img.naturalWidth,img.naturalHeight),crop:new URL(img.src).searchParams.get('crop').split(',').map(Number),
        actual:[(bounds.left-page.left)/page.width,(bounds.top-page.top)/page.height,
          (bounds.right-page.left)/page.width,(bounds.bottom-page.top)/page.height]};
    });
    assert.equal(detail.edge,1920);
    detail.actual.forEach((value,i)=>assert(Math.abs(value-detail.crop[i]/1e6)<.0001));
  };
  await checkDetail();
  await field('show-loss').check();
  await field('loss-overlay').waitFor();
  assert.deepEqual(await field('loss-overlay').boundingBox(),await field('preview').boundingBox());
  const fetched=requests.filter(r=>r.startsWith(url+'pen.png')).length;
  await tab('Other').click();
  await ready(otherURL);
  assert(await field('preview-detail').isHidden());
  const returning=Date.now();
  await tab('Dense').click();
  await ready(url+'pen.png');
  const returnMs=Date.now()-returning;
  await checkDetail();
  assert.equal(requests.filter(r=>r.startsWith(url+'pen.png')).length,fetched,'Return to the same zoom without a new download');
  await field('preview-fit').click();
  await field('preview-detail').waitFor({state:'detached'});
  assert.equal(await field('preview-zoom').textContent(),'100%');

  // A failing optional refinement keeps the overview. A failing overview
  // leaves a retry button, never the picture from the preceding view.
  await page.route(base+url+'pen.png?crop=*',r=>r.fulfill({status:503}),{times:1});
  const failure=page.waitForResponse(r=>r.status()===503);
  await zoom(19);
  await failure;
  await field('preview-refining').waitFor({state:'hidden'});
  assert(await field('preview').isVisible() && await field('preview-detail').isHidden());
  await field('preview-fit').click();
  await page.route(base+url+'logical.png',r=>r.fulfill({status:503}),{times:1});
  await field('view').selectOption('logical');
  await field('preview-retry').waitFor();
  assert(await field('preview-link').isHidden());
  await field('preview-retry').click();
  await ready(url+'logical.png');
  await zoom(54);
  assert.equal(await field('preview-zoom').textContent(),'10000%');
  await field('preview-detail').waitFor();
  await checkDetail();
  // A clipped screenshot can force a higher-resolution repaint in Chromium.
  // Sample the ordinary full window to catch a blurry, magnified compositor layer.
  const stripes=await page.evaluate(async data=>{
    const blob=new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'image/png'});
    const pixels=await createImageBitmap(blob);
    const box=document.getElementById('preview').getBoundingClientRect();
    const ctx=new OffscreenCanvas(1,240).getContext('2d');
    ctx.drawImage(pixels,Math.round(box.left+box.width/2),Math.round(box.top+box.height/2)-120,1,240,0,0,1,240);
    pixels.close();
    const rgba=ctx.getImageData(0,0,1,240).data;
    let white=true,count=0;
    for(let i=0;i<rgba.length;i+=4){
      if(rgba[i]>240)white=true;
      if(white && rgba[i]<15 && Math.abs(rgba[i+1]-155)<15 && Math.abs(rgba[i+2]-210)<15){
        count++;white=false;
      }
    }
    return count;
  },(await page.screenshot()).toString('base64'));
  assert(stripes>=8,`Expected distinct fine cyan strokes on white, got ${stripes}`);
  const center=await field('preview-detail').getAttribute('src');
  await field('review').evaluate(review=>{
    for(let i=0;i<9;i++)review.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}));
  });
  await page.waitForFunction(src=>document.getElementById('preview-detail')?.getAttribute('src')!==src,center);
  await checkDetail();
  const zoomed=await field('preview').boundingBox();
  assert(Math.abs(zoomed.width/zoomed.height-first.preview_aspect)<.0001);
  assert.deepEqual(await field('loss-overlay').boundingBox(),zoomed);
  await field('view').selectOption('source');
  await ready(url+'source.svg');
  assert.deepEqual(await field('preview').boundingBox(),zoomed);
  await field('view').selectOption('pen');
  await ready(url+'pen.png');
  assert.deepEqual(await field('preview').boundingBox(),zoomed);
  await field('preview-detail').waitFor();
  await checkDetail();
  await field('preview-fit').click();
  await field('next-page').click();
  await ready(url.replace('/0/','/1/')+'pen.svg');
  await field('previous-page').click();
  await ready(url+'pen.png');
  // Switching between two dense images should reuse both, in either order.
  await field('view').selectOption('logical');
  await ready(url+'logical.png');
  const pngRequests=()=>requests.filter(r=>r.endsWith('.png')).length;
  const loaded=pngRequests();
  for(const mode of ['pen','logical','pen']){
    await field('view').selectOption(mode);
    await ready(url+mode+'.png');
  }
  assert.equal(pngRequests(),loaded,'No new download when alternating dense views');
  assert(!requests.some(path=>/\/(pen|logical)\.svg$/.test(path)), 'No dense SVG requested by the viewport');
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
  assert.deepEqual(await readFile(folder+'/record.json'),original);
  assert.deepEqual(await readFile(directory+'/plot.hpgl'),plot);
  assert.deepEqual((await readdir(directory)).filter(f=>f.endsWith('.png')).sort(),
    ['logical-overview-v1.png','pen-overview-v1.png']);
  const full=await fetch(base+url+'pen.png');
  assert.match(full.headers.get('cache-control'),/no-store/);
  const detail=await fetch(base+url+'pen.png?crop=250000,250000,750000,750000');
  assert.match(detail.headers.get('cache-control'),/no-store/);

  // The HPGL tab must clear even when its authoring links are slow. Restore
  // exactly the last frame only while the selected physical pens still match.
  const inventory=await api('/api/carousel');
  intent.palette.inks.forEach((ink,i)=>{
    inventory.slots[i+1]={state:'loaded',label:ink.label,color:ink.color_srgb,width_mm:ink.width_mm,speed_cm_s:5,force:4};
  });
  const savePens=pens=>api('/api/carousel',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(pens)});
  const saved=await savePens(inventory);
  const draft=await api(submission.status_url+'/publish',{method:'POST'});
  const jobId=draft.jobs[0].job_id;
  const small=await api('/api/jobs?units_per_mm=40&name=Small.hpgl',{method:'POST',
    headers:{'Content-Type':'application/octet-stream'},body:'IN;SP1;PU0,0;PD4000,0,4000,2000;PU;SP0;'});
  const hp=await browser.newPage({viewport:{width:1440,height:1000}});
  hp.on('pageerror',e=>errors.push(e.message));
  await hp.addInitScript(data=>sessionStorage.setItem('plotline-hpgl-workspace',JSON.stringify(data)),
    {version:1,active:'small',documents:[{key:'small',jobId:small.id},{key:'dense',jobId}]});
  let allowLinks,allowGeometry,downloads=0;
  const links=new Promise(r=>allowLinks=r),geometry=new Promise(r=>allowGeometry=r);
  await hp.route(base+submission.status_url,async route=>{await links;await route.continue();});
  await hp.context().route(base+'/api/jobs/'+jobId+'/preview.svg',async route=>{
    downloads++;await geometry;await route.continue();
  });
  const frame=hp.locator('#preview-canvas[data-ready="true"]');
  const switchTo=name=>hp.getByRole('tab',{name}).click();
  await hp.goto(base+'/hpgl');
  await frame.waitFor();
  await switchTo(/Dense/);
  await hp.locator('#preview-loading').waitFor();
  assert.equal(await hp.locator('#preview-canvas').evaluate(c=>c.width),1);
  allowGeometry();
  await frame.waitFor();
  assert.equal(downloads,1,'Rendering can finish before the links arrive');
  allowLinks();
  await frame.evaluate(c=>window.framePixels=c.toDataURL());
  await switchTo(/Small/);
  await frame.waitFor();
  await switchTo(/Dense/);
  await frame.waitFor();
  assert.equal(downloads,1);
  assert(await frame.evaluate(c=>window.framePixels===c.toDataURL()));
  await switchTo(/Small/);
  await frame.waitFor();
  saved.slots[1].width_mm=.35;
  await savePens(saved);
  await hp.locator('#carousel-refresh').click();
  await hp.waitForFunction(()=>JSON.parse(document.getElementById('preview-canvas').dataset.widths||'{}')['1']===.35);
  await switchTo(/Dense/);
  await frame.waitFor();
  assert.equal(downloads,2,'Changing a pen invalidates the stored frame');
  assert.equal(JSON.parse(await frame.getAttribute('data-widths'))['1'],.35);
  await hp.setViewportSize({width:1200,height:860});
  await hp.waitForFunction(()=>document.getElementById('preview-canvas').width===document.getElementById('viewport').clientWidth);
  assert.equal(downloads,2,'Resizing can reuse the active worker geometry');
  assert.deepEqual(errors,[]);
  await hp.close();

  await unlink(directory+'/pen.svg.gz');
  assert.equal((await fetch(base+url+'pen.png')).status,410,'An expired SVG invalidates even cached overviews');
  assert.equal((await fetch(base+url+'pen.png?crop=0,0,200000,200000')).status,410);
  console.log('PASS dense tab switch, stale loads, retry, zoom refinement, exact exports and expiry',
    {strokes:amount,overviewMs,zoomMs,detailMs,returnMs});
} catch(error) {
  console.error(logs);
  throw error;
} finally {
  await browser?.close();
  if(server.exitCode===null && !server.signalCode){
    server.kill('SIGTERM');
    await new Promise(r=>server.once('exit',r));
  }
  await rm(state,{recursive:true,force:true});
}
