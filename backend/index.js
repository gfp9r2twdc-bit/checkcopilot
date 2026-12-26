'use strict';
// Gate 2C V2 HTTP adapter. Storage access goes through service-role-only
// PostgreSQL RPC functions so each state change is one atomic transaction.
const http=require('node:http');
const core=require('./core');
const bank=require('./questions.json');
core.validateBank(bank);
const digest=core.bankDigest(bank);
if(digest!=='7ac8ab3e742fea73c8c50023ff5101c48d35baab0fa1700dd303671487cb4389') throw Error('bank_digest_mismatch');
const BANK_VERSION='bank-'+digest.slice(0,16);
const byId=new Map(bank.map(q=>[q.qid,q]));
const RPC_TIMEOUT_MS=Number(process.env.V2_RPC_TIMEOUT_MS||8000);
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
function rpcBase(){
 const explicit=process.env.V2_RPC_BASE_URL;
 if(explicit&&explicit.trim())return explicit.trim().replace(/\/+$/,'');
 const envId=process.env.V2_ENV_ID||process.env.TCB_ENV_ID;
 if(typeof envId==='string'&&/^[a-z0-9-]{4,64}$/i.test(envId))return `https://${envId}.api.tcloudbasegateway.com/v1/rdb/rest`;
 throw Error('rpc_base_missing');
}
async function rpc(name,args){
 const key=process.env.V2_API_KEY;
 if(typeof key!=='string'||key.length<20)throw Error('rpc_key_missing');
 let res;
 try{
  res=await fetch(rpcBase()+'/rpc/'+encodeURIComponent(name),{
   method:'POST',
   headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','Accept':'application/json'},
   body:JSON.stringify(args),
   signal:AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
 }catch(e){console.error('V2 RPC transport failure',name,e&&e.name?e.name:'Error');throw fail('internal_error');}
 let text='';
 try{text=await res.text();}catch(e){console.error('V2 RPC read failure',name,e&&e.name?e.name:'Error');throw fail('internal_error');}
 if(!res.ok){
  let msg='';try{const j=JSON.parse(text);if(j&&typeof j.message==='string')msg=j.message.slice(0,160);}catch{}
  console.error('V2 RPC http failure',name,res.status,msg);
  throw fail('internal_error');
 }
 let data;try{data=JSON.parse(text);}catch{console.error('V2 RPC invalid json',name);throw fail('internal_error');}
 if(!data||typeof data!=='object'||Array.isArray(data)){console.error('V2 RPC unexpected payload',name);throw fail('internal_error');}
 return data;
}
function envelopeError(env){
 if(!env||env.outcome!=='error'||typeof env.code!=='string'||!Object.hasOwn(errors,env.code))throw Error('unexpected_rpc_error');
 const extra={};
 if(env.code==='revision_conflict')extra.currentRevision=Number(env.currentRevision);
 return fail(env.code,extra);
}
const publicQuestion=q=>({qid:q.qid,word:q.word,sentence:q.sentence,source:q.source,options:q.options,answer:q.answer,modern:q.modern});
function pregrade(answers){
 if(!Array.isArray(answers)||answers.length!==20)return {error:'invalid_answers'};
 const graded=[];
 for(const a of answers){
  if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).sort().join(',')!=='qid,selected')return {error:'invalid_answers'};
  const q=typeof a.qid==='string'?byId.get(a.qid):undefined;
  if(!q||typeof a.selected!=='string'||!q.options.includes(a.selected))return {error:'invalid_answer_option'};
  graded.push({qid:a.qid,selected:a.selected,correct:a.selected===q.answer});
 }
 return {graded};
}
function mapQuestions(ids){
 if(!Array.isArray(ids)||ids.length!==20)throw Error('invalid_rpc_question_ids');
 const out=ids.map(id=>{const q=typeof id==='string'?byId.get(id):undefined;if(!q)throw Error('unknown_rpc_question_id');return publicQuestion(q);});
 if(new Set(out.map(q=>q.qid)).size!==20)throw Error('duplicate_rpc_question_id');
 return out;
}
async function start(input){
 fields(input,['token','sessionId'],['token']);
 const key=parseToken(input.token);
 if(input.sessionId!==undefined)idCheck(input.sessionId);
 let questionIds=null;
 for(let attempt=0;attempt<2;attempt++){
  const env=await rpc('quiz_v2_start',{p_user_key:key,p_session_id:input.sessionId??null,p_bank_version:BANK_VERSION,p_question_ids:questionIds});
  if(env.outcome==='error')throw envelopeError(env);
  if(env.outcome==='need_questions'){
   if(input.sessionId!==undefined)throw Error('unexpected_need_questions');
   questionIds=core.pick(bank,env.progress||core.DEFAULT()).map(q=>q.qid);
   if(new Set(questionIds).size!==20)throw Error('pick_not_unique');
   continue;
  }
  if(env.outcome!=='ok')throw Error('unexpected_rpc_outcome');
  return {ok:true,sessionId:env.sessionId,bankVersion:env.bankVersion||BANK_VERSION,revision:Number(env.revision),resumed:!!env.resumed,expiresAt:env.expiresAt,userNickname:env.userNickname||'',progress:env.progress,questions:mapQuestions(env.questionIds)};
 }
 throw Error('start_retry_exhausted');
}
async function complete(input){
 fields(input,['token','sessionId','revision','answers'],['token','sessionId','revision','answers']);
 const key=parseToken(input.token);idCheck(input.sessionId);
 if(!Number.isSafeInteger(input.revision)||input.revision<0)throw fail('invalid_request');
 const pre=pregrade(input.answers);
 const env=await rpc('quiz_v2_complete',{p_user_key:key,p_session_id:input.sessionId,p_bank_version:BANK_VERSION,p_revision:input.revision,p_answers:input.answers,p_graded:pre.graded??null,p_grade_error:pre.error??null});
 if(env.outcome==='error')throw envelopeError(env);
 if(env.outcome!=='ok')throw Error('unexpected_rpc_outcome');
 return {ok:true,sessionId:env.sessionId,bankVersion:env.bankVersion||BANK_VERSION,revision:Number(env.revision),previousRevision:Number(env.previousRevision),idempotentReplay:!!env.idempotentReplay,completedAt:env.completedAt,userNickname:env.userNickname||'',summary:env.summary,progress:env.progress};
}
async function progress(token,report){
 const key=parseToken(token);
 const env=await rpc('quiz_v2_progress',{p_user_key:key});
 if(env.outcome!=='ok')throw Error('unexpected_rpc_outcome');
 const result={ok:true,bankVersion:BANK_VERSION,revision:Number(env.revision),userNickname:env.userNickname||'',progress:env.progress||core.DEFAULT()};
 if(report){result.totalQuestions=bank.length;result.questions=bank.map(q=>({qid:q.qid,word:q.word,sentence:q.sentence,source:q.source}));}
 return result;
}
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
 return send(res,200,result);
 }catch(e){const code=e&&typeof e.code==='string'&&Object.hasOwn(errors,e.code)?e.code:'internal_error';if(code==='internal_error')console.error('V2 internal error',e&&e.name?e.name:'Error');const payload={ok:false,error:code};if(code==='revision_conflict')payload.currentRevision=e.currentRevision;return send(res,errors[code],payload);}}
async function close(){}
if(require.main===module)http.createServer(handler).listen(Number(process.env.PORT||9000));
module.exports={handler,start,complete,progress,close};
