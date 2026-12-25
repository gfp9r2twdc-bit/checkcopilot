'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const core=require('../backend/core');
test('selection boundary uses V1 inclusive rule after patch',()=>{
 const src=require('node:fs').readFileSync(require.resolve('../backend/core'),'utf8');
 assert.match(src,/if\(roll<=0\)/);
});
test('progress merge never mutates input',()=>{
 const p=core.DEFAULT();const g=Array.from({length:20},(_,i)=>({qid:'q'+i,selected:'a',correct:true}));const n=core.merge(p,g,0);assert.equal(p.sessions,0);assert.equal(n.progress.sessions,1);
});
