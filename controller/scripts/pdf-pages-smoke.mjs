// Multi-page selection in a temporary store, without plotter access.
import {chromium,firefox} from 'playwright';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,mkdir,unlink} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createServer} from 'node:net';
import assert from 'node:assert/strict';
const root=resolve(import.meta.dirname,'../..'),project=process.env.PLOTLINE_TEST_PROJECT||root;
await mkdir(root+'/build',{recursive:true});const state=await mkdtemp(root+'/build/pdf-pages-');
const reserve=createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
const base=`http://127.0.0.1:${port}`,headers={'X-Plotline-Request':'1'};
const server=spawn(process.env.PLOTLINE_TEST_BINARY||root+'/controller/target/release/plotline-studios',['--state',state,'--listen',`127.0.0.1:${port}`],{env:{...process.env,PLOTLINE_PDF_PROJECT:project},stdio:['ignore','ignore','pipe']});
let logs='',browser;server.stderr.on('data',data=>logs+=data);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function api(path,options={}){const r=await fetch(base+path,{...options,headers:{...headers,...options.headers}});const v=await r.json();assert(r.ok,JSON.stringify(v));return v;}
async function done(path){for(let n=0;n<300;n++){const v=await api(path);if(!['received','inspecting','queued','running'].includes(v.status))return v;await sleep(100);}throw Error('Worker timed out');}
try{
 for(let n=0;;n++){try{if((await fetch(base+'/api/status')).ok)break;}catch{}if(n>100)throw Error(logs);await sleep(100);}
 const pdf=execFileSync(project+'/.venv/bin/python',['-c',String.raw`
import sys, pymupdf
doc=pymupdf.open()
for i in range(24):
    page=doc.new_page(width=1224 if i%2==0 else 792,height=792 if i%2==0 else 1224)
    page.insert_text((100,180),f'Sheet {i+1}',fontsize=72)
    page.draw_rect(page.rect+(40,40,-40,-40),width=2)
    for n in range(i+1):
        page.draw_line((100,250+n*16),(600-n*10,250+n*16),width=2)
    if i==1:
        rgb=b'P6 8 8 255\n'+bytes([12,190,211,231,27,142])*32
        page.insert_image((100,350,190,440),stream=rgb)
sys.stdout.buffer.write(doc.tobytes())
`]);
 const inventory=await api('/api/carousel');
 for(const [slot,label,color] of [[1,'Marine','#00b5c4'],[2,'Rose','#ef008c'],[3,'Sun','#ffe200'],[4,'Carbon','#181818'],
     [5,'Dry','#ff00ff'],[6,'Paper','#ffffff'],[7,'Unknown','#00ffff']]){
   inventory.slots[slot]={state:slot===5?'unavailable':'loaded',label,color,width_mm:slot===7?null:.35,speed_cm_s:5,force:4};
 }
 const configured=await api('/api/carousel',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(inventory)});
 const form=new FormData();form.append('document',new Blob([pdf]),'Drawing set.pdf');
 const doc=await done((await api('/api/v1/documents',{method:'POST',body:form})).status_url);assert.equal(doc.status,'ready',doc.error);
 const folder=state+'/documents/'+doc.id,record=await readFile(folder+'/record.json');
 // An older upload can be missing the small preview. Only that cache may change.
 await unlink(folder+'/page-1-thumb-v2.png');
 browser=await(process.env.PLOTLINE_BROWSER==='firefox'?firefox:chromium).launch();
 const page=await browser.newPage({viewport:{width:1350,height:920}}),errors=[],requests=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(r.url().includes('thumbnail=true')||r.method()==='POST')requests.push(r.url());});
 const field=id=>page.locator('#'+id),card=i=>page.locator('#page-grid [data-page="'+i+'"]');
 const active=()=>page.evaluate(()=>{const s=JSON.parse(sessionStorage.getItem('plotline-pdf-workspace'));return s.documents.find(e=>e.key===s.active);});
 await page.goto(base+'/pdf?document='+doc.id);await field('page-nav').waitFor();
 const initial=(await active()).recipe;
 assert.equal(await field('page-position').textContent(),'Page 1 of 24');
 assert(await field('previous-page').isDisabled());assert.deepEqual(requests,[]);
 await field('browse-pages').click();
 assert.equal(await field('page-grid').getByRole('button').count(),24);
 assert.equal(await card(0).getAttribute('aria-current'),'page');
 await card(1).locator('img[src]').evaluate(img=>img.decode());
 assert.equal(await card(1).locator('img').evaluate(img=>img.naturalHeight),400);
 assert.match(await card(1).innerText(),/11 × 17 in/);
 assert(!requests.some(url=>url.includes('/pages/23?')),'Distant thumbnails wait until scrolled into view');
 await page.screenshot({path:state+'/pages.png'});
 await page.keyboard.press('Escape');assert(await field('page-picker').isHidden());
 await field('page-thumbnails').click();await page.keyboard.press('ArrowRight');await page.keyboard.press('Enter');
 assert.equal(await field('page').inputValue(),'1');assert.equal((await active()).page,1);
 assert.equal(await field('preview').getAttribute('src'),'/api/v1/documents/'+doc.id+'/pages/1?v=2');
 assert.deepEqual((await active()).recipe,initial,'Navigation leaves the recipe intact');assert(await field('undo').isDisabled());
 await field('rotation').selectOption('90');await field('scale').fill('0.75');
 const edited=(await active()).recipe;
 await field('previous-page').click();assert.equal(await field('rotation').inputValue(),'0');
 assert(await field('review-pens').isHidden(),'The image decision belongs to page 2');
 await field('page').selectOption('1');assert.deepEqual((await active()).recipe,edited,'Native input never applies page 1 fields to page 2');
 assert.equal(await field('rotation').inputValue(),'90');assert.equal(await field('scale').inputValue(),'0.75');
 await field('next-page').click();await field('browse-pages').click();await page.keyboard.press('End');
 await card(23).locator('img[src]').evaluate(img=>img.decode());await card(23).click();
 assert(await field('next-page').isDisabled());assert.deepEqual((await active()).recipe,edited);
 assert.equal(new URL(page.url()).searchParams.get('page'),'23');
 await page.reload();await field('page-nav').waitFor();assert.equal(await field('page-position').textContent(),'Page 24 of 24');
 for(const width of [641,360]){
   await page.setViewportSize({width,height:740});
   assert(await field('page-position').isHidden(),'Use compact numbering in narrow preview panes');
   assert(await field('page-nav').evaluate(e=>e.getBoundingClientRect().right<=document.querySelector('#preview-tools').getBoundingClientRect().left));
 }
 await field('browse-pages').click();
 assert.equal(await card(23).getAttribute('aria-current'),'page');
 assert(await field('page-grid').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
 await page.screenshot({path:state+'/pages-mobile.png'});
 await card(1).click();assert.equal(await field('rotation').inputValue(),'90');
 assert.match(await field('raster-decision-hint').innerText(),/1 raster image/);
 assert.equal(await field('review-pens').innerText(),'Review images…');
 assert.deepEqual(await readFile(folder+'/record.json'),record);
 assert.deepEqual(await readFile(folder+'/source.pdf'),pdf);
 assert(requests.every(url=>url.includes('thumbnail=true')),'Browsing never submits work');
 // Resolve a mixed page on a phone. True process colors in unusable slots
 // must lose to the closest usable pens, whatever their names.
 await field('fit').click();
 const fitted=(await active()).recipe;
 assert.deepEqual(fitted.pages.filter(p=>p.page_index!==1),initial.pages.filter(p=>p.page_index!==1));
 await field('center-paper').click();assert.deepEqual((await active()).recipe,fitted);
 await field('raster').selectOption('dither');
 assert(await field('convert-button').isDisabled());await field('review-pens').click();
 assert.equal(await field('inks').locator('.ink-role').count(),4);
 await page.screenshot({path:state+'/image-pens-mobile.png'});
 await field('inks').locator('.ink-role[data-ink-id=C]').click();
 for(const n of [5,6,7,8])assert(await field('inks').locator('[data-slot="'+n+'"]').isDisabled());
 await page.keyboard.press('Escape');
 await field('map-automatically').click();
 const assigned=(await active()).recipe;
 assert.deepEqual([...'CMYK'].map(k=>assigned.palette.inks.find(i=>i.id===assigned.policies.raster_settings.inks[k]).source.slot),[1,2,3,4]);
 assert.deepEqual(await api('/api/carousel'),configured);
 assert(requests.every(url=>url.includes('thumbnail=true')));
 await field('close-inks').click();
 assert.equal(await page.evaluate(()=>document.activeElement.id),'convert-button');
 // The preview request and the registered plot must both refer to the chosen page.
 await field('convert-button').click();
 await page.waitForFunction(()=>!document.getElementById('update-plot').disabled,null,{timeout:120000});
 const draft=(await api('/api/v1/documents/'+doc.id)).draft;
 assert.deepEqual(draft.jobs.map(j=>j.page_index),[1]);
 const converted=await api('/api/v1/conversions/'+draft.current_conversion_id);
 assert.deepEqual(converted.intent.pages,[assigned.pages[1]]);
 assert.deepEqual(converted.intent.policies.raster_settings.inks,assigned.policies.raster_settings.inks);
 assert.equal(converted.result.pages[0].raster_images.length,1);
 await field('previous-page').click();assert(await field('update-plot').isDisabled());
 await field('next-page').click();assert(await field('update-plot').isEnabled());
 await field('center-paper').click();assert(await field('update-plot').isEnabled(),'Centering again keeps the exact fit and preview');
 await field('fit-printable').click();assert(await field('update-plot').isDisabled(),'A different fit needs a fresh preview');
 await field('undo').click();assert(await field('update-plot').isEnabled());
 assert.deepEqual((await active()).recipe,assigned);
 assert.deepEqual(errors,[]);console.log('PASS lazy thumbnails, page navigation, independent placements, mobile, persistence and single-page preview',state);
}catch(error){console.error(logs);throw error;}finally{await browser?.close();server.kill('SIGTERM');await new Promise(r=>server.once('exit',r));}
