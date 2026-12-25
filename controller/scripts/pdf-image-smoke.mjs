// Real image upload, PDF wrapper, preview, and pen conversion; no hardware.
import {chromium,firefox} from 'playwright';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,unlink,mkdir} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
await mkdir(root+'/build',{recursive:true});const state=await mkdtemp(root+'/build/pdf-image-browser-');
const fixture=spawnSync(root+'/.venv/bin/python',['-c',`
from pathlib import Path
from PIL import Image,ImageDraw
import sys
root=Path(sys.argv[1]);im=Image.new('RGB',(1024,663),'white');d=ImageDraw.Draw(im)
for x in range(0,1024,8):d.line((x,0,x,663),fill='black',width=1)
im.save(root/'test.jpg',dpi=(300,300))
im=Image.new('RGBA',(120,90),(255,255,255,0));d=ImageDraw.Draw(im);d.rectangle((20,20,100,70),fill=(0,0,0,128));im.save(root/'test.png',dpi=(300,300))
for extension in ('webp','tif','gif','bmp','avif'):
    im.convert('RGB').save(root/('test.'+extension))
im.save(root/'pages.tiff',save_all=True,append_images=[Image.new('RGBA',im.size,'blue')])
`,state]);assert.equal(fixture.status,0,fixture.stderr?.toString());
const jpeg=process.env.PDF_IMAGE_SOURCE||state+'/test.jpg';
const reserve=createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
const base=`http://127.0.0.1:${port}`,headers={'X-Plotline-Request':'1'};
const server=spawn(root+'/controller/target/release/plotline-studios',['--state',state,'--listen',`127.0.0.1:${port}`],{env:{...process.env,PLOTLINE_PDF_PROJECT:root},stdio:['ignore','ignore','pipe']});
let logs='',browser;server.stderr.on('data',x=>logs+=x);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function api(path,options={}){const r=await fetch(base+path,{...options,headers:{...headers,...options.headers}});const v=await r.json();assert(r.ok,JSON.stringify(v));return v;}
async function done(path,expected='ready'){for(let n=0;n<600;n++){const v=await api(path);if(!['received','inspecting','queued','running'].includes(v.status)){assert.equal(v.status,expected,v.error);return v;}await sleep(100);}throw Error('Timed out');}
async function upload(bytes,name,key){const form=new FormData();form.append('document',new Blob([bytes]),name);return api('/api/v1/documents',{method:'POST',headers:key?{'Idempotency-Key':key}:{},body:form});}
try{
 for(let n=0;;n++){try{if((await fetch(base+'/api/status')).ok)break;}catch{}if(n>100)throw Error(logs);await sleep(50);}
 const carousel=await api('/api/carousel');
 for(const p of Object.values(carousel.slots))Object.assign(p,{state:'empty',label:'',color:null,width_mm:null});
 Object.assign(carousel.slots[1],{state:'loaded',label:'Black',color:'#000000',width_mm:.25});
 await api('/api/carousel',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(carousel)});
 const original=await readFile(jpeg),key=randomUUID(),received=await upload(original,'Native pixels.jpg',key);
 const doc=await done(received.status_url);assert.deepEqual(doc.inspection.image_input.pixels,[1024,663]);
 const replay=await upload(original,'Same bytes.jpg',key);assert.equal(replay.id,doc.id);assert.equal(replay.source_sha256,doc.source_sha256);
 const downloaded=Buffer.from(await(await fetch(base+`/api/v1/documents/${doc.id}/original`)).arrayBuffer());assert.deepEqual(downloaded,original);
 const wrapped=Buffer.from(await(await fetch(base+`/api/v1/documents/${doc.id}/source.pdf`)).arrayBuffer());assert.equal(createHash('sha256').update(wrapped).digest('hex'),doc.source_sha256);
 // Simulate an old retained document with a low-resolution cached thumbnail.
 const legacy=await done((await upload(wrapped,'Existing PDF.pdf')).status_url),folder=state+'/documents/'+legacy.id;
 const record=await readFile(folder+'/record.json');await writeFile(folder+'/page-0.png','old low-resolution thumbnail');await unlink(folder+'/page-0-v2.png');
 const regenerated=Buffer.from(await(await fetch(base+`/api/v1/documents/${legacy.id}/pages/0`)).arrayBuffer());assert.equal(regenerated.readUInt32BE(16),1600);
 assert.deepEqual(await readFile(folder+'/record.json'),record);assert.deepEqual(await readFile(folder+'/source.pdf'),wrapped);
 browser=await(process.env.PLOTLINE_BROWSER==='firefox'?firefox:chromium).launch();
 const context=await browser.newContext({viewport:{width:1440,height:1000}}),errors=[];
 const hpgl=await context.newPage();hpgl.on('pageerror',e=>errors.push(e.message));
 await hpgl.goto(base+'/hpgl');
 async function addArtwork(){
   await hpgl.bringToFront();
   await hpgl.locator('#upload-open').click();
   assert.equal(await hpgl.locator('#file-input').getAttribute('accept'),'.hpgl,.plt');
   await hpgl.locator('#add-artwork').click();
   assert(await hpgl.locator('#upload-dialog').isHidden());
 }
 const popup=context.waitForEvent('page');
 await addArtwork();
 const page=await popup;page.on('pageerror',e=>errors.push(e.message));
 await page.locator('#upload-dialog').waitFor();
 assert.equal(new URL(page.url()).pathname,'/pdf');
 assert(!new URL(page.url()).searchParams.has('add'));
 await page.locator('#cancel-upload').click();
 await page.locator('#empty-add').click();
 const file=page.locator('#pdf-file'),all=page.locator('#show-all-files');
 const filter=await file.getAttribute('accept');
 for(const token of ['.pdf','.svg','.jpg','.jpeg','.jfif','.png','.webp','.tif','.tiff','.gif','.bmp','.avif','image/jpeg','image/png']){
   assert(filter.split(',').includes(token),token);
 }
 assert(await page.locator('#intent-file').isHidden());
 await page.locator('#intent-upload summary').click();
 await page.locator('#intent-file').setInputFiles({name:'settings.json',mimeType:'application/json',buffer:Buffer.from('{}')});
 await all.check();assert.equal(await file.getAttribute('accept'),null);
 await file.setInputFiles({name:'Photo.JpG',mimeType:'application/octet-stream',buffer:original});
 assert(await page.locator('#intent-upload').isHidden());
 assert.equal(await page.locator('#intent-file').inputValue(),'');
 await page.locator('#upload-submit').click();
 await page.waitForFunction(()=>document.querySelector('#preview').naturalWidth===1600&&document.querySelector('#document-detail').textContent.startsWith('Photo.JpG'));
 const picked=await api('/api/v1/documents/'+new URL(page.url()).searchParams.get('document'));
 assert.equal(picked.original_format,'jpg');
 assert.equal(picked.source_sha256,doc.source_sha256);
 assert(await page.locator('#page-choice').isHidden());
 assert.equal(await page.locator('#scale-label').innerText(),'Image scale ×');
 assert.equal(await page.locator('#media option[value=source]').textContent(),'Same as image size');
 assert.equal(await page.locator('#raster').inputValue(),'dither');assert.equal(await page.locator('#raster-palette').inputValue(),'selected');
 assert.match(await page.locator('#source-size-note').textContent(),/1024 × 663/);
 assert.equal(await page.locator('#original').getAttribute('href'),`/api/v1/documents/${picked.id}/original`);
 await page.screenshot({path:state+'/jpeg-preview.png',fullPage:true});
 // A small image keeps its native density when centered on a larger sheet.
 const caps=await api('/api/v1/capabilities'),media=caps.media_profiles.find(m=>m.sheet_size_mm[0]>200&&m.sheet_size_mm[0]<300);
 assert(media);const sheet=String(caps.media_profiles.indexOf(media));
 await page.locator('#media').selectOption(sheet);await page.locator('#center-paper').click();
 assert.equal(await page.locator('#scale').inputValue(),'1');
 for(const [i,axis] of ['x','y'].entries()){
   const offset=Number(await page.locator('#offset-'+axis).inputValue());
   assert(Math.abs(2*offset*25.4+doc.inspection.pages[0].source_size_mm[i]-media.sheet_size_mm[i])<.001);
 }
 assert.equal((await api(picked.status_url)).conversions.length,0);
 await page.locator('#convert-button').click();
 await page.waitForFunction(()=>!document.querySelector('#update-plot').disabled,null,{timeout:120000});
 const job=(await api(picked.status_url)).draft.jobs[0].job_id;
 assert.match(await(await fetch(base+'/api/jobs/'+job+'/source.hpgl')).text(),/PD/);
 await addArtwork();
 await page.locator('#upload-dialog').waitFor();
 assert.equal(context.pages().length,2);
 assert.equal(new URL(page.url()).searchParams.get('document'),picked.id);
 await page.bringToFront();
 assert(!await all.isChecked());assert.equal(await file.getAttribute('accept'),filter);
 await page.locator('#pdf-file').setInputFiles(state+'/test.png');await page.locator('#upload button.primary').click();
 await page.waitForFunction(()=>document.querySelector('#document-detail').textContent.startsWith('test.png')&&!document.querySelector('#convert-button').disabled);
 const pngId=new URL(page.url()).searchParams.get('document'),png=await done('/api/v1/documents/'+pngId);
 assert(png.inspection.image_input.transparency_on_white);assert.deepEqual(png.inspection.image_input.pixels,[120,90]);
 // Exercise the full raster-to-pen path. Use a small valid target sheet.
 await page.locator('#media').selectOption(sheet);await page.locator('#fit').click();
 await page.locator('#convert-button').click();
 await page.waitForFunction(()=>['ready','error','unsupported'].includes(document.querySelector('#work-status').dataset.phase)&&!!document.querySelector('#work-status').dataset.conversion,null,{timeout:180000});
 assert.equal(await page.locator('#work-status').getAttribute('data-phase'),'ready',await page.locator('#notice').textContent());
 const converted=(await api('/api/v1/documents/'+pngId)).conversions[0];assert.equal(converted.status,'ready',converted.error);
 await page.locator('#view').selectOption('source');
 const svg=await(await fetch(base+`/api/v1/conversions/${converted.id}/pages/0/source.svg`)).text();
 const image=Buffer.from(svg.match(/base64,([^" ]+)/)[1],'base64');assert.equal(image.readUInt32BE(16),2200);
 const pngOriginal=Buffer.from(await(await fetch(base+`/api/v1/documents/${pngId}/original`)).arrayBuffer());assert.deepEqual(pngOriginal,await readFile(state+'/test.png'));
 // Bypass the OS picker. A drop only fills in the dialog. The bytes identify
 // this download as WebP even though its filename and MIME type say JPEG.
 const webp=await readFile(state+'/test.webp');
 async function drop(selector,count){
   await page.locator(selector).evaluate((target,{bytes,count})=>{
     const dataTransfer=new DataTransfer();
     for(let i=0;i<count;i++)dataTransfer.items.add(new File([new Uint8Array(bytes)],'Download.jpg',{type:'image/jpeg'}));
     for(const type of ['dragover','drop'])target.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer}));
   },{bytes:[...webp],count});
 }
 const count=async()=>(await api('/api/v1/documents?summary=true')).documents.length;
 const before=await count();
 await drop('#review',2);assert.match(await page.locator('#upload-error').innerText(),/one document/);
 await drop('#upload-dialog',1);assert(await page.locator('#upload-error').isHidden());
 assert.equal(await count(),before);
 await page.locator('#upload-submit').click();
 await page.waitForFunction(()=>document.querySelector('#document-detail').textContent.startsWith('Download.jpg')&&!document.querySelector('#convert-button').disabled);
 const dropped=await api('/api/v1/documents/'+new URL(page.url()).searchParams.get('document'));
 assert.equal(await page.locator('#raster').inputValue(),'dither');
 await page.locator('#open-library').click();
 assert.match(await page.locator('#documents').innerText(),/WEBP · recipe not saved/);
 await page.locator('#close-library').click();
 await page.locator('#replace-source').click();
 await drop('#upload-dialog',1);
 // Repeating the handoff refreshes the tabs but must leave the pending
 // replacement and its selected file alone.
 const tab=await page.locator('#document-tabs [role=tab]').first().elementHandle();
 await addArtwork();
 await page.waitForFunction(old=>!old.isConnected,tab);
 await page.bringToFront();
 assert.equal(context.pages().length,2);
 assert.equal(await file.evaluate(input=>input.files[0].name),'Download.jpg');
 assert(await page.locator('#replacement-hint').isVisible());
 assert(await page.locator('#intent-upload').isHidden());
 await page.locator('#cancel-upload').click();
 assert.equal(await count(),before+1);
 for(const ext of ['webp','tif','gif','bmp','avif']){
   const bytes=await readFile(state+'/test.'+ext),format=ext==='tif'?'tiff':ext;
   const image=ext==='webp'?dropped:await done((await upload(bytes,'test.'+ext)).status_url);
   assert.equal(image.original_format,format);assert.deepEqual(image.inspection.image_input.pixels,[120,90]);
   const response=await fetch(base+image.status_url+'/original');
   assert.equal(response.headers.get('content-type'),'image/'+format);
   assert.equal(response.headers.get('content-disposition'),'attachment; filename=original.'+format);
   assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
 }
 const multi=await readFile(state+'/pages.tiff');
 const rejected=await done((await upload(multi,'pages.tiff')).status_url,'error');
 assert.match(rejected.error,/single page/);assert.doesNotMatch(rejected.error,/Traceback/);
 assert.deepEqual(Buffer.from(await(await fetch(base+rejected.status_url+'/original')).arrayBuffer()),multi);
 const unknown=Buffer.from('unknown image format');
 const invalid=await done((await upload(unknown,'photo.jpg')).status_url,'error');
 assert.match(invalid.error,/supported still image/);assert.doesNotMatch(invalid.error,/Traceback/);
 assert.deepEqual(Buffer.from(await(await fetch(base+invalid.status_url+'/original')).arrayBuffer()),unknown);
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({passed:true,state,jpeg_pixels:doc.inspection.image_input.pixels,preview_width:1600,comparison_width:2200,png_conversion:converted.id}));
}catch(e){console.error(logs);throw e;}finally{await browser?.close();server.kill('SIGTERM');}
