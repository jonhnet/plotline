// Pattern and Maze share these controls. Recipe orientation starts at
// landscape, independently of the edge loaded across the platen.
import {profileOptions,sameSheet} from './paper-catalog.js';
import {paperSize,readPaperField,writePaperField} from './paper-units.js';
import {turnSheet} from './pdf-paper.js';

const $=id=>document.getElementById(id);

export function landscapeSheet(profile){
  const [w,h]=profile.sheet_size_mm;
  return w<h?turnSheet(profile):structuredClone(profile);
}

export function renderRecipePaper(recipe,profiles){
  const size=recipe.media.sheet_size_mm;
  const profile=profiles.find(p=>sameSheet(p.sheet_size_mm,size));
  const select=$('paper');
  select.replaceChildren(...profileOptions(profiles,p=>p.id));
  if(!profile)select.prepend(new Option(`Saved sheet · ${paperSize(size)}`,'saved'));
  select.value=profile?.id??'saved';
  $('orientation').value=recipe.orientation;
  $('margins').value=recipe.margin_mode;
  // A custom rectangle on a retired size has no plotter profile to restore.
  $('margins').querySelector('[value="plotter"]').disabled=!profile && recipe.margin_mode==='custom';
  $('custom-margins').hidden=recipe.margin_mode!=='custom';
  writePaperField($('margin'),recipe.custom_margin_mm);
}

export function readRecipePaper(recipe,profiles,studio){
  const profile=profiles.find(p=>p.id===$('paper').value);
  const orientation=Number($('orientation').value);
  // A retired size can still be turned relative to its saved orientation.
  let media=profile?landscapeSheet(profile):recipe.media;
  const start=profile?0:recipe.orientation;
  const turns=(orientation-start+360)%360/90;
  for(let i=0;i<turns;i++)media=turnSheet(media);
  const mode=$('margins').value,m=readPaperField($('margin'));
  if(mode==='custom'){
    const [w,h]=media.sheet_size_mm;
    if(!Number.isFinite(m)||m<0||2*m+4>=Math.min(w,h))throw Error('Margins leave no drawable area.');
    media={...media,id:studio+'-custom-margins',label:'Custom margins',printable_rect_mm:[m,m,w-2*m,h-2*m]};
  }
  return {...structuredClone(recipe),paper_id:profile?.id??recipe.paper_id,
    orientation,margin_mode:mode,custom_margin_mm:m,media};
}
