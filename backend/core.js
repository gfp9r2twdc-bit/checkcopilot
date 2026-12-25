'use strict';
const crypto = require('node:crypto');
const DEFAULT = () => ({v:1,rev:0,sessions:0,total:0,correct:0,last:[],q:{}});
const keyFor = token => {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(token)) throw new Error('invalid_token');
  return 'quiz:progress:' + crypto.createHash('sha256').update(token).digest('hex');
};
function validateBank(bank) {
  if (!Array.isArray(bank) || bank.length !== 794) throw new Error('bank_count');
  const ids = new Set();
  for (const q of bank) {
    if (!q || !/^[A-Za-z0-9_-]{1,64}$/.test(q.qid) || ids.has(q.qid) ||
        typeof q.word !== 'string' || typeof q.sentence !== 'string' ||
        typeof q.source !== 'string' || typeof q.modern !== 'string' ||
        !Array.isArray(q.options) || q.options.length !== 4 ||
        new Set(q.options).size !== 4 || !q.options.every(x => typeof x === 'string') ||
        !q.options.includes(q.answer)) throw new Error('invalid_bank_entry');
    ids.add(q.qid);
  }
  return true;
}
function canonical(x) {
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
  if (x && typeof x === 'object') return '{' + Object.keys(x).sort().map(k => JSON.stringify(k)+':'+canonical(x[k])).join(',') + '}';
  return JSON.stringify(x);
}
const bankDigest = bank => crypto.createHash('sha256').update(canonical(bank)).digest('hex');
function weight(q, progress) {
  const st = progress?.q?.[q.qid] || [0,0,0];
  const wrong = Math.max(0, Number(st[1]) || 0), streak = Math.max(0, Number(st[2]) || 0);
  return Math.min(6, Math.max(0.5, Math.min(6, 2 ** wrong) * (0.75 ** streak)));
}
function pick(bank, progress=DEFAULT(), rng=Math.random) {
  if (!Array.isArray(bank) || bank.length < 20) throw Error('bank_pool_too_small');
  const last = Array.isArray(progress?.last) ? progress.last : [];
  let pool = bank.filter(q => !last.includes(q.qid));
  if (pool.length < 20) pool = [...bank];
  const out=[], counts=new Map();
  while (out.length < 20) {
    if (!pool.length) throw Error('bank_pool_too_small');
    let eligible=pool.filter(q => (counts.get(q.word)||0)<2);
    if (!eligible.length) eligible=pool;
    const weights=eligible.map(q => weight(q,progress));
    const total=weights.reduce((a,b)=>a+b,0);
    let roll=Math.min(0.9999999999999999,Math.max(0,Number(rng()))) * total;
    let chosen=eligible[eligible.length-1];
    for(let i=0;i<eligible.length;i++){roll-=weights[i];if(roll<=0){chosen=eligible[i];break;}}
    out.push(chosen); counts.set(chosen.word,(counts.get(chosen.word)||0)+1);
    pool=pool.filter(q=>q.qid!==chosen.qid);
  }
  return out;
}
function grade(bankById, issuedIds, answers) {
  if (!Array.isArray(answers) || answers.length !== 20 || issuedIds.length !== 20) throw new Error('invalid_answers');
  return answers.map((a,i)=>{
    if (!a || Object.keys(a).sort().join(',')!=='qid,selected' || a.qid!==issuedIds[i]) throw new Error('invalid_answers');
    const q=bankById.get(a.qid);
    if (!q || typeof a.selected!=='string' || !q.options.includes(a.selected)) throw new Error('invalid_answer_option');
    return {qid:a.qid,selected:a.selected,correct:a.selected===q.answer};
  });
}
function merge(progress, graded, revision) {
  const p=structuredClone(progress), q=p.q || (p.q={});
  let n=0;
  for(const a of graded){const s=[...(q[a.qid]||[0,0,0])];if(a.correct){s[0]++;s[2]++;n++;}else{s[1]++;s[2]=0;}q[a.qid]=s;}
  p.sessions=(p.sessions||0)+1;p.total=(p.total||0)+20;p.correct=(p.correct||0)+n;
  p.last=graded.map(a=>a.qid);p.rev=revision+1;p.v=1;
  return {progress:p,summary:{total:20,correct:n,percent:n*5}};
}
module.exports={DEFAULT,keyFor,validateBank,canonical,bankDigest,weight,pick,grade,merge};
