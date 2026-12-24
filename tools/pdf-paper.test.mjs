import assert from 'node:assert/strict';
import {test} from 'node:test';
import {placePage} from '../controller/web/pdf-paper.js';

function checkPlacement({scale,offset_mm},[expected,x,y]){
  assert.equal(scale,expected);
  assert(Math.abs(offset_mm[0]-x)<1e-9 && Math.abs(offset_mm[1]-y)<1e-9,
    `Expected [${x},${y}] mm, got [${offset_mm}] mm`);
}

test('paper fit uses both pairs of margins and the content inset after rotation', () => {
  const sheet=[300,200], source=[100,40];
  // Swap the wide margin on each axis. All four windows leave the same
  // centered 205 × 135 mm rectangle after 2.5 mm of clearance on each side.
  for(const left of [15,45])for(const top of [10,30]){
    const window=[left,top,240,160];
    for(const angle of [0,90,180,270]){
      const fit=placePage(source,angle,window,2.5,undefined,sheet);
      checkPlacement(fit,angle%180 ? [1.35,123,32.5] : [2.05,47.5,59]);
      assert.deepEqual(placePage(source,angle,window,2.5,fit.scale,sheet),fit);
      const printable=placePage(source,angle,window,2.5);
      checkPlacement(printable,angle%180 ? [1.55,left+89,top+2.5] : [2.35,left+2.5,top+33]);
    }
  }
});

test('a symmetric window gives the same fit at either center, even with zero inset', () => {
  for(const inset of [0,1]){
    const args=[[250,180],0,[25,20,250,160],inset];
    assert.deepEqual(placePage(...args,undefined,[300,200]),placePage(...args));
  }
});

test('the inset can rule out a paper fit without changing the meaning of fixed scale', () => {
  const args=[[100,40],0,[149,15,130,170],1],sheet=[300,200];
  assert.throws(()=>placePage(...args,undefined,sheet),/paper center/);
  assert.equal(placePage(...args).scale,1.28);
  assert.deepEqual(placePage(...args,1,sheet),{scale:1,offset_mm:[100,80]});
});
