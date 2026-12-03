import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {makeServer} from '../server/app.mjs';
import {createUser} from '../server/auth.mjs';
import {reserveAI} from '../server/access.mjs';
import {getUsage} from '../server/usage.mjs';
const pg=new PGlite();await pg.exec(await readFile(new URL('../server/schema.sql',import.meta.url),'utf8'));
const db={query:(sql,args)=>pg.query(sql,args),transaction:fn=>pg.transaction(fn)};
const alice=await createUser(db,'abuse-a@example.test','test-password-alice','甲');
const bob=await createUser(db,'abuse-b@example.test','test-password-bobby','乙');
let vlmCalls=0,textCalls=0,releaseVLM,holdVLM=true;
const drafts=()=>Response.json({drafts:[{title:'安全演练',date:'2026-12-04',time:'',priority:'medium',category:'activity',remind:true,notes:'',needsReview:false}]});
const server=await makeServer({db,env:{APP_ORIGIN:'https://planner.example.test',AI_VLM_DAILY_LIMIT:'2',AI_GLOBAL_DAILY_LIMIT:'3'},invokeTeacherVLM:async()=>{vlmCalls++;if(holdVLM)await new Promise(resolve=>{releaseVLM=resolve;});return drafts();},invokeTeacherLLM:async()=>{textCalls++;return drafts();}});
server.listen(0,'127.0.0.1');await once(server,'listening');const origin=`http://127.0.0.1:${server.address().port}`;
async function call(path,{cookie,body}={}){return fetch(origin+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body?{body:JSON.stringify(body)}:{})});}
async function login(email,password){const response=await call('/api/auth/login',{body:{email,password}});assert.equal(response.status,200);return response.headers.get('set-cookie').split(';')[0];}
const a=await login(alice.email,'test-password-alice'),b=await login(bob.email,'test-password-bobby');
const image={image:'data:image/png;base64,'+Buffer.from('synthetic-image').toString('base64'),baseDate:'2026-12-03'};
const text={text:'周五下午提交安全演练材料',baseDate:'2026-12-03'};
test.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await pg.close();});
test('VLM concurrency, feature quota and global circuit breaker stop excess provider calls',async()=>{
 const first=call('/api/teacher/parse-image',{cookie:a,body:image});
 for(let n=0;n<20&&vlmCalls===0;n++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(vlmCalls,1);
 const concurrent=await call('/api/teacher/parse-image',{cookie:a,body:image});assert.equal(concurrent.status,429);assert.equal((await concurrent.json()).code,'ai_concurrency_limit');
 holdVLM=false;releaseVLM();assert.equal((await first).status,200);
 assert.equal((await call('/api/teacher/parse-image',{cookie:a,body:image})).status,200);
 const limited=await call('/api/teacher/parse-image',{cookie:a,body:image});assert.equal(limited.status,429);assert.equal((await limited.json()).code,'vlm_quota_exhausted');
 assert.equal(vlmCalls,2);
 assert.equal((await call('/api/teacher/parse',{cookie:a,body:text})).status,200);assert.equal(textCalls,1);
 const counters=(await db.query('SELECT used_count,vlm_used_count FROM shixu_daily_ai WHERE user_id=$1',[alice.id])).rows[0];assert.equal(counters.used_count,3);assert.equal(counters.vlm_used_count,2);
 const closed=await call('/api/teacher/parse-image',{cookie:b,body:image});assert.equal(closed.status,503);assert.equal((await closed.json()).code,'service_budget_exhausted');assert.equal(vlmCalls,2);
 assert.equal((await db.query('SELECT used_count FROM shixu_daily_ai WHERE user_id=$1',[bob.id])).rows.length,0);
 for(let n=0;n<20;n++){const usage=await getUsage(db,alice.id);if(usage.today.requests===3&&usage.today.pending===0){assert.equal(usage.today.image_requests,2);assert.ok(usage.recent.every(item=>['teacher_image','teacher_text'].includes(item.operation)));return;}await new Promise(resolve=>setTimeout(resolve,10));}
 assert.fail('usage not finalized');
});
test('global budget reservation is atomic across concurrent workers and rolls back rejected user charges',async()=>{
 await db.query('DELETE FROM shixu_daily_ai_budget');
 const results=await Promise.allSettled(Array.from({length:8},()=>reserveAI(db,bob.id,{globalDailyLimit:3})));
 assert.equal(results.filter(result=>result.status==='fulfilled'&&result.value===true).length,3);
 const rejected=results.filter(result=>result.status==='rejected');assert.equal(rejected.length,5);assert.ok(rejected.every(result=>result.reason.code==='service_budget_exhausted'));
 assert.equal((await db.query('SELECT used_count FROM shixu_daily_ai_budget')).rows[0].used_count,3);
 assert.equal((await db.query('SELECT used_count FROM shixu_daily_ai WHERE user_id=$1',[bob.id])).rows[0].used_count,3);
});
