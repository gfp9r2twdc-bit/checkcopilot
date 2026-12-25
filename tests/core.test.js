'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const c=require('../backend/core');
const bank=Array.from({length:794},(_,i)=>({qid:'q_'+i,word:'w'+Math.floor(i/5),sentence:'s',source:'src',modern:'m',options:['a','b','c','d'],answer:'a'}));
test('bank and selection',()=>{assert.equal(c.validateBank(bank),true);const p=c.DEFAULT();p.last=bank.slice(0,20).map(q=>q.qid);const picked=c.pick(bank,p,()=>0.25);assert.equal(picked.length,20);assert.equal(new Set(picked.map(q=>q.qid)).size,20);assert.ok(picked.every(q=>!p.last.includes(q.qid)));});
test('grade and merge',()=>{const ids=bank.slice(0,20).map(q=>q.qid);const answers=ids.map(qid=>({qid,selected:'a'}));const graded=c.grade(new Map(bank.map(q=>[q.qid,q])),ids,answers);const out=c.merge(c.DEFAULT(),graded,0);assert.equal(out.progress.correct,20);assert.equal(out.progress.rev,1);assert.equal(out.summary.percent,100);});
test('reject malformed',()=>{assert.throws(()=>c.keyFor('x'));assert.throws(()=>c.grade(new Map(),[],[]));});
