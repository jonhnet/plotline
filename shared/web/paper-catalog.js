import catalog from './hp7585b-sheets.json' with {type:'json'};
import {paperLength,paperSize} from './paper-units.js';

// HP 5953-9724, p. 11. The feed axis and the movable roller have different
// limits. Neither axis is tied to the orientation of the artwork.
const within = (mm,[low,high]) => mm>=low-1e-6 && mm<=high+1e-6;
const fitsPlaten = width => catalog.platen_ranges_mm.some(range=>within(width,range));
export const fitsLoading = (feed,across) => fitsPlaten(across) && within(feed,catalog.feed_range_mm);
export function loadingIssue(feed,across){
  const range = pair => pair.map(v=>paperLength(v)).join('–');
  if(!fitsPlaten(across))return `The HP 7585B rollers cannot grip ${paperLength(across)} across the platen. Use ${catalog.platen_ranges_mm.map(range).join(' or ')}.`;
  if(!within(feed,catalog.feed_range_mm))return `The HP 7585B needs ${range(catalog.feed_range_mm)} along the feed.`;
  return '';
}

// Prefer the short edge across the platen when both edges are usable.
export function feedAndPlaten([w,h]){
  const short=Math.min(w,h),long=Math.max(w,h);
  return fitsLoading(long,short) ? [long,short] : [short,long];
}

export function sameSheet([w,h],[a,b]){
  return Math.abs(Math.min(w,h)-Math.min(a,b))<.001 && Math.abs(Math.max(w,h)-Math.max(a,b))<.001;
}

// Keep the familiar size and its short-edge-first dimensions stable as
// the sheet turns. Each Studio owns the option values and saved snapshots.
export function sheetOptions(valueFor){
  const groups=new Map();
  for(const sheet of catalog.sheets){
    const value=valueFor(sheet);
    if(value==null)continue;
    if(!groups.has(sheet.group)){
      const group=document.createElement('optgroup');
      group.label=sheet.group;
      groups.set(sheet.group,group);
    }
    groups.get(sheet.group).append(new Option(`${sheet.label} · ${paperSize(sheet.size_mm)}`,String(value)));
  }
  return [...groups.values()];
}

export function profileOptions(profiles,valueFor){
  return sheetOptions(sheet=>{
    const index=profiles.findIndex(p=>sameSheet(p.sheet_size_mm,sheet.size_mm));
    return index<0 ? null : valueFor(profiles[index],index);
  });
}
