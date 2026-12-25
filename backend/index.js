'use strict';
// Gate 2B local-only reference implementation. DO NOT deploy without integration tests.
const http=require('node:http');
const crypto=require('node:crypto');
const {Pool}=require('pg');
const core=require('./core');
const bank=require('./questions.json');
core.validateBank(bank);
const digest=core.bankDigest(bank);
if(digest!=='7ac8ab3e742fea73c8c50023ff5101c48d35baab0fa1700dd303671487cb4389') throw Error('bank_digest_mismatch');
const BANK_VERSION='bank-'+digest.slice(0,16);
const byId=new Map(bank.map(q=>[q.qid,q]));
const pool=new Pool({connectionString:process.env.V2_DATABASE_URL,ssl:process.env.V2_PG_SSL==='true'?{rejectUnauthorized:true}:undefined,max:3});
pool.on('error',e=>console.error('V2 idle client error',e.name));
const errors={invalid_token:400,invalid_json:400,invalid_request:400,invalid_session_id:400,invalid_answers:400,invalid_answer_option:400,not_found:404,session_not_found:404,method_not_allowed:405,session_expired:409,session_bank_outdated:409,session_already_completed:409,revision_conflict:409,internal_error:500,unsupported_media_type:415,payload_too_large:413};
const fail=(code,extra={})=>Object.assign(new Error(code),{code,...extra});
function send(res,status,obj,extraHeaders={}){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store, no-cache, must-revalidate','Pragma':'no-cache','X-Content-Type-Options':'nosniff',...extraHeaders});res.end(JSON.stringify(obj));}
function parseToken(token){try{return core.keyFor(token);}catch{throw fail('invalid_token');}}
function idCheck(id){if(typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))throw fail('invalid_session_id');}
async function body(req){
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw fail('unsupported_media_type');
 const declared=Number(req.headers['content-length']);
 if(Number.isFinite(declared)&&declared>65536)throw fail('payload_too_large');
 const chunks=[];let bytes=0;
 for await(const chunk of req){const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);bytes+=buf.length;if(bytes>65536)throw fail('payload_too_large');chunks.push(buf);}
 try{const x=JSON.parse(Buffer.concat(chunks,bytes).toString('utf8'));if(!x||Array.isArray(x)||typeof x!=='object')throw Error();return x;}catch{throw fail('invalid_json');}
}
function fields(obj,allowed,required){if(Object.keys(obj).some(k=>!allowed.includes(k))||required.some(k=>!(k in obj)))throw fail('invalid_request');}
async function transaction(fn){
 const c=await pool.connect();let destroy=false;
 try{await c.query('BEGIN');const result=await fn(c);await c.query('COMMIT');return result;}
 catch(e){try{await c.query('ROLLBACK');}catch{destroy=true;}throw e;}
 finally{c.release(destroy?true:undefined);}
}
const publicQuestion=q=>({qid:q.qid,word:q.word,sentence:q.sentence,source:q.source,options:q.options,answer:q.answer,modern:q.modern});
function checkAnswerShape(issuedIds,answers){
 if(!Array.isArray(answers)||answers.length!==20||issuedIds.length!==20)throw fail('invalid_answers');
 return answers.map((a,i)=>{
  if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).sort().join(',')!=='qid,selected'||a.qid!==issuedIds[i])throw fail('invalid_answers');
  return a;
 });
}
function sameStoredAnswers(answers,stored){return Array.isArray(stored)&&stored.length===answers.length&&answers.every((a,i)=>{const b=stored[i];return !!b&&typeof a.selected==='string'&&a.qid===b.qid&&a.selected===b.selected;});}
async function start(input){fields(input,['token','sessionId'],['token']);const key=parseToken(input.token);if(input.sessionId!==undefined)idCheck(input.sessionId);
 return transaction(async c=>{
  await c.query('INSERT INTO public.quiz_kv_v2(user_key) VALUES($1) ON CONFLICT DO NOTHING',[key]);
  const u=(await c.query('SELECT progress,revision,user_nickname FROM public.quiz_kv_v2 WHERE user_key=$1 FOR UPDATE',[key])).rows[0];
  let s;
  if(input.sessionId!==undefined){
   s=(await c.query('SELECT *, (expires_at<=now()) AS is_expired FROM public.quiz_sessions_v2 WHERE user_key=$1 AND session_id=$2 FOR UPDATE',[key,input.sessionId])).rows[0];
   if(!s)throw fail('session_not_found');
   if(s.status==='completed')throw fail('session_already_completed');
   if(s.status==='expired'||(s.status==='issued'&&s.is_expired)){
    if(s.status==='issued'){const exp=await c.query("UPDATE public.quiz_sessions_v2 SET status='expired' WHERE session_id=$1 AND user_key=$2 AND status='issued'",[s.session_id,key]);if(exp.rowCount!==1)throw Error('session_expire_failure');}
    return {__error:'session_expired'};
   }
   if(s.bank_version!==BANK_VERSION)throw fail('session_bank_outdated');
  }else{
   await c.query("UPDATE public.quiz_sessions_v2 SET status='expired' WHERE user_key=$1 AND status='issued' AND expires_at<=now()",[key]);
   s=(await c.query("SELECT * FROM public.quiz_sessions_v2 WHERE user_key=$1 AND status='issued' FOR UPDATE",[key])).rows[0];
   if(s&&s.bank_version!==BANK_VERSION){await c.query("UPDATE public.quiz_sessions_v2 SET status='expired' WHERE session_id=$1 AND user_key=$2 AND status='issued'",[s.session_id,key]);s=null;}
  }
  const resumed=!!s;
  if(!s){const ids=core.pick(bank,u.progress).map(q=>q.qid),sid=crypto.randomUUID();s=(await c.query("INSERT INTO public.quiz_sessions_v2(session_id,user_key,status,question_ids,bank_version,expires_at) VALUES($1,$2,'issued',$3,$4,now()+interval '7 days') RETURNING *",[sid,key,ids,BANK_VERSION])).rows[0];}
  return {ok:true,sessionId:s.session_id,bankVersion:BANK_VERSION,revision:Number(u.revision),resumed,expiresAt:s.expires_at,userNickname:u.user_nickname||'',progress:u.progress,questions:s.question_ids.map(id=>publicQuestion(byId.get(id)))};
 });}
async function complete(input){fields(input,['token','sessionId','revision','answers'],['token','sessionId','revision','answers']);const key=parseToken(input.token);idCheck(input.sessionId);if(!Number.isSafeInteger(input.revision)||input.revision<0)throw fail('invalid_request');
 return transaction(async c=>{
  const u=(await c.query('SELECT progress,revision,user_nickname FROM public.quiz_kv_v2 WHERE user_key=$1 FOR UPDATE',[key])).rows[0];if(!u)throw fail('session_not_found');
  const s=(await c.query('SELECT *, (expires_at<=now()) AS is_expired FROM public.quiz_sessions_v2 WHERE user_key=$1 AND session_id=$2 FOR UPDATE',[key,input.sessionId])).rows[0];if(!s)throw fail('session_not_found');
  const submitted=checkAnswerShape(s.question_ids,input.answers);
  if(s.status==='completed'){
   if(!sameStoredAnswers(submitted,s.answers))throw fail('session_already_completed');
   return {ok:true,sessionId:s.session_id,bankVersion:s.bank_version,revision:Number(u.revision),previousRevision:Number(u.revision),idempotentReplay:true,completedAt:s.completed_at,userNickname:u.user_nickname||'',summary:s.summary,progress:u.progress};
  }
  let graded;try{graded=core.grade(byId,s.question_ids,submitted);}catch(e){throw fail(e.message==='invalid_answer_option'?'invalid_answer_option':'invalid_answers');}
  if(s.status==='expired'||(s.status==='issued'&&s.is_expired)){
   if(s.status==='issued'){const exp=await c.query("UPDATE public.quiz_sessions_v2 SET status='expired' WHERE session_id=$1 AND user_key=$2 AND status='issued'",[s.session_id,key]);if(exp.rowCount!==1)throw Error('session_expire_failure');}
   return {__error:'session_expired'};
  }
  if(s.bank_version!==BANK_VERSION)throw fail('session_bank_outdated');
  if(Number(u.revision)!==input.revision)throw fail('revision_conflict',{currentRevision:Number(u.revision)});
  const out=core.merge(u.progress,graded,Number(u.revision));
  const a=await c.query('UPDATE public.quiz_kv_v2 SET progress=$1,revision=$2,updated_at=now() WHERE user_key=$3 AND revision=$4',[out.progress,out.progress.rev,key,u.revision]);if(a.rowCount!==1)throw Error('cas_failure');
  const b=await c.query("UPDATE public.quiz_sessions_v2 SET status='completed',completed_at=now(),answers=$1,summary=$2 WHERE session_id=$3 AND user_key=$4 AND status='issued' RETURNING completed_at",[JSON.stringify(graded),JSON.stringify(out.summary),s.session_id,key]);if(b.rowCount!==1)throw Error('session_update_failure');
  return {ok:true,sessionId:s.session_id,bankVersion:BANK_VERSION,revision:out.progress.rev,previousRevision:Number(u.revision),idempotentReplay:false,completedAt:b.rows[0].completed_at,userNickname:u.user_nickname||'',summary:out.summary,progress:out.progress};
 });}
async function progress(token,report){const key=parseToken(token);const r=(await pool.query('SELECT progress,revision,user_nickname FROM public.quiz_kv_v2 WHERE user_key=$1',[key])).rows[0];const result={ok:true,bankVersion:BANK_VERSION,revision:r?Number(r.revision):0,userNickname:r?.user_nickname||'',progress:r?.progress||core.DEFAULT()};if(report){result.totalQuestions=bank.length;result.questions=bank.map(q=>({qid:q.qid,word:q.word,sentence:q.sentence,source:q.source}));}return result;}
async function handler(req,res){try{
 const url=new URL(req.url||'/','http://localhost');
 if(!url.pathname.startsWith('/quiz-v2/'))return send(res,404,{ok:false,error:'not_found'});
 const path=url.pathname.slice(8);
 const methods={'/session/start':'POST','/session/complete':'POST','/progress':'GET','/report':'GET'};
 if(!Object.hasOwn(methods,path))return send(res,404,{ok:false,error:'not_found'});
 const allow=methods[path];
 if(req.method!==allow)return send(res,405,{ok:false,error:'method_not_allowed'},{Allow:allow});
 let result;
 if(path==='/session/start')result=await start(await body(req));
 else if(path==='/session/complete')result=await complete(await body(req));
 else if(path==='/progress')result=await progress(url.searchParams.get('token'),false);
 else result=await progress(url.searchParams.get('token'),true);
 if(result&&result.__error)return send(res,409,{ok:false,error:result.__error});
 return send(res,200,result);
 }catch(e){const code=e&&typeof e.code==='string'&&errors[e.code]?e.code:'internal_error';if(code==='internal_error')console.error('V2 internal error',e&&e.name?e.name:'Error');const payload={ok:false,error:code};if(code==='revision_conflict')payload.currentRevision=e.currentRevision;return send(res,errors[code],payload);}}
async function close(){await pool.end();}
if(require.main===module)http.createServer(handler).listen(Number(process.env.PORT||9000));
module.exports={handler,start,complete,progress,close};
