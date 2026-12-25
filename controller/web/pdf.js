import {bindPaperUnits,onPaperUnitChange,paperSize,readPaperField,writePaperField} from '/paper-units.js';
import {studioNavigation,openStudio,sourceLinks} from '/studio-navigation.js';
import {usablePen,outputSlot,entrySources,resolveRecipePens,slotMaterial,unavailableSlots,recipeKey,screenPenChoices,rasterChannels,rasterRoleLabel,rasterAssignmentIssue,closestImagePen} from '/pdf-pens.js';
import {renderPreviewControls,migrateStudioStorage,stable,renderDocumentTabs,renderDocumentLibrary,chooseDocumentName,confirmDocumentClose,editHistory,renderStudioProgress,wireStudioTrays,studioNotice as notice} from '/studio.js';
import {previewNavigation} from '/preview-navigation.js';
import {pdfPreview} from '/pdf-preview.js';
import {fitsLoading,loadingIssue,profileOptions,sameSheet} from '/paper-catalog.js';
import {sheetAngle,sheetAxes,loadSheet,turnSheet,placePage} from '/pdf-paper.js';
import {replaceSourceRecipe} from '/pdf-recipe.js';
import {revealInk,renderInkSets,penTargets,nearest,equivalent,colorName,editCarousel,newInkId} from '/inksets.js';
for(const storage of [sessionStorage,localStorage])migrateStudioStorage(storage,'plotline-pdf-workspace');
let carousel=null,inkMapping={},stylePages=[],rasterInks={},rasterScreenInks=[];
const $ = (id) => document.getElementById(id);
renderPreviewControls($('preview-tools'),{onFit:()=>navigation.reset(),onZoom:factor=>navigation.zoomBy(factor)});
const clone = (value) => structuredClone(value);
let caps,
  doc,
  current,
  inks = [],
  poll,
  selectionToken = 0,
  posting = false,
  mediaSnapshot = null,
  paperOffsetsMm = [0, 0];
let updatingPlot = null;
let hardwareEnabled = false, placementStatus = null, pageScale = 1;
bindPaperUnits();
const defaults = () => [
  { id: "black", label: "Black", color_srgb: "#000000", width_mm: 0.3 },
  { id: "red", label: "Red", color_srgb: "#ff0000", width_mm: 0.3 },
  { id: "green", label: "Green", color_srgb: "#008000", width_mm: 0.3 },
];
const defaultPolicies = {
  fill: { mode: "crosshatch", spacing_mm: 2, angle_deg: 45 },
  stroke_width_tolerance: 0.75,
  thin_detail_thickening: 0.75,
  stroke_width_mode: "preserve",
  raster: "reject",
  gradients: "reject",
  transparency: "reject",
  blend_modes: "reject",
  soft_masks: "reject",
};
const number = (id) => $(id).hasAttribute('data-paper-length')?readPaperField($(id)):Number($(id).value);

function node(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "X-Plotline-Request": "1", ...options.headers },
  });
  const value = await response.json();
  if (!response.ok) throw Object.assign(Error(value.error || response.statusText),{status:response.status});
  return value;
}
function sourcePage() {
  return doc?.inspection?.pages.find((p) => p.page_index === number("page"));
}
function sourceLabel() {
  return doc.original_format==='svg'?'Imported SVG':doc.original_format?'Original image':'Original PDF';
}
const sizeText=paperSize;
// As with the paper fields, keep the exact fitted value in the recipe until
// the user actually edits it. A long decimal should not hide in a narrow input.
function showScale(scale) {
  pageScale = scale;
  $("scale").value = Number.isFinite(scale) ? Number(scale.toPrecision(8)) : "";
}
$("scale").oninput = () => { pageScale = number("scale"); };
function showOffsets(offsets = paperOffsetsMm) {
  paperOffsetsMm = [...offsets];
  ["x", "y"].forEach((axis, i) => writePaperField($(`offset-${axis}`),offsets[i]));
}
function paperLabels(value=$('media').value) {
  if (!doc?.inspection) return;
  const kind=doc.inspection.image_input?'Image':doc.inspection.svg_input?'SVG':'PDF';
  $('page-choice').hidden=kind==='Image';
  $('page-label').textContent=`Received ${kind} page`;
  $('scale-label').textContent=`${kind} scale ×`;
  for (const option of $("page").options) {
    const p = doc.inspection.pages.find(
      (p) => p.page_index === Number(option.value),
    );
    option.textContent = `${p.page_index + 1} · ${sizeText(p.source_size_mm)}`;
  }
  const select=$('media');
  const sourceSize=kind==='Image'?'Same as image size':`Same as ${kind} page`;
  select.replaceChildren(new Option(sourceSize,'source'),...profileOptions(caps.media_profiles,(_,i)=>i));
  if(mediaSnapshot){
    const index=caps.media_profiles.findIndex(p=>sameSheet(p.sheet_size_mm,mediaSnapshot.sheet_size_mm));
    if(index>=0)value=String(index);
    else if(stable(mediaSnapshot)===stable(sourcePage()?.default_media))value='source';
    else{
      value='intent';
      select.add(new Option(`Saved sheet · ${sizeText(mediaSnapshot.sheet_size_mm)}`,value));
    }
  }
  select.value=value;
  paperSummary();
}
function placementKey(target) {
  return stable([activeEntry.key,number('page'),target,number('rotation'),pageScale,paperOffsetsMm,$('use-loaded-paper').checked]);
}
function renderPlacement(target,issue,placed) {
  $('loaded-paper-option').hidden = !hardwareEnabled || !target;
  if (placementStatus && placementStatus.key !== placementKey(target)) placementStatus = null;
  const status = placementStatus;
  for (const button of document.querySelectorAll('.placement-actions button'))
    button.disabled = !!issue || !!status?.pending;
  let message = '', warning = false;
  if (status?.pending) message = 'Measuring the loaded drawing area…';
  else if (status?.error) {
    message = status.error;
    warning = true;
  } else if (status) {
    if (status.observation) {
      const {limits:[x0,y0,x1,y1],units_per_mm,observed_at} = status.observation;
      const measured = [(x1-x0)/units_per_mm,(y1-y0)/units_per_mm];
      if (sheetAngle(target)%180) measured.reverse();
      const time = new Date(observed_at).toLocaleTimeString();
      message = `Measured ${sizeText(measured,{precision:3})}\n` +
        `Usable area ${sizeText(status.rect.slice(2),{precision:3})}\n` +
        `Read at ${time}. Plot checks again.`;
    }
    // With unequal margins a page can fit by size and still cross one edge.
    if (placed.some((v,i) => paperOffsetsMm[i] < status.rect[i] - 1e-7 ||
        paperOffsetsMm[i] + v > status.rect[i] + status.rect[i+2] + 1e-7)) {
      message += (message ? '\n' : '') + 'The page extends beyond the printable area. ' +
        (status.onPaper ? 'Use Fit to paper to resize it and keep it centered on the sheet.' : 'Use Fit to printable area to resize it.');
      warning = true;
    }
  }
  $('placement-status').textContent = message;
  $('placement-status').hidden = !message;
  $('placement-status').classList.toggle('warning', warning);
}
function paperSummary() {
  const source = sourcePage();
  if (!source) return;
  const target = media(),
    scale = pageScale;
  let size = [...source.source_size_mm];
  if (number("rotation") % 180) size.reverse();
  const placed = size.map((v) => v * scale);
  const sheet = target?.sheet_size_mm || source.source_size_mm;
  const printable = target?.printable_rect_mm.slice(2) || sheet;
  $('turn-sheet').disabled=!target;
  const loading=$('sheet-loading');
  loading.replaceChildren();
  if(target)for(const angle of [0,90,180,270]){
    const [feed,across]=sheetAxes(target,angle),valid=fitsLoading(feed,across);
    if(!valid && angle!==sheetAngle(target))continue;
    const side=['left','top','right','bottom'][angle/90];
    const option=new Option(`${sizeText([across])} · wide margin ${side}${valid?'':' · unavailable'}`,String(angle));
    option.disabled=!valid;
    loading.add(option);
  }
  loading.disabled=loading.options.length<2;
  if(target)loading.value=String(sheetAngle(target));
  const issue=paperLoadingIssue();
  renderPlacement(target,issue,placed);
  $('sheet-loading-issue').textContent=issue;$('sheet-loading-issue').hidden=!issue;
  $("paper-summary").textContent =
    `Placed page ${sizeText(placed)}\nTarget sheet ${sizeText(sheet)}\nTarget printable area ${sizeText(printable)}`;
  $("source-size-note").textContent =
    `Scale 1× uses the received ${sizeText(source.source_size_mm)} PDF.`;
  if(doc.inspection?.image_input){
    const input=doc.inspection.image_input;
    $('source-size-note').textContent=`Original image: ${input.pixels.join(' × ')} pixels. Scale 1× uses ${input.resolution_ppi.map(v=>Math.round(v)).join(' × ')} pixels/inch (${sizeText(source.source_size_mm)}).`;
  }
  if(doc.inspection?.svg_input){
    $('source-size-note').textContent=`Original SVG page: ${sizeText(source.source_size_mm)}. Scale 1× preserves that page size. ${doc.inspection.svg_input.notes.join(' ')}`;
  }
  const requested = [
    ...new Map(
      (doc.captures || [])
        .filter((c) => c.requested_size_mm)
        .map((c) => [JSON.stringify(c.requested_size_mm), c.requested_size_mm]),
    ).values(),
  ];
  const differs = requested.some((size) =>
    size.some((v, i) => Math.abs(v - source.source_size_mm[i]) > 0.1),
  );
  $("capture-note").hidden = !differs;
  $("capture-note").textContent = differs
    ? `Matching desktop print ticket${requested.length > 1 ? "s" : ""}: ${requested.map(sizeText).join("; ")}. Received PDF: ${sizeText(source.source_size_mm)}. Scale below is relative to the received PDF; it does not include any scaling done before capture.`
    : "";
}
function paperLoadingIssue(){
  const target=doc&&sourcePage()?media():null;
  if(!target)return '';
  const [feed,across]=sheetAxes(target),issue=loadingIssue(feed,across);
  if(!issue)return '';
  return issue+(fitsLoading(across,feed)?' Choose another paper loading.':' Choose another target sheet.');
}
function readIntent() {
  const index = number("page"),
    source = sourcePage();
  const base = activeEntry?.recipe || doc.intent;
  const originalPage = base?.pages.find((p) => p.page_index === index);
  const selection = {
    page_index: index,
    source_size_mm: originalPage?.source_size_mm || source.source_size_mm,
    placement: {
      scale: pageScale,
      rotation_deg: number("rotation"),
      offset_mm: [...paperOffsetsMm],
    },
  };
  const target = media();
  if (target) selection.target_media = target;
  const policies = {
    fill: { mode: $("fill").value },
    stroke_width_tolerance: number("tolerance"),
    soft_masks: "reject",
  };
  if($("stroke-mode").value==='pen')policies.stroke_width_mode='pen';
  if($('overlap-strokes').checked)policies.overlap_strokes=true;
  if(number('thin-detail')>0)policies.thin_detail_thickening=number('thin-detail');
  if (["hatch", "crosshatch", "feathered"].includes(policies.fill.mode))
    Object.assign(policies.fill, {
      spacing_mm: number("spacing"),
      angle_deg: number("angle"),
    });
  if (policies.fill.mode === "feathered")
    policies.fill.feather_distance_mm = number("feather");
  for (const key of ["raster", "gradients", "transparency", "blend_modes"])
    policies[key] = $(key).value;
  if(policies.raster==='dither') policies.raster_settings={
    screening:$('raster-screening').checked,palette:$('raster-palette').value,
    fullness:number('raster-fullness')/100,edge_falloff_mm:number('raster-falloff'),
    black_treatment:$('raster-black').value,inks:clone(rasterInks),
    ...($('raster-palette').value==='selected'?{screen_inks:clone(rasterScreenInks)}:{})
  };
  return {
    schema: "plotline.print-intent/1",
    source_sha256: doc.source_sha256,
    title: base?.title || doc.name,
    pages: [selection],
    palette: {
      schema: "plotline.palette/1",
      id: "document-palette",
      label: "Document inks",
      inks: clone(inks),
    },
    bindings: base?.bindings || [],
    ...(Object.keys(inkMapping).length?{ink_mapping:clone(inkMapping)}:{}),
    ...(base?.authoring?{authoring:clone(base.authoring)}:{}),
    policies,
  };
}
function previewKey(intent, index) {
  const page = intent?.pages.find((p) => p.page_index === index);
  if (!page) return null;
  const media = page.target_media || {
    sheet_size_mm: page.source_size_mm,
    printable_rect_mm: [0, 0, ...page.source_size_mm],
    content_inset_mm: 0,
  };
  const policies = clone(intent.policies || defaultPolicies);
  policies.stroke_width_mode ||= "preserve";
  policies.overlap_strokes ||= false;
  policies.thin_detail_thickening ||= 0;
  const fill = policies.fill;
  if (!["hatch", "crosshatch", "feathered"].includes(fill.mode)) {
    delete fill.spacing_mm;
    delete fill.angle_deg;
  }
  if (fill.mode !== "feathered") delete fill.feather_distance_mm;
  // Palette names and inventory provenance do not alter this preview. Ink IDs,
  // labels, widths, colors and bindings do. Compare only the selected page.
  const value = {
    source: intent.source_sha256,
    page: index,
    placement: page.placement,
    media: {
      sheet: media.sheet_size_mm,
      printable: media.printable_rect_mm,
      inset: media.content_inset_mm,
      calibration: media.calibration,
    },
    inks: intent.palette?.inks.map(({ source, ...ink }) => ink),
    bindings: intent.bindings || [],
    ink_mapping: intent.ink_mapping || {},
    policies,
  };
  function canonical(v) {
    if (typeof v === "number") return Number(v.toFixed(9));
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, canonical(v[k])]),
      );
    return v;
  }
  return JSON.stringify(canonical(value));
}
// Keep the disabled button, visible status and its corrective action in sync.
// Current choices take precedence over an earlier conversion's error message.
function previewProblem(){
  if(doc?.status!=='ready'||!sourcePage())return null;
  const paper=paperLoadingIssue();
  if(paper)return {text:paper,target:'paper'};
  if($('raster').value==='dither'){
    const settings=rasterRoleSettings(),channels=imageChannels(),issue=rasterIssue(channels);
    if(issue&&!channels.length)return {text:issue,target:'raster-screening'};
    const missing=channels.filter(c=>c.unavailable||c.required&&c.missing);
    if(missing.length){
      const names=missing.map(c=>c.label.toLowerCase()).join(', ');
      const auto=settings.screening&&settings.palette==='auto';
      const text=auto&&channels.every(c=>c.missing)?'Assign K for black and C, M, Y for color images.':
        auto&&settings.black_treatment==='off'&&!autoChannelFailure()&&!channels.some(c=>c.unavailable)?'Choose K for monochrome or C, M, Y for color.':
        missing.length===1?`Choose a pen for ${names} (${missing[0].id}).`:'Assign pens for '+names+'.';
      return {text,target:'images',detail:issue+' Open Image pens to match the closest loaded colors.'};
    }
    if(settings.screening&&settings.palette==='selected'){
      if(!availablePens().length)return {text:'Load a screening pen with a known diameter.',target:'document'};
      if(!rasterScreenInks.length)return {text:'Select at least one screening pen.',target:'raster-loaded-pens'};
      if(screenIssues().length)return {text:'Replace unavailable screening pens.',target:'raster-loaded-pens'};
    }
  }
  const slots=penIssues();
  if(slots.length)return {text:`Check pen${slots.length===1?'':'s'} in slot${slots.length===1?'':'s'} ${slots.join(', ')}.`,
    detail:'Load a colored pen with a known diameter or remap the affected document inks.',target:'document'};
  return null;
}
function updateGeneration() {
  let same = false;
  if (doc?.status === "ready" && sourcePage()) {
    same =
      !!current &&
      previewKey(readIntent(), number("page")) ===
        previewKey(current.intent, number("page"));
  }
  const running = current && ["queued", "running"].includes(current.status);
  const problem=previewProblem();
  const matched = same && (current.status === "ready" || running);
  const lossPage=current?.result?.pages?.find(p=>p.page_index===number('page'));
  const expired=matched&&lossPage?.preview_available===false;
  const oldPreview=matched&&current.status==='ready'&&(!lossPage?.artifacts?.detail_loss||(lossPage.detail_loss?.version||0)<2);
  const prepared=preparedPage(),job=prepared?.job_id?prepared:null;
  const needsPreparation=matched&&!running&&!prepared;
  $("convert-button").disabled = !!placementStatus?.pending || !!problem || posting || doc?.status !== "ready" || (matched&&!oldPreview&&!expired&&(!needsPreparation||!!updatingPlot));
  $("convert-button").textContent =
    posting || (running && same) || (!!updatingPlot && same)
      ? "Generating pen preview…"
      : expired ? 'Rebuild preview' : oldPreview ? 'Update pen preview' : needsPreparation&&activeEntry?.preparationError ? 'Retry plot preparation' : "Preview pen strokes";
  $("update-plot").disabled=!!placementStatus?.pending || !!problem || posting || !!updatingPlot || !job;
  $("update-plot").textContent="Open plot ↗";
  $("update-plot").title=job?'Open these pen strokes in HPGL Studio':prepared?.status==='empty'?'This page has no drawable pen paths.':updatingPlot?'Finishing the pen preview and registering its plot.':'Preview the current pen settings first.';
  const previewReady=matched&&!running&&!oldPreview&&!expired&&!problem&&!!prepared;
  $("convert-button").classList.toggle("primary",doc?.status==="ready"&&!previewReady&&!problem);
  $("update-plot").classList.toggle("primary",!!job&&!$("update-plot").disabled);
  renderProgress(problem);
  const reason=!doc?'Open a document to begin.':doc.status==='error'?'Unable to read this document.':doc.status!=='ready'?'Reading the document…':
    placementStatus?.pending?'Measuring the loaded drawing area…':posting?'Submitting preview choices…':
    problem?.detail||problem?.text||(running&&same?'Generating a preview for these settings.':
      updatingPlot&&same?'Finishing the pen preview and registering its plot.':
      expired?'Preview expired. Rebuild to update it.':matched&&!oldPreview&&!needsPreparation?'Preview matches these settings.':
      'Preview the pen strokes for this page with the current settings.');
  $('dirty').textContent=reason;
  // Some browsers send hover events over disabled buttons to their parent.
  const button=$('convert-button');
  button.title=button.parentElement.title=button.disabled?reason:'';
}
function dirty(event) {
  if(event?.target?.id==='raster' && rasterDecisionFailure(current) && $('raster').value!=='reject')notice();
  captureRecipe(event);paperSummary();updateGeneration();documentState();
}

function sourceInks() {
  if(doc?.intent?.palette)return doc.intent.palette.inks;
  return (stylePages.find(p=>p.page_index===number('page'))?.source_styles||sourcePage()?.source_styles||[]).map(i=>({...i,label:`${colorName(i.color_srgb)} ${i.kind==='fill'?'fill':i.width_mm.toPrecision(5)+' mm'}`}));
}
function mappedInk(source) {return inks.find(i=>i.id===(inkMapping[source.id]||source.id))||nearest(source,inks);}
function initializeMapping(intent) {
  inkMapping=clone(intent?.ink_mapping||{});
  if(!doc?.intent?.palette)for(const page of stylePages)for(const ink of page.source_styles||[])if(!inkMapping[ink.id]&&inks.length)inkMapping[ink.id]=nearest(ink,inks).id;
}
function mappedSlots() {
  return Object.fromEntries(sourceInks().map(source=>[source.id,outputSlot(mappedInk(source),carousel)]));
}
let imageMode=false;
function renderInks() {
  if(!doc)return;
  renderRasterPens();
  const sources=sourceInks();
  const summary=$('ink-summary'),colors=new Map();
  for(const ink of sources){const color=ink.color_srgb.toLowerCase();if(!colors.has(color))colors.set(color,ink);if(colors.size>8)break;}
  summary.replaceChildren();
  for(const [color,ink] of [...colors].slice(0,8)){
    const swatch=node('span','','ink-swatch');swatch.style.backgroundColor=color;swatch.title=ink.label||colorName(color);
    swatch.setAttribute('role','img');swatch.setAttribute('aria-label',`Document color: ${colorName(color)}`);summary.append(swatch);
  }
  if(colors.size>8){const more=node('span','…','ink-overflow');more.title='More document colors';more.setAttribute('aria-label',more.title);summary.append(more);}
}
// The same carousel supports two independent maps. Image roles never become
// vector source IDs, even if a document ink itself is named C, M, Y or K.
function renderPenDrawer(channels){
  if(!doc)return;
  if(!channels.length)imageMode=false;
  $('ink-modes').hidden=!channels.length;
  $('document-inks').setAttribute('aria-pressed',String(!imageMode));
  $('image-inks').setAttribute('aria-pressed',String(imageMode));
  const entry=activeEntry,hasPens=availablePens().length>0,match=$('map-automatically');
  const common={carousel,allowOrder:false,toolbarHost:$('ink-actions'),onEditSlot:editPhysicalPen,
    targetIssue:t=>t.slot&&t.ink?.state!=='loaded'?'This slot is empty or unavailable.':t.ink?.width_mm==null?'Record the measured diameter using Edit before converting.':t.ink.color?.toLowerCase()==='#ffffff'?'White clears paper. Choose a colored pen.':'',
    onRefresh:()=>refreshCarousel().catch(e=>notice(e.message))
  };
  if(imageMode){
    const targets=penTargets(carousel),mapping={};
    // Preserve document-only inks from authored or saved recipes. Only the
    // physical slots participate in automatic matching.
    for(const ink of inks)if(!outputSlot(ink,carousel)&&ink.width_mm>0&&ink.color_srgb.toLowerCase()!=='#ffffff'){
      targets.push({id:'ink:'+ink.id,ink,label:'Document',custom:true});
    }
    if(channels.some(c=>!c.ink))targets.unshift({id:0,label:'Unassigned',ink:null});
    for(const c of channels)mapping[c.id]=c.slot||(c.ink?'ink:'+c.ink.id:0);
    renderInkSets($('inks'),{...common,inks:channels,targets,mapping,roleLabels:true,hideEmptyCustomTargets:true,nearestPen:closestImagePen,
      title:'Choose a channel, then a pen below.',
      onAssign:([role],target)=>entry===activeEntry&&assignChannel(role,target)
    });
    const missing=channels.filter(c=>c.missing);
    match.textContent=missing.length?'Match closest pens':'Rematch all image pens';
    match.title=missing.length?'Match unassigned or unavailable image pens and keep your other choices.':'Replace all active image assignments with the closest loaded colors.';
    match.disabled=!hasPens;
    $('ink-note').textContent=!hasPens?'Load colored pens and record their diameters using Edit.':
      missing.length?'Matching fills only missing channels. One pen can serve several channels.':'Each channel is shown above its pen. Choose a channel to change its assignment.';
  }else{
    const sources=sourceInks(),issues=penIssues();
    renderInkSets($('inks'),{...common,inks:sources,mapping:mappedSlots(),title:'Source document inks',acceptedLabel:'mapped',
      isAccepted:(source,slot,pen)=>slot>0&&usablePen(pen)&&equivalent(mappedInk(source),pen),
      onAssign:(ids,target)=>entry===activeEntry&&assignPdfPens(ids,target.slot)
    });
    match.textContent='Map automatically';
    match.title='Choose the closest loaded color, then the closest measured diameter';
    match.disabled=!sources.length||!hasPens;
    $('ink-note').textContent=issues.length?`Slot${issues.length===1?'':'s'} ${issues.join(', ')}: load a colored pen and record its diameter, or remap these inks.`:`${sources.length} source inks. Select an ink, then a destination pen. Stacks expand to individual inks or Select all.`;
  }
  if(!hasPens)match.title='Record a loaded colored pen with a measured diameter first.';
}
function inkForPen(ink){
  let target=inks.find(i=>equivalent(i,ink)&&i.source?.slot===ink.source?.slot);
  if(target)Object.assign(target,ink);
  else {target={...ink,id:newInkId('output')};inks.push(target);}
  return target;
}
function bindPdfOutput(ids,ink){
  const target=inkForPen(ink);
  for(const id of ids)inkMapping[id]=target.id;
  return target;
}
function assignPdfOutput(ids,ink,slot) {
  const target=bindPdfOutput(ids,ink);
  dirty();renderInks();queueMicrotask(()=>revealInk($('inks'),ids[0]));
  notice(`Assigned ${ids.length} source ink${ids.length===1?'':'s'} to ${slot?'slot '+slot+': ':''}${target.label} · ${target.width_mm} mm. Click “Preview pen strokes” to see the result.`);
  return true;
}
function availablePens(){return Object.entries(carousel?.slots||{}).filter(([,p])=>usablePen(p)).map(([slot,p])=>({...p,slot:Number(slot)}));}
function outputPen(pen,slot){return slotMaterial(pen,slot,carousel);}
function mapAutomatically(){
  if(imageMode)return matchImagePens();
  const pens=availablePens(),sources=sourceInks();if(!pens.length)return;
  for(const source of sources){const pen=nearest(source,pens);bindPdfOutput([source.id],outputPen(pen,pen.slot));}
  dirty();renderInks();notice(`Mapped ${sources.length} source inks to loaded pens by closest color, then closest diameter. Preview pen strokes to see the result.`);
}
function assignPdfPens(ids,slot) {
  const pen=carousel.slots[slot];
  if(pen?.state!=='loaded'||pen.width_mm==null||pen.color?.toLowerCase()==='#ffffff')throw Error('Choose a loaded colored pen with a measured diameter.');
  return assignPdfOutput(ids,outputPen(pen,slot),slot);
}
async function editPhysicalPen(slot) {
  const next=await editCarousel(carousel,slot);
  if(!next)return;
  try{adoptCarousel(await api('/api/carousel',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(next)}));}catch(e){notice(e.message);}
}
function penIssues(){return activeEntry?unavailableSlots(activeEntry.recipe,sourceInks(),carousel):[];}
function screenIssues(){return $('raster').value==='dither'&&$('raster-screening').checked&&$('raster-palette').value==='selected'?screenPenChoices(inks,rasterScreenInks,carousel).missing:[];}
function rasterRoleSettings(){return {screening:$('raster-screening').checked,palette:$('raster-palette').value,black_treatment:$('raster-black').value,inks:rasterInks};}
function imageChannels(){
  if($('raster').value!=='dither')return [];
  const settings=rasterRoleSettings(),channels=rasterChannels(settings,inks,carousel);
  if(settings.screening&&settings.palette==='auto'){
    // Auto chooses K or CMY for each image during conversion. Keep valid
    // monochrome-only and color-only recipes usable. A failed run can tell
    // us exactly which other channels were needed on this particular page.
    const needed=autoChannelFailure();
    const incomplete=channels.find(c=>c.id==='K').missing&&channels.some(c=>c.id!=='K'&&c.missing);
    // A missing color reveals the entire CMY group, even if the previous
    // recipe had already supplied one or two members of it.
    for(const channel of channels){
      const detected=channel.id==='K'?needed.includes('K'):/[CMY]/.test(needed);
      if(detected||!needed&&incomplete&&settings.black_treatment==='off')channel.required=true;
    }
  }
  return channels;
}
function assignChannel(role,target){
  const ink=target.slot?inkForPen(outputPen(target.ink,target.slot)):target.ink;
  rasterInks[role]=ink.id;
  dirty();renderRasterPens();revealInk($('inks'),role);
  return true;
}
function matchImagePens(){
  const pens=availablePens(),channels=imageChannels(),missing=channels.filter(c=>c.missing);
  if(!pens.length||!channels.length)return;
  for(const channel of missing.length?missing:channels){
    const pen=closestImagePen(channel,pens);
    rasterInks[channel.id]=inkForPen(outputPen(pen,pen.slot)).id;
  }
  dirty();renderRasterPens();
}
function rasterIssue(channels=imageChannels()){
  if($('raster').value!=='dither')return '';
  const settings=rasterRoleSettings();
  const issue=rasterAssignmentIssue(settings,inks);
  if(channels.some(c=>c.unavailable))return 'An image pen is unavailable. Match missing pens or choose a loaded pen with a known diameter.';
  if(settings.screening&&settings.palette==='auto'&&channels.some(c=>c.required&&c.missing))
    return (issue?issue+' ':'')+'Auto uses cyan, magenta and yellow for color images and black for monochrome.';
  return issue;
}
function adoptCarousel(next){
  if(carousel&&next.revision<=carousel.revision)return;
  stashEntry();const previous=carousel;carousel=next;
  for(const entry of workspaceDocs){
    const refresh=value=>resolveRecipePens(value,entrySources(entry),carousel,previous);
    entry.recipe=refresh(entry.recipe);entry.history.refresh(refresh);
  }
  if(activeEntry)applyRecipe();remember();documentState();
}
async function refreshCarousel(){adoptCarousel(await api('/api/carousel'));}
function refreshWhenVisible(){if(!document.hidden&&!document.querySelector('dialog[open]'))refreshCarousel().catch(()=>{});}
window.addEventListener('focus',refreshWhenVisible);
document.addEventListener('visibilitychange',refreshWhenVisible);
setInterval(refreshWhenVisible,4000);
const rasterDecisionMessage = 'Raster images is set to "Require a decision". Open Images & effects, choose "Draw with pens", and assign channel pens. You can also choose "Omit", "Reserve blank space", or "Box with an X".';
function rasterDecisionFailure(conversion) {
  return conversion?.status==='unsupported' && conversion.intent?.policies?.raster==='reject' && conversion.error?.includes('raster image');
}
function autoChannelFailure(){
  if(current?.intent?.policies?.raster_settings?.palette!=='auto'||!pageSelection(current.intent))return '';
  return current.error?.match(/Assign a document pen for raster channel\(s\): ([CMYK, ]+)/)?.[1]||'';
}
function conversionError(conversion) {
  // Old conversion records remain immutable. Explain their terse legacy error
  // when reopened, while preserving any other unsupported features in the list.
  return (conversion.error||'Conversion needs attention').replace(/(^|; )raster image:\s*(?=;|$)/g,(_,prefix)=>prefix+'raster image: '+rasterDecisionMessage);
}
function rasterControls() {
  const count=sourcePage()?.image_paints||0;
  const needsDecision=count>0&&$('raster').value==='reject';
  $('raster-decision-hint').hidden=!needsDecision;
  $('raster-decision-hint').textContent=needsDecision?`This page contains ${count} raster image${count===1?'':'s'}. Choose Draw with pens and assign channel pens, or choose how to omit or replace the image${count===1?'':'s'}.`:'';
  $('raster-controls').hidden=$('raster').value!=='dither';
  const screening=$('raster-screening').checked;
  $('raster-palette').disabled=!screening;
  $('raster-fullness').disabled=!screening;
  $('raster-fullness-value').textContent=$('raster-fullness').value+'%';
  $('raster-falloff').disabled=!screening||number('raster-fullness')===100;
  const selected=$('raster-palette').value==='selected';
  const settings=rasterRoleSettings(),channels=imageChannels();
  $('image-pens').hidden=!channels.length;
  $('match-missing').hidden=!channels.some(c=>c.missing);
  $('match-missing').disabled=!availablePens().length;
  $('match-missing').title=$('match-missing').disabled?'Load a colored pen with a known diameter first.':'Use the closest loaded colors for missing pens only.';
  const rows=$('raster-inks');
  rows.replaceChildren();
  for(const channel of channels){
    const {id,label,ink,slot,missing,unavailable,required}=channel;
    const row=node('div',null,'channel-row'),button=node('button');
    button.id='raster-ink-'+id;button.type='button';button.dataset.ink=ink?.id||'';
    button.setAttribute('aria-controls','ink-drawer');
    button.setAttribute('aria-describedby','raster-assignment-hint');
    button.setAttribute('aria-invalid',String(missing&&(required||unavailable)));
    const swatch=node('span',null,'screen-swatch');
    if(ink&&!unavailable)swatch.style.backgroundColor=ink.color_srgb;
    const name=unavailable?`Slot ${slot} needs attention`:ink?`${ink.label} · ${ink.width_mm} mm`:'Choose pen';
    button.title=rasterRoleLabel(id,settings)+(slot?' · Slot '+slot:'')+' · '+name;
    button.append(swatch,node('strong',label),node('span',name));
    button.onclick=()=>openInks(true,id);
    row.append(button);
    if(ink){
      const clear=node('button','×','clear-channel');clear.type='button';
      clear.setAttribute('aria-label','Clear '+label+' pen');
      clear.onclick=()=>{delete rasterInks[id];dirty();renderRasterPens();$('raster-ink-'+id).focus({preventScroll:true});};
      row.append(clear);
    }
    rows.append(row);
  }
  const issue=rasterIssue(channels);
  $('raster-assignment-hint').textContent=issue;$('raster-assignment-hint').hidden=!issue;
  renderPenDrawer(channels);
  $('raster-selected').hidden=!screening||!selected;
  $('raster-hint').textContent=!screening?(channels.length?'Black treatment uses the assigned black pen.':''):
    selected?'Selected pens use scanned colors when available and each pen’s diameter.':
    settings.palette==='auto'?(issue?'':'Auto uses cyan, magenta and yellow for color images and black for monochrome. Match all four to cover both.'):
    'Channel pens may have any name. Cyan can use turquoise.';
}
function renderScreenPens() {
  const container=$('raster-screen-pens');container.replaceChildren();
  const {loaded,missing}=screenPenChoices(inks,rasterScreenInks,carousel);
  for(const {ink,pen,slot,selectedIds} of loaded) {
    const label=node('label',undefined,'screen-pen');
    const box=node('input');box.type='checkbox';box.dataset.ink=ink?.id||'slot:'+slot;
    box.checked=selectedIds.length>0;
    box.disabled=!box.checked&&rasterScreenInks.length>=8;
    const swatch=node('span','','screen-swatch');swatch.style.backgroundColor=pen.measured_color||pen.color;
    swatch.title=pen.measured_color?`Scanned color ${pen.measured_color}`:`Declared color ${pen.color} · no scan applied`;
    label.append(box,swatch,node('span',`Slot ${slot}: ${pen.label||colorName(pen.color)} · ${pen.width_mm} mm`));
    box.onchange=event=>{
      event.stopPropagation();
      let id=ink?.id;
      if(!id){const added={id:newInkId('screen'),...outputPen(pen,slot)};inks.push(added);id=added.id;}
      else if(box.checked)Object.assign(ink,outputPen(pen,slot));
      rasterScreenInks=rasterScreenInks.filter(k=>!selectedIds.includes(k));
      if(box.checked)rasterScreenInks.push(id);
      dirty();renderRasterPens();
    };
    container.append(label);
  }
  const unavailable=$('raster-missing-pens');unavailable.replaceChildren();unavailable.hidden=!missing.length;
  if(missing.length)unavailable.append(node('p','Previously selected inks without a loaded match. Remove these selections or use loaded pens.','small'));
  for(const ink of missing){
    const label=node('label',undefined,'screen-pen'),box=node('input');box.type='checkbox';box.checked=true;box.dataset.ink=ink.id;
    label.append(box,node('span',`${ink.label} · ${ink.width_mm??'?'} mm · not loaded`));
    box.onchange=event=>{event.stopPropagation();rasterScreenInks=rasterScreenInks.filter(id=>id!==ink.id);dirty();renderRasterPens();};
    unavailable.append(label);
  }
  $('raster-screen-count').textContent=`${loaded.filter(c=>c.selectedIds.length).length} of ${loaded.length} loaded pens selected${missing.length?` · ${missing.length} unavailable selection${missing.length===1?'':'s'}`:''}`;
  $('raster-loaded-pens').disabled=!loaded.length;
}
$('raster-loaded-pens').onclick=()=>{
  rasterScreenInks=screenPenChoices(inks,rasterScreenInks,carousel).loaded.slice(0,8).map(choice=>{
    const {pen,slot}=choice;let ink=choice.ink;
    if(!ink){ink={id:newInkId('screen'),...outputPen(pen,slot)};inks.push(ink);}
    else Object.assign(ink,outputPen(pen,slot));
    return ink.id;
  });
  dirty();renderRasterPens();
};
function renderRasterPens() {
  renderScreenPens();rasterControls();
}
function fillFields(policies) {
  const p = policies || defaultPolicies;
  $("stroke-mode").value=p.stroke_width_mode||"preserve";
  $('overlap-strokes').checked=p.overlap_strokes===true;
  $("tolerance-label").hidden=$("stroke-mode").value==='pen';
  $("fill").value = p.fill.mode;
  writePaperField($("spacing"),p.fill.spacing_mm ?? 2);
  $("angle").value = p.fill.angle_deg ?? 45;
  writePaperField($("feather"),p.fill.feather_distance_mm ?? 12.7);
  $("tolerance").value = p.stroke_width_tolerance;
  $('thin-detail').value=p.thin_detail_thickening||0;
  for (const key of ["raster", "gradients", "transparency", "blend_modes"])
    $(key).value = p[key];
  $("feather-label").hidden = $("fill").value !== "feathered";
  const r=p.raster_settings||{};
  $('raster-screening').checked=r.screening??true;
  $('raster-palette').value=r.palette||'auto';
  $('raster-fullness').value=(r.fullness??1)*100;
  writePaperField($('raster-falloff'),r.edge_falloff_mm??6.35);
  $('raster-black').value=r.black_treatment||'lines';
  rasterInks=clone(r.inks||{});
  rasterScreenInks=clone(r.screen_inks||[]);
}
function pageSelection(intent = doc.intent) {
  const index = number("page");
  return intent?.pages.find((p) => p.page_index === index);
}
function setPlacement(selection) {
  placementStatus = null;
  const p = selection?.placement || {
    scale: 1,
    rotation_deg: 0,
    offset_mm: [0, 0],
  };
  showScale(p.scale);
  $("rotation").value = p.rotation_deg;
  showOffsets(p.offset_mm);
  setMedia(selection?.target_media);
}
function setMedia(target){
  mediaSnapshot=target?clone(target):null;
  paperLabels('source');
}
function media() {
  if ($("media").value === "source") return clone(sourcePage()?.default_media || null);
  return clone(mediaSnapshot || caps.media_profiles[Number($("media").value)]);
}
// A turned or saved sheet occupies the matching size's row until the user
// chooses another sheet. Keep its exact margins and registration meanwhile.
$('media').oninput=()=>{
  if($('media').value==='intent')return;
  mediaSnapshot=null;
  $('media').querySelector('[value="intent"]')?.remove();
};
$('turn-sheet').onclick=()=>{
  const target=media();
  if(target){setMedia(turnSheet(target));dirty();}
};
$('sheet-loading').onchange=()=>{
  const target=media(),angle=number('sheet-loading');
  if(target&&fitsLoading(...sheetAxes(target,angle))){setMedia(loadSheet(target,angle));dirty();}
};
// Working recipes belong to tabs; conversion results are immutable snapshots.
let workspaceDocs=[],activeEntry=null,libraryItems=[],opening=0,applying=false,lastEdit=null,restoring=true;
const documentName=entry=>entry.saved?.name||entry.source.name+(entry.sourceSnapshot?' · source version':'');
const documentDirty=entry=>recipeKey(entry.recipe)!==recipeKey(entry.saved?.intent||entry.baseline);
const studioNav=studioNavigation({studio:'pdf',notice,open:openNavigation});
const safely=fn=>(...args)=>Promise.resolve().then(()=>fn(...args)).catch(e=>notice(e.message));
function remember(){
  if(restoring)return;
  try{
    const state={version:1,active:activeEntry?.key,documents:workspaceDocs.map(e=>({key:e.key,documentId:e.source.id,saved:e.saved,recipe:e.recipe,baseline:e.baseline,page:e.page,currentId:e.current?.id,updatingPlot:e.updatingPlot,view:e.view,navigation:e.navigation,sourceConversion:e.sourceConversion,sourceSnapshot:e.sourceSnapshot,replacement:e.replacement}))};
    const value=JSON.stringify(state);sessionStorage.setItem('plotline-pdf-workspace',value);localStorage.setItem('plotline-pdf-workspace',value);
  }catch{notice('Browser storage is full or unavailable. Save your recipes before leaving.');}
}
function readRecipe(){
  const selected=readIntent(),pages=clone(activeEntry.recipe.pages||[]),index=pages.findIndex(p=>p.page_index===selected.pages[0].page_index);
  if(index<0)pages.push(selected.pages[0]);else pages[index]=selected.pages[0];
  return {...selected,pages:pages.sort((a,b)=>a.page_index-b.page_index)};
}
function captureRecipe(event){
  if(applying||!activeEntry||doc?.status!=='ready'||!sourcePage())return;
  const next=readRecipe(),key=event?.type==='input'?event.target.id:null,now=performance.now();
  activeEntry.history.record(next,{coalesce:!!key&&lastEdit?.key===key&&lastEdit.entry===activeEntry&&now-lastEdit.time<1000});
  if(stable(next)!==stable(activeEntry.recipe))lastEdit={key,entry:activeEntry,time:now};
  activeEntry.recipe=next;remember();
}
function syncAddress(){
  const page=doc?.inspection?.pages.length>1?'&page='+activeEntry.page:'';
  history.replaceState(null,'',activeEntry?`/pdf?document=${doc.id}${activeEntry.saved?'&recipe='+activeEntry.saved.id:''}${current?'&conversion='+current.id:''}${page}`:'/pdf');
}
function stashEntry(){
  if(!activeEntry)return;
  captureRecipe();Object.assign(activeEntry,{current,updatingPlot,posting,stylePages,page:number('page'),view:$('view').value,navigation:navigation.state,scroll:document.querySelector('.controls').scrollTop});remember();
}
function documentState(){
  const entry=activeEntry,usable=entry?.source.status==='ready';
  renderDocumentTabs($('document-tabs'),{documents:workspaceDocs,active:entry,name:documentName,dirty:documentDirty,select:activateEntry,close:closeDocument,safe:safely});
  $('saved-state').textContent=entry?.saving?'Saving…':entry&&documentDirty(entry)?'Unsaved changes':entry?.saved?'Saved':'Not saved';
  $('save').textContent=entry?.saving?'Saving…':'Save';$('save').disabled=!usable||!!entry?.saving;$('save-copy').disabled=!usable||!!entry?.saving;
  $('revert').disabled=!entry?.saved||!documentDirty(entry)||!!entry.saving;
  $('replace-source').disabled=!usable;
  $('undo').disabled=!entry?.history.canUndo;$('redo').disabled=!entry?.history.canRedo;
  $('edit-inks').disabled=!usable;$('convert').querySelectorAll('fieldset').forEach(e=>e.disabled=!usable);
  studioNav.title(entry?documentName(entry)+(documentDirty(entry)?' *':''):'');
  const links=sourceLinks({authoring:entry?.recipe?.authoring});
  if(entry?.sourceConversion)links.push({studio:'pdf',label:'View source PDF version',url:`/pdf?document=${doc.id}&conversion=${entry.sourceConversion}&snapshot=1&page=${entry.page}`});
  studioNav.setSources(links);
}
function applyRecipe(){
  if(!activeEntry||doc.status!=='ready')return;
  applying=true;
  try{
    activeEntry.recipe=resolveRecipePens(activeEntry.recipe,entrySources(activeEntry),carousel);
    const intent=activeEntry.recipe;
    $('page').value=String(activeEntry.page??intent.pages[0].page_index);
    if(!sourcePage())$('page').selectedIndex=0;
    activeEntry.page=number('page');
    renderPageNavigation();
    inks=clone(intent.palette.inks);initializeMapping(intent);fillFields(intent.policies);setPlacement(pageSelection(intent));renderInks();
  }finally{applying=false;}
  paperSummary();renderPreview();updateGeneration();documentState();
}
function activateEntry(entry){
  if(entry===activeEntry)return;
  if($('page-picker').open)$('page-picker').close();
  if(entry?.source.status!=='ready')closeInks();
  $('page-nav').hidden=$('page-thumbnails').hidden=true;
  placementStatus=null;
  stashEntry();clearTimeout(poll);selectionToken++;lastEdit=null;notice();
  activeEntry=entry;doc=entry?.source||null;current=entry?.current||null;posting=!!entry?.posting;updatingPlot=entry?.updatingPlot||null;
  $('empty').hidden=!!entry;$('review').hidden=!entry;
  if(!entry){syncAddress();preview.show();renderLoss();documentState();updateGeneration();renderProgress();remember();return;}
  stylePages=entry.stylePages||doc.inspection?.pages||[];
  $('page').replaceChildren(...(doc.inspection?.pages||[]).map(p=>new Option(String(p.page_index+1),p.page_index)));
  $('original').href=`/api/v1/documents/${doc.id}/${doc.original_format?'original':'source.pdf'}`;
  $('original').textContent=doc.original_format==='svg'?'Original SVG ↓':`${sourceLabel()} ↓`;
  $('view').querySelector('option[value="source"]').textContent=sourceLabel();
  $('document-detail').textContent=`${doc.name} · ${doc.inspection?.pages.length||'?'} pages · ${(doc.bytes/1024).toFixed(1)} KB`;
  $('view').value=entry.view||'pen';
  applyRecipe();renderProgress();document.querySelector('.controls').scrollTop=entry.scroll||0;
  if(doc.status!=='ready'){renderPreview();updateGeneration();}
  navigation.set(entry.navigation||{scale:1,x:0,y:0});
  syncAddress();
  if(doc.status==='error')notice(doc.error);else if(doc.intent_error)notice(doc.intent_error);
  else if(entry.replacementNote){notice(entry.replacementNote);delete entry.replacementNote;}
  if(['received','inspecting'].includes(doc.status))watchInspection(entry);else watchConversion();
  documentState();remember();
}
async function watchInspection(entry){
  const token=selectionToken;
  poll=setTimeout(async()=>{try{
    const loaded=await api(`/api/v1/documents/${entry.source.id}`);
    if(token!==selectionToken)return;
    if(loaded.status==='ready'){
      const next=await makeEntry(loaded,{key:entry.key,replacement:entry.replacement});Object.assign(entry,next);activeEntry=null;activateEntry(entry);await library();
    }else{entry.source=doc=loaded;renderProgress();if(loaded.status==='error')notice(loaded.error);else watchInspection(entry);}
  }catch(e){if(token===selectionToken){notice(e.message);watchInspection(entry);}}},1200);
}
async function makeEntry(source,snapshot={},conversionId=null,recipeId=null){
  const entry={sourceSnapshot:snapshot.sourceSnapshot,sourceConversion:snapshot.sourceConversion,key:snapshot.key||newInkId('document'),source,saved:snapshot.saved||null,stylePages:source.inspection?.pages||[],page:snapshot.page??0,current:null,posting:false,updatingPlot:snapshot.updatingPlot||null,view:snapshot.view||'pen',navigation:snapshot.navigation,replacement:snapshot.replacement};
  if(source.status!=='ready'){entry.recipe={};entry.baseline={};entry.history=editHistory({});return entry;}
  if(!source.intent?.palette&&entry.stylePages.some(p=>!p.source_styles))entry.stylePages=await api(`/api/v1/documents/${source.id}/source-styles`);
  if(snapshot.replacement){
    const result=replaceSourceRecipe(snapshot.replacement,source);
    entry.recipe=resolveRecipePens(result.intent,entrySources(entry),carousel);
    entry.baseline={};entry.history=editHistory(entry.recipe);entry.replacement=null;
    entry.replacementNote=result.note;
    return entry;
  }
  if(recipeId)entry.saved=await api(`/api/v1/documents/${source.id}/recipes/${recipeId}`);
  const requested=conversionId||snapshot.currentId;
  entry.current=source.conversions.find(c=>c.id===requested)||null;
  let intent=clone(snapshot.recipe||entry.saved?.intent||entry.current?.intent||source.conversions[0]?.intent||source.intent||{});
  let palette=intent.palette?.inks||caps.available_inks.filter(i=>i.width_mm!=null&&i.color_srgb.toLowerCase()!=='#ffffff');if(!palette.length)palette=defaults();
  if(!intent.policies){
    intent.policies=clone(defaultPolicies);
    if(source.original_format&&(source.original_format!=='svg'||source.inspection?.svg_input?.embedded_images))Object.assign(intent.policies,{raster:'dither',raster_settings:{screening:true,palette:'selected',screen_inks:palette.slice(0,8).map(i=>i.id),fullness:1,edge_falloff_mm:6.35,black_treatment:'off',inks:{}}});
  }
  if(intent.policies.stroke_width_mode==='preserve')delete intent.policies.stroke_width_mode;
  if(!intent.policies.overlap_strokes)delete intent.policies.overlap_strokes;
  if(!intent.policies.thin_detail_thickening)delete intent.policies.thin_detail_thickening;
  intent={...intent,schema:'plotline.print-intent/1',source_sha256:source.source_sha256,title:intent.title||source.name,palette:{schema:'plotline.palette/1',id:'document-palette',label:'Document inks',inks:clone(palette)},bindings:intent.bindings||[],pages:entry.stylePages.map(page=>intent.pages?.find(p=>p.page_index===page.page_index)||{page_index:page.page_index,source_size_mm:page.source_size_mm,placement:{scale:1,rotation_deg:0,offset_mm:[0,0]},...(page.default_media?{target_media:page.default_media}:{})})};
  if(!source.intent?.palette){intent.ink_mapping=clone(intent.ink_mapping||{});for(const page of entry.stylePages)for(const ink of page.source_styles||[])if(!intent.ink_mapping[ink.id])intent.ink_mapping[ink.id]=nearest(ink,palette).id;}
  entry.recipe=resolveRecipePens(intent,entrySources(entry),carousel);entry.baseline=clone(snapshot.baseline||intent);entry.history=editHistory(entry.recipe);
  if(requested&&snapshot.page==null&&entry.current)entry.page=entry.current.intent.pages[0].page_index;
  if(!entry.current)entry.current=source.conversions.find(c=>previewKey(c.intent,entry.page)===previewKey(intent,entry.page))||null;
  if(entry.current&&entry.current.id===source.draft?.requested_conversion_id){
    if(['queued','running'].includes(source.draft.status))entry.updatingPlot={page:entry.page,key:previewKey(entry.current.intent,entry.page)};
    if(entry.current.status==='ready'&&source.draft.status==='error')entry.preparationError=source.draft.error;
  }
  return entry;
}
async function openDocument(id,conversionId=null,recipeId=null,exact=false){
  const existing=workspaceDocs.find(e=>e.source.id===id&&(recipeId?e.saved?.id===recipeId:conversionId?e.current?.id===conversionId:true)&&(!exact||!documentDirty(e)&&previewKey(e.recipe,e.page)===previewKey(e.current?.intent,e.page)));
  if(existing){activateEntry(existing);$('library').close();return;}
  const stamp=++opening,loaded=await api(`/api/v1/documents/${id}`);
  if(!conversionId&&!recipeId)recipeId=loaded.recipes?.[0]?.id;
  const entry=await makeEntry(loaded,{sourceSnapshot:exact},conversionId,recipeId);
  const duplicate=workspaceDocs.find(e=>e.source.id===id&&(recipeId?e.saved?.id===recipeId:!e.saved&&e.current?.id===entry.current?.id)&&(!exact||!documentDirty(e)&&previewKey(e.recipe,e.page)===previewKey(e.current?.intent,e.page)));
  if(!duplicate)workspaceDocs.push(entry);
  if(stamp===opening){activateEntry(duplicate||entry);$('library').close();}
  remember();
}
async function openNavigation(url){
  const query=url.searchParams;
  if(query.get('document'))await openDocument(query.get('document'),query.get('conversion'),query.get('recipe'),query.has('snapshot'));
  if(query.get('source_conversion')&&activeEntry){activeEntry.sourceConversion=query.get('source_conversion');notice('Opened the editable PDF recipe. View source PDF version is available under Edit source.');}
  if(query.has('pen_substitutions')&&doc){
    const changes=JSON.parse(query.get('pen_substitutions'));
    for(const ink of inks){const update=changes[ink.id];if(update && /^#[0-9a-f]{6}$/i.test(update.color_srgb)&&typeof update.width_mm==='number'&&update.width_mm>0&&update.width_mm<=5){Object.assign(ink,{color_srgb:update.color_srgb,width_mm:update.width_mm,label:typeof update.label==='string'?update.label:ink.label});delete ink.source;}}
    renderInks();dirty();notice('Pen substitutions applied to conversion settings. Preview pen strokes to rebuild the paths.');
  }
  if(query.has('page'))selectPage(Number(query.get('page')));
  if(query.get('add')==='1'){
    // Reusing this tab must preserve a pending file choice or confirmation.
    if(!document.querySelector('dialog[open]:not(#library)'))showUpload();
    if(new URL(location.href).searchParams.has('add'))syncAddress();
  }
  documentState();remember();
}
async function closeDocument(entry){
  stashEntry();if(entry.saving)return;
  if(documentDirty(entry)){
    const choice=await confirmDocumentClose($('close-document-dialog'),$('close-document-message'),documentName(entry));
    if(choice==='cancel'||!choice)return;
    if(choice==='save'&&(!await saveRecipe(false,entry)||documentDirty(entry)))return;
  }
  const index=workspaceDocs.indexOf(entry);workspaceDocs.splice(index,1);
  if(entry===activeEntry)activateEntry(workspaceDocs[Math.min(index,workspaceDocs.length-1)]||null);
  preview.forget();
  remember();documentState();renderLibrary();
}
function unusedName(name){const names=new Set(libraryItems.map(i=>i.title.toLocaleLowerCase()));let result=name,n=2;while(names.has(result.toLocaleLowerCase()))result=name.slice(0,150)+` (${n++})`;return result;}
async function saveRecipe(copy=false,entry=activeEntry){
  stashEntry();if(!entry||entry.saving||entry.source.status!=='ready')return false;
  entry.saving=true;documentState();
  try{
    let name=entry.saved?.name;
    if(copy||!entry.saved){await library();name=await chooseDocumentName({dialog:$('save-dialog'),form:$('save-form'),input:$('save-name'),heading:$('save-heading'),cancel:$('cancel-save')},unusedName(documentName(entry)),copy);if(name===null)return false;}
    const intent=clone(entry.recipe),signature=stable(intent);
    const saved=await api(`/api/v1/documents/${entry.source.id}/recipes`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,intent,...(!copy&&entry.saved?{id:entry.saved.id,expected_revision:entry.saved.revision}:{})})});
    entry.saved=saved;lastEdit=null;
    if(stable(entry.recipe)===signature){entry.recipe=clone(saved.intent);if(entry===activeEntry)applyRecipe();}
    if(entry===activeEntry)syncAddress();
    remember();documentState();await library();return true;
  }catch(error){notice(error.message);return false;}finally{entry.saving=false;documentState();}
}
function restoreRecipe(value){activeEntry.recipe=clone(value);applyRecipe();remember();lastEdit=null;}
function undoRecipe(redo=false){if(!activeEntry)return;captureRecipe();const value=redo?activeEntry.history.redo():activeEntry.history.undo();if(value)restoreRecipe(value);}
function revertRecipe(){if(!activeEntry?.saved)return;captureRecipe();activeEntry.history.record(activeEntry.saved.intent);restoreRecipe(activeEntry.saved.intent);}
async function library(){
  const response=await api('/api/v1/documents?summary=true');
  libraryItems=response.documents.flatMap(item=>{
    if(item.recipes?.length)return item.recipes.map(recipe=>({
      ...recipe,key:recipe.id,title:recipe.name,detail:item.name,documentId:item.id,recipeId:recipe.id
    }));
    const format=(item.original_format||'pdf').toUpperCase();
    return [{
      key:item.id,title:item.name,documentId:item.id,
      detail:item.status==='ready'?`${format} · recipe not saved`:item.status,
      thumbnail_url:item.status==='ready'?`/api/v1/documents/${item.id}/pages/0`:null
    }];
  });
  renderLibrary();
}
function renderLibrary(){renderDocumentLibrary($('documents'),{items:libraryItems,query:$('document-search').value,isOpen:item=>workspaceDocs.some(e=>e.source.id===item.documentId&&(!item.recipeId||e.saved?.id===item.recipeId)),open:item=>openDocument(item.documentId,null,item.recipeId),empty:'Add a PDF, SVG or image to begin.',safe:safely});}
async function openLibrary(){await library();$('library').showModal();$('document-search').focus();}
$('open-library').onclick=safely(openLibrary);$('empty-open').onclick=safely(openLibrary);$('close-library').onclick=()=>$('library').close();$('document-search').oninput=renderLibrary;
let uploadReplacement=null;
const documentFilter=$('pdf-file').accept;
function uploadError(message=''){
  $('upload-error').textContent=message;
  $('upload-error').hidden=!message;
}
function uploadFileChanged(){
  const file=$('pdf-file').files[0];
  const pdf=!file||file.type==='application/pdf'||/\.pdf$/i.test(file.name);
  $('svg-hint').hidden=!(file && (file.type==='image/svg+xml'||/\.svg$/i.test(file.name)));
  $('intent-upload').hidden=!!uploadReplacement||!pdf;
  if($('intent-upload').hidden){
    $('intent-upload').open=false;
    $('intent-file').value='';
  }
  uploadError();
}
$('pdf-file').onchange=uploadFileChanged;
$('show-all-files').onchange=()=>{
  if($('show-all-files').checked)$('pdf-file').removeAttribute('accept');
  else $('pdf-file').accept=documentFilter;
};
function showUpload(replace=false){
  stashEntry();
  uploadReplacement=replace?{intent:clone(activeEntry.recipe),sources:clone(entrySources(activeEntry))}:null;
  $('upload').reset();$('upload-heading').textContent=replace?'Replace source':'Add document';
  $('pdf-file').accept=documentFilter;
  $('intent-upload').open=false;
  uploadFileChanged();
  $('replacement-hint').hidden=!replace;
  $('replacement-hint').textContent=replace?`Use the current settings from “${documentName(activeEntry)}” in a new tab.`:'';
  $('upload-submit').textContent=replace?'Open with these settings':'Add for review';
  $('library').close();$('upload-dialog').showModal();
}
$('new-document').onclick=$('empty-add').onclick=$('add-pdf').onclick=()=>showUpload();
$('replace-source').onclick=()=>showUpload(true);$('cancel-upload').onclick=()=>$('upload-dialog').close();
// Stage dropped artwork for review just like a file picked from disk. Keep
// the native drop target for an optional JSON sidecar inside the dialog.
function dropDocument(event){
  const transfer=event.dataTransfer;
  if(!transfer?.types.includes('Files')||event.target===$('intent-file'))return;
  event.preventDefault();
  if($('upload-submit').disabled||document.querySelector('dialog[open]:not(#upload-dialog):not(#library)')){
    transfer.dropEffect='none';
    return;
  }
  if(event.type==='dragover'){transfer.dropEffect='copy';return;}
  if(!$('upload-dialog').open)showUpload();
  if(transfer.files.length!==1){
    $('pdf-file').value='';
    uploadFileChanged();
    uploadError('Drop one document at a time.');
    return;
  }
  $('pdf-file').files=transfer.files;
  uploadFileChanged();
  $('upload-submit').focus();
}
document.addEventListener('dragover',dropDocument);
document.addEventListener('drop',dropDocument);
$('save').onclick=safely(()=>saveRecipe());$('save-copy').onclick=safely(()=>saveRecipe(true));$('revert').onclick=revertRecipe;$('undo').onclick=()=>undoRecipe();$('redo').onclick=()=>undoRecipe(true);
setInterval(()=>{if($('library').open)library().catch(()=>{});},3000);
window.addEventListener('beforeunload',event=>{stashEntry();if(workspaceDocs.some(documentDirty)){event.preventDefault();event.returnValue='';}});
window.addEventListener('keydown',event=>{
  if(document.querySelector('dialog[open]'))return;
  const key=event.key.toLowerCase();
  if((event.ctrlKey||event.metaKey)&&key==='s'){event.preventDefault();safely(()=>saveRecipe(event.shiftKey))();}
  if((event.ctrlKey||event.metaKey)&&key==='o'){event.preventDefault();safely(openLibrary)();}
  if((event.ctrlKey||event.metaKey)&&['z','y'].includes(key)&&!event.target.closest('input,select,textarea,[contenteditable]')){event.preventDefault();undoRecipe(key==='y'||event.shiftKey);}
});
wireStudioTrays();
let drawerFocus=null,drawerScroll=0;
function openInks(images,role){
  if($('ink-drawer').hidden){
    drawerFocus=document.activeElement;drawerScroll=window.scrollY;
    $('ink-drawer').hidden=false;document.body.classList.add('ink-drawer-open');
    $('edit-inks').setAttribute('aria-expanded','true');
    if(matchMedia('(max-width:640px)').matches)scrollTo(0,0);
  }
  imageMode=images;
  renderPenDrawer(imageChannels());
  if(imageMode)$('image-pens').scrollIntoView({block:'nearest'});
  document.querySelector('.ink-drawer-body').scrollTop=0;
  if(role)$('inks').querySelector(`.ink-role[data-ink-id="${role}"]`)?.click();
  else ($('map-automatically').disabled?$('close-inks'):$('map-automatically')).focus({preventScroll:true});
}
$('edit-inks').onclick=()=>openInks(!sourceInks().length||!!rasterIssue());
$('choose-image-pens').onclick=$('image-inks').onclick=()=>openInks(true);
$('document-inks').onclick=()=>openInks(false);
$('match-missing').onclick=matchImagePens;
function closeInks(){
  if($('ink-drawer').hidden)return;
  $('inks')._inkTray?.cancel();
  $('ink-drawer').hidden=true;document.body.classList.remove('ink-drawer-open');
  $('edit-inks').setAttribute('aria-expanded','false');
  scrollTo(0,drawerScroll);
  // Assignment buttons are rebuilt after an edit. The shortcut in the
  // progress line may also have disappeared once the issue is resolved.
  let target=drawerFocus?.id?$(drawerFocus.id):drawerFocus;
  if(!target?.getClientRects().length||target.disabled)target=$('convert-button').disabled?$('edit-inks'):$('convert-button');
  target.focus({preventScroll:true});
  drawerFocus=null;
}
$('close-inks').onclick=closeInks;
document.addEventListener('click',event=>{if(event.target.closest('.ink-drawer-heading')&&$('inks').classList.contains('ink-selecting'))$('inks')._inkTray?.cancel();},true);
window.addEventListener('keydown',event=>{if(event.key==='Escape'&&!document.querySelector('dialog[open]'))closeInks();});
new ResizeObserver(()=>{const scroll=$('inks').querySelector('.ink-scroll'),nav=$('inks').querySelector('.ink-scroll-nav');if(scroll&&nav)nav.hidden=scroll.scrollWidth<=scroll.clientWidth+1;}).observe($('inks'));

function metric(label, value) {
  const e = node("div");
  e.append(node("strong", value), node("span", label));
  return e;
}
function mileageTable(title, rows) {
  const wrap = node("div"),
    table = node("table"),
    head = node("tr");
  wrap.append(node("h2", title));
  ["Ink / feature", "Pen down", "Paths"].forEach((s) =>
    head.append(node("th", s)),
  );
  table.append(head);
  for (const [name, row] of rows) {
    const tr = node("tr");
    tr.append(
      node("td", name),
      node("td", `${(row.pen_down_mm / 1000).toFixed(2)} m`),
      node("td", String(row.paths)),
    );
    table.append(tr);
  }
  wrap.append(table);
  return wrap;
}
function renderPreview() {
  if (!doc) return;
  const index = number("page"),
    page = current?.result?.pages?.find((p) => p.page_index === index),
    ready = current?.status === "ready" && page && page.preview_available!==false;
  const mode = $("view").value;
  const url = !doc.inspection ? null : ready
    ? `/api/v1/conversions/${current.id}/pages/${index}/${mode}.svg`
    : `/api/v1/documents/${doc.id}/pages/${index}?v=2`;
  const unavailable = doc.status === 'error';
  const label = !url ? (unavailable ? 'Page preview unavailable.' : 'Reading document…')
    : !ready ? `Loading page ${index + 1}…`
    : {pen:'Loading pen footprints…',logical:'Loading logical paint…',source:'Loading original…'}[mode];
  preview.show({url, label, unavailable, conversion:ready && current.id, aspect:ready && page.preview_aspect,
    raster:ready && page.artifacts?.[mode + '_preview']});
  if(!ready)$("hpgl").removeAttribute('href');
  renderLoss();
  renderProgress();
  $("caption").textContent = !doc.inspection ? '' : !ready
    ? `${sourceLabel()}, before pen conversion.`
    : {
        source:
          `${sourceLabel()} positioned on the selected sheet. Gray is outside the sheet. Blue dashes mark the printable area.`,
        logical:
          `Vector paint reflects your conversion settings. Images show their pen interpretation. Choose ${sourceLabel()} to compare the original colors.`,
        pen: "Decoded HPGL footprints at the selected ink diameters. Hatch gaps and width compromises are visible here.",
      }[mode];
  $("placement-note").textContent = ready
    ? (page.geometry.source_exceeds_sheet
        ? "The source page extends beyond this sheet. It has not been shrunk to fit. "
        : "") +
      "Pen output is clipped to the source page and the blue printable boundary."
    : "";
  $("metrics").replaceChildren();
  $("revision-detail").hidden = !ready;
  if ((current?.status === "error" || current?.status === "unsupported") && pageSelection(current.intent) && !autoChannelFailure() &&
      (!rasterDecisionFailure(current) || $('raster').value==='reject'))
    notice(conversionError(current));
  if (ready) {
    const m = page.metrics,
      stats = node("div", undefined, "metrics");
    stats.append(
      metric("pen down", `${(m.pen_down_mm / 1000).toFixed(2)} m`),
      metric("pen up", `${(m.pen_up_mm / 1000).toFixed(2)} m`),
      metric("paths", m.paths),
    );
    $("metrics").append(stats);
    $("metrics").append(
      mileageTable(
        "Pen mileage",
        Object.entries(page.by_ink).map(([id, row]) => [
          current.intent.palette.inks.find((i) => i.id === id)?.label || id,
          row,
        ]),
      ),
    );
    const features = Object.entries(page.by_feature).sort(
      (a, b) => b[1].pen_down_mm - a[1].pen_down_mm,
    );
    if (features.length > 1)
      $("metrics").append(
        mileageTable("Largest features", features.slice(0, 10)),
      );
    $("metrics").append(
      node(
        "p",
        `${page.visible_paints_without_paths} visible paints have no pen paths. Sparse fills intentionally leave unpainted area.`,
        "small quiet",
      ),
    );
    if(page.raster_images?.length) {
      const palettes=[...new Set(page.raster_images.filter(r=>r.screening!==false).map(r=>r.screen_palette==='selected'?`Selected pens · ${r.screen_inks.map(i=>i.label).join(', ')} (optimized color)`:r.screen_palette==='black'?'K':r.screen_palette.toUpperCase()))];
      $('metrics').append(node('p',`${palettes.length?'Image screening: '+palettes.join(' / '):'Image screening off; recovered black marks only'}. Colors use an illustrative ink-mixing model.`, 'small quiet'));
    }
    if (page.warnings.length)
      $("metrics").append(node("p", page.warnings.join(" · "), "small"));
    $("revision-meta").textContent =
      `Source ${current.source_sha256.slice(0, 16)} · settings ${current.settings_sha256.slice(0, 16)} · converter ${current.converter_sha256.slice(0, 16)}`;
    $("revision-settings").textContent = JSON.stringify(
      current.intent,
      null,
      2,
    );
    $("report").href =
      page.artifacts?.report || page.artifacts?.summary ||
      `/api/v1/conversions/${current.id}/pages/${index}/report.json`;
    $("report").textContent = page.artifacts?.summary && !page.artifacts?.report
      ? "Conversion summary ↗" : "Geometry and mileage report ↗";
    $("hpgl").href =
      `/api/v1/conversions/${current.id}/pages/${index}/plot.hpgl`;
  }
}
function renderLoss(){
  const page=current?.status==='ready'&&current.result?.pages?.find(p=>p.page_index===number('page'));
  const url=page?.preview_available!==false&&page?.detail_loss?.version>=2&&page?.artifacts?.detail_loss,control=$('show-loss'),overlay=$('loss-overlay');
  control.disabled=!url;
  const unavailable=current&&['queued','running'].includes(current.status)?'Available after the pen preview finishes.':page?'Update the pen preview first.':'Generate a pen preview first.';
  control.title=url?'Significant missing strokes and letter parts. Minor trimming and short texture fragments are ignored. Never plotted.':unavailable;
  control.closest('label').title=control.title;
  $('loss-count').textContent=url?(page.detail_loss?.affected_paints?`${page.detail_loss.affected_paints.toLocaleString()} affected marks`:'None detected'):unavailable;
  if(!url||!control.checked){overlay.hidden=true;delete overlay.dataset.url;return;}
  if(overlay.dataset.url!==url){
    overlay.hidden=true;overlay.dataset.url=url;delete overlay.dataset.loaded;
    const image=new Image();
    image.onload=()=>{if(overlay.dataset.url===url&&control.checked){overlay.style.maskImage=`url("${url}")`;overlay.dataset.loaded=url;overlay.hidden=false;}};
    image.onerror=()=>{if(overlay.dataset.url===url){overlay.hidden=true;$('loss-count').textContent='Overlay unavailable';}};
    image.src=url;
  }else overlay.hidden=overlay.dataset.loaded!==url;
}
function preparedPage(){
  if(!activeEntry||penIssues().length||!current||current.status!=='ready'||doc.draft?.status!=='ready')return null;
  if(doc.draft.requested_conversion_id!==current.id&&doc.draft.current_conversion_id!==current.id)return null;
  if(previewKey(readIntent(),number('page'))!==previewKey(current.intent,number('page')))return null;
  return doc.draft.jobs?.find(job=>job.page_index===number('page'))||null;
}
function preparedJob(){const page=preparedPage();return page?.job_id?page:null;}
let progressView=null,progressId=null,progressPercent=0;
function renderProgress(problem=previewProblem()){
  const running=current&&['queued','running'].includes(current.status),p=current?.progress;
  const blocked=!posting&&!running&&!updatingPlot&&!placementStatus?.pending&&problem;
  const blockedPaper=blocked?.target==='paper';
  const selected=!!current&&!!pageSelection(current.intent);
  const decision=$('raster').value==='reject'&&(sourcePage()?.image_paints>0||selected&&rasterDecisionFailure(current));
  let text='Open a document to begin',percent=0,elapsed=null;
  if(doc){
    if(['received','inspecting'].includes(doc.status)){text=doc.original_format==='svg'?'Importing SVG…':'Reading document…';percent=null;}
    else if(doc.status==='error'){text='Unable to read document';}
    else if(placementStatus?.pending){text='Measuring the loaded drawing area…';percent=null;}
    else if(posting){text='Submitting preview choices…';percent=null;}
    else if(running){
      const phases=['extracting','preparing','reading','clips','coverage','indexing','visibility','planning','routing','verification','artifacts','previews','complete'];
      if(current.intent?.policies?.raster==='dither')phases.splice(2,0,'raster');
      const at=Math.max(0,phases.indexOf(p?.phase)),fraction=p?.total>0?Math.min(1,p.completed/p.total):0;
      if(progressId!==current.id){progressId=current.id;progressPercent=0;}
      progressPercent=Math.max(progressPercent,Math.min(97,100*(at+fraction)/phases.length));percent=progressPercent;
      text='Drawing preview: '+(p?.label||(current.status==='queued'?'waiting for converter':'starting'));
      elapsed=current.elapsed_seconds||0;
    }else if(updatingPlot){text='Finishing preview: registering plot';percent=98;elapsed=current?.elapsed_seconds||0;}
    else if(blocked){text=problem.text;percent=0;}
    else if(decision){text='Choose how to handle raster images';}
    else if(selected&&(current.status==='error'||current.status==='unsupported')){
      text=rasterDecisionFailure(current)||autoChannelFailure()?'Image choice updated. Preview again.':'Conversion needs attention';
    }
    else if(activeEntry?.preparationError&&(!current||selected)){text='Plot preparation needs attention';percent=98;elapsed=current?.elapsed_seconds;}
    else if(preparedPage()){text=preparedJob()?'Plot ready':'No drawable pen paths';percent=100;elapsed=current.elapsed_seconds;}
    else if(selected&&current.status==='ready'){
      const matching=previewKey(readIntent(),number('page'))===previewKey(current.intent,number('page'));
      text=matching?'Preview complete':'Preview uses earlier choices';percent=100;elapsed=current.elapsed_seconds;
    }else{text=sourceLabel();percent=100;}
  }
  progressView={text,percent,elapsed,running:!!running||!!updatingPlot,received:performance.now()};
  $('work-status').dataset.conversion=current?.id||'';
  $('work-status').dataset.phase=updatingPlot?'preparing':activeEntry?.preparationError?'error':current?.status||doc?.status||'empty';
  $('review-paper').hidden=!blockedPaper;
  const action=blocked?.target||(!running&&!updatingPlot&&!posting&&!placementStatus?.pending&&decision?'raster':null);
  $('review-pens').hidden=!action||blockedPaper;
  $('review-pens').textContent=action==='images'?'Image pens…':action==='document'?'Edit pens…':action==='raster-loaded-pens'?'Screening pens…':'Review images…';
  $('work-detail').classList.toggle('paper-issue',blockedPaper);
  $('work-detail').classList.toggle('pen-issue',!$('review-pens').hidden);
  renderStudioProgress({bar:$('work-progress'),detail:$('work-detail'),time:$('progress-time')},progressView);
}
$('review-pens').onclick=()=>{
  const target=previewProblem()?.target||'raster';
  if(target==='images'||target==='document')return openInks(target==='images');
  closeInks();
  const field=$(target).disabled?$('raster-palette'):$(target);
  if(target==='raster')$('image-effects').scrollIntoView({block:'start'});
  else field.scrollIntoView({block:'center'});
  field.focus({preventScroll:true});
};
$('review-paper').onclick=()=>{
  closeInks();
  const field=[...$('sheet-loading').options].some(o=>!o.disabled)?$('sheet-loading'):$('media');
  field.scrollIntoView({block:'center'});field.focus({preventScroll:true});
};
setInterval(()=>{if(progressView)renderStudioProgress({bar:$('work-progress'),detail:$('work-detail'),time:$('progress-time')},progressView);},500);
function watchConversion(recovering=false){
  clearTimeout(poll);
  if(!current||(!['queued','running'].includes(current.status)&&!updatingPlot))return;
  const id=current.id,entry=activeEntry,token=selectionToken;
  poll=setTimeout(async()=>{try{
    const next=await api(`/api/v1/conversions/${id}`);
    if(token!==selectionToken||activeEntry!==entry||current?.id!==id)return;
    if(recovering)notice();current=entry.current=next;
    const i=doc.conversions.findIndex(c=>c.id===id);if(i>=0)doc.conversions[i]=next;else doc.conversions.unshift(next);
    if(updatingPlot&&!['queued','running'].includes(next.status)){
      const loaded=await api(`/api/v1/documents/${doc.id}`);if(token!==selectionToken)return;doc.draft=loaded.draft;
      if(next.status!=='ready'){
        if(autoChannelFailure())renderRasterPens();
        else if(pageSelection(next.intent)&&!rasterDecisionFailure(next))notice(next.error||'Could not create the pen preview');
        updatingPlot=null;
      }
      else if(loaded.draft.requested_conversion_id!==id){entry.preparationError='Another preparation superseded this one. Preview again to use these settings.';notice(entry.preparationError);updatingPlot=null;}
      else if(loaded.draft.status==='error'){entry.preparationError=loaded.draft.error||'Could not register the plot';notice(entry.preparationError);updatingPlot=null;}
      else if(loaded.draft.status==='ready'){
        const job=loaded.draft.jobs.find(p=>p.page_index===updatingPlot.page);
        if(job?.status==='empty')notice('This page has no drawable pen paths with these settings.');updatingPlot=null;
      }
      entry.updatingPlot=updatingPlot;
    }
    renderPreview();updateGeneration();remember();watchConversion();
  }catch(e){if(token===selectionToken&&current?.id===id){notice(e.message);watchConversion(true);}}},1200);
}
async function convertRecipe(){
  if(!$('convert').reportValidity()||!activeEntry||activeEntry.posting||doc.status!=='ready')return;
  captureRecipe();const entry=activeEntry,index=number('page'),snapshot=readIntent(),sources=sourceInks(),previous=carousel;
  entry.posting=posting=true;notice();
  entry.preparationError=null;entry.updatingPlot=updatingPlot={page:index,key:previewKey(snapshot,index)};
  updateGeneration();
  try{
    // Freeze recipe edits at the click, then resolve its slot dependencies.
    // Changes made while the inventory request is in flight stay in the editor.
    await refreshCarousel();
    const intent=resolveRecipePens(snapshot,sources,carousel,previous);
    if(unavailableSlots(intent,sources,carousel).length)throw Error('Load the assigned pens with known diameters, or change their mapping before converting.');
    const raster=intent.policies?.raster_settings;
    if(intent.policies?.raster==='dither'){const issue=rasterAssignmentIssue(raster,intent.palette.inks);if(issue)throw Error(issue);}
    if(intent.policies?.raster==='dither'&&raster?.screening&&raster.palette==='selected'&&screenPenChoices(intent.palette.inks,raster.screen_inks,carousel).missing.length)throw Error('Remove unavailable screening inks or choose Use loaded pens before converting.');
    entry.updatingPlot.key=previewKey(intent,index);
    if(!intent.palette.inks.length)throw Error('Choose at least one output pen.');
    const page=entry.current?.result?.pages?.find(p=>p.page_index===index);
    // Retained previews and failed registration retries reuse their exact HPGL.
    // Rebuild requests must still regenerate expired/outdated diagnostic views.
    if(entry.current?.status==='ready'&&page?.preview_available!==false&&page?.artifacts?.detail_loss&&page.detail_loss?.version>=2&&previewKey(intent,index)===previewKey(entry.current.intent,index)){
      entry.source.draft=await api(`/api/v1/conversions/${entry.current.id}/publish`,{method:'POST'});entry.updatingPlot=null;
    }else{
      const revision=await api(`/api/v1/documents/${entry.source.id}/draft`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(intent)});
      entry.current=revision;entry.source.conversions.unshift(revision);entry.view='pen';
    }
    if(activeEntry===entry){current=entry.current;updatingPlot=entry.updatingPlot;$('view').value='pen';syncAddress();renderPreview();watchConversion();}
  }catch(e){entry.updatingPlot=null;entry.preparationError=e.message;if(activeEntry===entry)notice(e.message);}
  finally{entry.posting=false;if(activeEntry===entry){posting=false;updatingPlot=entry.updatingPlot;updateGeneration();}remember();}
}
$('update-plot').onclick=safely(()=>{const job=preparedJob();if(job&&!$('update-plot').disabled)openStudio('hpgl',job.url);});
$('convert').onsubmit=event=>{event.preventDefault();if(!$('convert-button').disabled)safely(()=>convertRecipe())();};
$('upload').onsubmit=async event=>{
  event.preventDefault();const button=$('upload-submit'),replacement=uploadReplacement;button.disabled=true;uploadError();notice('Saving original document…');
  try{
    const form=new FormData();form.append('document',$('pdf-file').files[0]);if(!replacement&&$('intent-file').files[0])form.append('intent',$('intent-file').files[0]);
    const result=await api('/api/v1/documents',{method:'POST',body:form});$('upload-dialog').close();
    if(replacement){
      const loaded=await api(`/api/v1/documents/${result.id}`),entry=await makeEntry(loaded,{replacement});
      workspaceDocs.push(entry);activateEntry(entry);remember();
    }else await openDocument(result.id);
    await library();
  }catch(e){if($('upload-dialog').open){notice();uploadError(e.message);}else notice(e.message);}finally{button.disabled=false;}
};

function renderPageNavigation(){
  const count=$('page').options.length,index=$('page').selectedIndex;
  $('page-nav').hidden=$('page-thumbnails').hidden=count<2;
  $('page-position').textContent=`Page ${index+1} of ${count}`;
  $('browse-pages').dataset.compact=`${index+1}/${count}`;
  $('browse-pages').setAttribute('aria-label',`Browse pages, page ${index+1} of ${count}`);
  $('previous-page').disabled=index<=0;
  $('next-page').disabled=index>=count-1;
}
function selectPage(index){
  if(doc?.status!=='ready'||!doc.inspection.pages.some(p=>p.page_index===index)||index===activeEntry.page)return;
  // Capture the outgoing page before reading any fields against the new one.
  $('page').value=String(activeEntry.page);
  captureRecipe();lastEdit=null;notice();
  activeEntry.page=index;
  navigation.reset();applyRecipe();syncAddress();remember();
}
// The native select fires input before change. Page navigation is not a recipe edit.
$('page').oninput=event=>event.stopPropagation();
$('page').onchange=event=>{event.stopPropagation();selectPage(number('page'));};
$('previous-page').onclick=()=>selectPage(number('page')-1);
$('next-page').onclick=()=>selectPage(number('page')+1);
$('page-thumbnails').onclick=$('browse-pages').onclick=()=>{
  const picker=$('page-picker'),grid=$('page-grid'),entry=activeEntry;
  $('page-document').textContent=`${documentName(entry)} · ${doc.inspection.pages.length} pages`;
  // A document can have 200 pages. Fetch only visible rows and their neighbors.
  const observer=new IntersectionObserver(rows=>{
    for(const row of rows)if(row.isIntersecting&&row.target.isConnected){
      const image=row.target;
      observer.unobserve(image);
      image.src=image.dataset.src;
    }
  },{root:grid,rootMargin:'180px 0px'});
  const cards=doc.inspection.pages.map(({page_index:index,source_size_mm:size})=>{
    const card=node('button',null,'document-card'),thumb=node('span',null,'thumbnail'),image=node('img');
    card.type='button';card.dataset.page=index;
    if(index===entry.page)card.setAttribute('aria-current','page');
    image.alt='';image.decoding='async';
    image.dataset.src=`/api/v1/documents/${doc.id}/pages/${index}?thumbnail=true`;
    image.onerror=()=>{thumb.textContent='Preview unavailable';};
    thumb.append(image);
    const info=node('span',null,'card-info');
    info.append(node('strong',`Page ${index+1}`),node('small',sizeText(size)));
    card.append(thumb,info);
    card.onclick=()=>{picker.close();if(entry===activeEntry)selectPage(index);};
    return card;
  });
  grid.replaceChildren(...cards);
  grid.onkeydown=event=>{
    const columns=getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    const index=cards.indexOf(event.target);
    const next={ArrowLeft:index-1,ArrowRight:index+1,ArrowUp:index-columns,ArrowDown:index+columns,Home:0,End:cards.length-1}[event.key];
    if(next!==undefined){event.preventDefault();cards[next]?.focus();}
  };
  picker.onclose=()=>{observer.disconnect();grid.onkeydown=null;grid.replaceChildren();};
  picker.showModal();
  const selected=grid.querySelector('[aria-current]');
  selected.focus({preventScroll:true});selected.scrollIntoView({block:'center'});
  for(const image of grid.querySelectorAll('img'))observer.observe(image);
};
$('close-pages').onclick=()=>$('page-picker').close();
$('view').onchange=()=>{if(activeEntry)activeEntry.view=$('view').value;renderPreview();remember();};
// A sweep may expire previews after this tab loaded its revision metadata.
const preview = pdfPreview(async (id, stillCurrent) => {
  try {
    const row = await api(`/api/v1/conversions/${id}`);
    if (!stillCurrent() || current?.id !== id) return;
    if (row.result?.pages?.find(p => p.page_index === number('page'))?.preview_available === false) {
      current = activeEntry.current = row;
      renderPreview();
      updateGeneration();
    }
  } catch { /* Keep the retry control if the service is offline. */ }
});
const navigation=previewNavigation($('review'),{
  enabled:()=>Boolean(doc?.inspection),
  onChange:({scale,x,y})=>{
    $("preview-link").style.transform=`translate(-50%,-50%) translate(${x}px,${y}px) scale(${scale})`;
    $("preview-zoom").textContent=`${Math.round(scale*100)}%`;
    preview.moved(scale);
    if(activeEntry)activeEntry.navigation={scale,x,y};
  }
});
$('show-loss').onchange=renderLoss;
$("convert").oninput = event => {if(event.target.id==='sheet-loading')return;if(event.target.id==='raster-fullness'){$('raster-fullness-value').textContent=$('raster-fullness').value+'%';$('raster-falloff').disabled=number('raster-fullness')===100;}dirty(event);};
$("convert").onchange = event => {if(['raster','raster-palette','raster-screening','raster-black'].includes(event.target.id))rasterControls();dirty(event);};
["x", "y"].forEach((axis, i) => {
  $(`offset-${axis}`).oninput = () => {
    paperOffsetsMm[i] = number(`offset-${axis}`);
  };
});
onPaperUnitChange(() => {
  paperLabels();
  updateGeneration();
});
$("fill").onchange = () => {
  $("feather-label").hidden = $("fill").value !== "feathered";
  dirty();
};
$('map-automatically').onclick=mapAutomatically;
$('stroke-mode').onchange=()=>{$('tolerance-label').hidden=$('stroke-mode').value==='pen';renderInks();dirty();};
async function positionPage(action,center) {
  const fit = action === 'fit';
  if (!fit && !$('scale').reportValidity()) return;
  const page = sourcePage(), target = media();
  const measure = hardwareEnabled && !!target && $('use-loaded-paper').checked;
  const status = {key:placementKey(target), pending:measure, onPaper:center === 'paper'};
  placementStatus = status;
  let placement;
  try {
    if (measure) {
      paperSummary();
      updateGeneration();
      const result = await api('/api/plotter/check-paper', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({target_media:target}),
      });
      // A page switch, undo or placement edit supersedes the in-flight check.
      if (placementStatus !== status) return;
      status.rect = result.printable_rect_mm;
      status.observation = result.observation;
    } else {
      status.rect = target?.printable_rect_mm || [0,0,...page.source_size_mm];
    }
    placement = placePage(page.source_size_mm,number('rotation'),status.rect,
      target?.content_inset_mm || 0,fit ? undefined : pageScale,
      status.onPaper ? target?.sheet_size_mm : undefined);
  } catch (error) {
    if (placementStatus !== status) return;
    status.pending = false;
    status.error = `Placement unchanged. ${error.message}` +
      (measure && !status.observation ? ' Uncheck “Measure loaded paper first” to use the selected sheet alone.' : '');
    paperSummary();
    updateGeneration();
    return;
  }
  if (fit) showScale(placement.scale);
  showOffsets(placement.offset_mm);
  status.pending = false;
  status.key = placementKey(target);
  dirty();
}
$('fit').onclick = () => positionPage('fit','paper');
$('fit-printable').onclick = () => positionPage('fit','printable');
$('center-paper').onclick = () => positionPage('center','paper');
$('center').onclick = () => positionPage('center','printable');
$('use-loaded-paper').oninput = event => event.stopPropagation();
$('use-loaded-paper').onchange = event => {
  event.stopPropagation();
  paperSummary();
  updateGeneration();
};
try {
  let service;
  [caps,carousel,service]=await Promise.all([api("/api/v1/capabilities"),api("/api/carousel"),api("/api/status")]);
  hardwareEnabled = service.hardware_enabled;
  await library();
  const requestedURL=new URL(location.href);
  const stored=JSON.parse(sessionStorage.getItem('plotline-pdf-workspace')||localStorage.getItem('plotline-pdf-workspace')||'null');
  const restored=[];
  if(stored?.version===1)for(const snapshot of stored.documents||[]){
    try{const loaded=await api(`/api/v1/documents/${snapshot.documentId}`);restored.push(await makeEntry(loaded,snapshot));}
    catch(error){notice('Could not restore an open PDF: '+error.message);throw error;}
  }
  workspaceDocs=restored;restoring=false;
  const selected=workspaceDocs.find(e=>e.key===stored?.active)||workspaceDocs[0];if(selected)activateEntry(selected);
  await openNavigation(requestedURL);studioNav.ready();
} catch (error) {
  notice(error.message);
}
