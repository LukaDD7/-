import {createServer} from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {hashPassword,verifyPassword,normalizeEmail,authenticatedUser,createSession,sessionToken,tokenHash} from './auth.mjs';
import {getPlan,savePlan} from './store.mjs';
import {
 getTeacherWorkspace,saveTeacherWorkspace,getTeacherProfile,saveTeacherProfile,
 createAgentSession,getAgentSession,updateAgentSession,confirmAgentSession,listUpcomingTeacherReminders,
 listUnprocessedHabitFeedback,applyHabitSummaryUpdate,
} from './teacher-store.mjs';
import {beginUsage,finishUsage,getUsage} from './usage.mjs';
import {getAccess,reserveAI,createLinkTicket,transaction,redeemInvite} from './access.mjs';
import {exchangeCode,loginWeChat,wechatConfigured} from './wechat.mjs';
import {llmResponse} from '../lib/llm-service.ts';
import {teacherLlmResponse,teacherVlmResponse,teacherPdfResponse} from '../lib/teacher-llm-service.ts';
import {runTeacherAgentIngest,runTeacherAgentRefine,parseTimetableInput,summarizeTeacherHabits} from '../lib/teacher-agent-service.ts';
import {teacherToday} from '../lib/teacher.ts';
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.json':'application/json'};
const AGENT_INPUT_TYPES=new Set(['text','clipboard','image','pdf','voice']);
export async function makeServer({db,env=process.env,staticRoot=resolve('dist-local'),invokeLLM=llmResponse,invokeTeacherLLM=teacherLlmResponse,invokeTeacherVLM=teacherVlmResponse,invokeTeacherPDF=teacherPdfResponse,invokeTeacherAgentIngest=runTeacherAgentIngest,invokeTeacherAgentRefine=runTeacherAgentRefine,invokeTimetableParse=parseTimetableInput,invokeSummarizeHabits=summarizeTeacherHabits,exchangeWechat=exchangeCode}){
 const origin=env.APP_ORIGIN||'http://127.0.0.1:8080';
 const originURL=new URL(origin);
 if(originURL.origin!==origin)throw new Error('APP_ORIGIN must be an origin without a trailing slash');
 if(originURL.protocol!=='https:'&&!['127.0.0.1','localhost','[::1]'].includes(originURL.hostname))throw new Error('Public APP_ORIGIN must use HTTPS');
 const secure=originURL.protocol==='https:';
 const cookie=(token,clear=false)=>`shixu_session=${clear?'':token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear?0:7*86400}${secure?'; Secure':''}`;
 const dummyHash=await hashPassword('invalid-account-placeholder');
 const configuredLimit=(value,fallback,max)=>{const parsed=Number(value);return Number.isInteger(parsed)&&parsed>=0&&parsed<=max?parsed:fallback;};
 const vlmDailyLimit=configuredLimit(env.AI_VLM_DAILY_LIMIT,5,1000),globalDailyLimit=configuredLimit(env.AI_GLOBAL_DAILY_LIMIT,200,100000);
 const rates=new Map(),userInFlight=new Map();let inFlight=0;
 function take(key,limit,window=60000){
  const now=Date.now();
  if(rates.size>2000)for(const [k,v] of rates)if(v.until<now)rates.delete(k);
  const current=rates.get(key);const slot=current&&current.until>now?current:{count:0,until:now+window};
  slot.count++;rates.set(key,slot);return slot.count<=limit;
 }
 function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));}
 async function body(req,maxLength=1024*1024){
  if(!req.headers['content-type']?.startsWith('application/json')){const e=new Error('请求格式不正确');e.status=415;throw e;}
  let length=0;const pieces=[];for await(const part of req){length+=part.length;if(length>maxLength){const e=new Error('输入过长');e.status=413;throw e;}pieces.push(part);}
  try{const parsed=JSON.parse(Buffer.concat(pieces).toString());if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('invalid_body');return parsed;}catch{const e=new Error('请求格式不正确');e.status=400;throw e;}
 }
 return createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','DENY');
  try{
   const path=new URL(req.url,origin).pathname;
   if(path.startsWith('/api/')){
    if(req.headers.origin&&req.headers.origin!==origin)return json(res,403,{error:'请求来源无效'});
    if(req.headers['sec-fetch-site']==='cross-site')return json(res,403,{error:'请求来源无效'});
    if(path==='/api/runtime'&&req.method==='GET')return json(res,200,{mode:'cloud',requiresLogin:true,wechatConfigured:wechatConfigured(env),registration:'invite-only'});
    if(path==='/api/health'&&req.method==='GET'){await db.query('SELECT 1');return json(res,200,{status:'ok'});}
    if(path==='/api/auth/login'&&req.method==='POST'){
     const data=await body(req),email=normalizeEmail(data.email),password=data.password;
     if(!take(`login:${req.socket.remoteAddress}`,30,10*60000)||!take(`account:${email}`,8,10*60000))return json(res,429,{error:'登录尝试过多，请稍后重试'});
     if(!email||email.length>254||typeof password!=='string'||password.length>256)return json(res,400,{error:'请填写邮箱和密码'});
     const {rows}=await db.query('SELECT id,password_hash FROM shixu_users WHERE email=$1',[email]);
     const good=await verifyPassword(password,rows[0]?.password_hash||dummyHash);
     if(!rows[0]||!good)return json(res,401,{error:'邮箱或密码不正确'});
     const token=await createSession(db,rows[0].id);res.setHeader('Set-Cookie',cookie(token));return json(res,200,{ok:true});
    }
    if(path==='/api/auth/wechat'&&req.method==='POST'){
     if(!wechatConfigured(env))return json(res,503,{error:'微信登录尚未配置，请联系管理员'});
     if(!take(`wechat:${req.socket.remoteAddress}`,30,10*60000))return json(res,429,{error:'登录过于频繁，请稍后重试'});
     const data=await body(req);
     if(typeof data.code!=='string'||!data.code||data.code.length>256)return json(res,400,{error:'请重新获取微信登录凭证'});
     const identity=await exchangeWechat(data.code,env);
     return json(res,200,await loginWeChat(db,identity,{inviteCode:typeof data.inviteCode==='string'?data.inviteCode.trim().toUpperCase():undefined,linkTicket:data.linkTicket}));
    }
    const user=await authenticatedUser(db,req);
    if(!user)return json(res,401,{error:'请先登录'});
    if(path==='/api/auth/me'&&req.method==='GET')return json(res,200,{user,access:await getAccess(db,user.id)});
    if(path==='/api/auth/logout'&&req.method==='POST'){const token=sessionToken(req);if(token)await db.query('DELETE FROM shixu_sessions WHERE token_hash=$1',[tokenHash(token)]);res.setHeader('Set-Cookie',cookie('',true));return json(res,200,{ok:true});}
    const access=await getAccess(db,user.id);
    if(path==='/api/access'&&req.method==='GET')return json(res,200,access);
    if(!access.canExport)return json(res,403,{error:'当前账号暂无访问资格，请联系管理员',code:'access_denied'});
    if(path==='/api/access/redeem'&&req.method==='POST'){
     if(!take(`redeem:${user.id}`,10,10*60000))return json(res,429,{error:'尝试过于频繁，请稍后重试'});
     const data=await body(req);await transaction(db,client=>redeemInvite(client,user.id,typeof data.inviteCode==='string'?data.inviteCode.trim().toUpperCase():''));
     return json(res,200,await getAccess(db,user.id));
    }
    if(path==='/api/auth/link-ticket'&&req.method==='POST'){
     if(user.clientType!=='web'||!access.canUse)return json(res,403,{error:'请登录已有网页账号后生成绑定码'});
     if(!wechatConfigured(env))return json(res,503,{error:'微信登录尚未配置，暂不生成绑定码'});
     if(!take(`link:${user.id}`,5,10*60000))return json(res,429,{error:'绑定码生成过于频繁，请稍后重试'});
     return json(res,200,await createLinkTicket(db,user.id));
    }
    if(!access.canUse&&!(req.method==='GET'&&['/api/state','/api/usage','/api/teacher/state','/api/teacher/profile','/api/teacher/reminders'].includes(path)))return json(res,403,{error:'内测权益已到期，可导出数据；继续使用请联系管理员',code:'entitlement_expired'});
    if(path==='/api/usage'&&req.method==='GET')return json(res,200,await getUsage(db,user.id));
    if(path==='/api/state'&&req.method==='GET')return json(res,200,await getPlan(db,user.id));
    if(path==='/api/state'&&req.method==='PUT'){
     if(!take(`save:${user.id}`,120))return json(res,429,{error:'保存过于频繁，请稍后重试'});
     const data=await body(req);const saved=await savePlan(db,user.id,data.revision,data.state);return json(res,saved.status,saved);
    }
    if(path==='/api/teacher/state'&&req.method==='GET')return json(res,200,await getTeacherWorkspace(db,user.id));
    if(path==='/api/teacher/state'&&req.method==='PUT'){
     if(!take(`save:${user.id}`,120))return json(res,429,{error:'保存过于频繁，请稍后重试'});
     const data=await body(req,2*1024*1024);const saved=await saveTeacherWorkspace(db,user.id,data.revision,data.state);return json(res,saved.status,saved);
    }
    if(path==='/api/teacher/profile'&&req.method==='GET')return json(res,200,await getTeacherProfile(db,user.id));
    if(path==='/api/teacher/profile'&&req.method==='PUT'){
     if(!take(`save:${user.id}`,60))return json(res,429,{error:'保存过于频繁，请稍后重试'});
     const data=await body(req);const saved=await saveTeacherProfile(db,user.id,data);
     return json(res,saved.status,saved.status===200?saved.profile:{error:saved.error});
    }
    if(path==='/api/teacher/reminders'&&req.method==='GET')return json(res,200,await listUpcomingTeacherReminders(db,user.id));
    if(path==='/api/teacher/agent/confirm'&&req.method==='POST'){
     if(!take(`save:${user.id}`,60))return json(res,429,{error:'操作过于频繁，请稍后重试'});
     const data=await body(req);
     const confirmed=await confirmAgentSession(db,user.id,data.sessionId,data.drafts);
     return json(res,confirmed.status,confirmed);
    }
    const runMeteredAI=async({vision=false,operation,model,fn})=>{
     const active=userInFlight.get(user.id)||0;
     if(vision&&active>=1)return json(res,429,{error:'已有一张图片正在整理，请完成后再试',code:'ai_concurrency_limit'});
     if(inFlight>=2)return json(res,429,{error:'AI 正在处理其他请求，请稍后重试'});
     inFlight++;userInFlight.set(user.id,active+1);
     let usageId=null,status=500,usage;const started=Date.now();
     try{
      let reserved;
      try{reserved=await reserveAI(db,user.id,{vision,vlmDailyLimit,globalDailyLimit});}
      catch(error){if(error.status)return json(res,error.status,{error:error.message,code:error.code});throw error;}
      if(!reserved)return json(res,429,{error:'今日 AI 额度已用完，请明天再试',code:'quota_exhausted'});
      usageId=await beginUsage(db,user.id,model,operation);
      const outcome=await fn(event=>{usage=event;});
      status=outcome.status??200;
      return json(res,status,outcome.body);
     }catch(error){
      status=error?.status||500;
      return json(res,status,{error:error?.status?error.message:'服务暂时不可用，请稍后重试',...(error?.code?{code:error.code}:{})});
     }finally{
      inFlight--;const remaining=(userInFlight.get(user.id)||1)-1;if(remaining>0)userInFlight.set(user.id,remaining);else userInFlight.delete(user.id);
      if(usageId)try{await finishUsage(db,usageId,status,Date.now()-started,usage);}catch{console.error('AI usage finalization unavailable; pending record retained');}
     }
    };
    if(path==='/api/teacher/profile/refresh-habits'&&req.method==='POST'){
     const profile=await getTeacherProfile(db,user.id);
     const feedbackRows=await listUnprocessedHabitFeedback(db,user.id,30);
     if(!feedbackRows.length)return json(res,200,{updated:false,habitSummary:profile.habitSummary,processedCount:0,profile});
     if(!take(`ai:${user.id}`,10))return json(res,429,{error:'AI 请求过于频繁，请稍后重试'});
     const model=env.BOYU_TEACHER_MODEL||env.BOYU_MODEL||'kimi-k3';
     return await runMeteredAI({
      vision:false,operation:'teacher_habit_summary',model,
      fn:async observe=>{
       const summarized=await invokeSummarizeHabits({currentSummary:profile.habitSummary,feedbackRows,env,observe});
       const updatedProfile=await applyHabitSummaryUpdate(db,user.id,summarized.habitSummary,feedbackRows.map(row=>row.id));
       return {status:200,body:{updated:true,habitSummary:updatedProfile.habitSummary,processedCount:feedbackRows.length,profile:updatedProfile,model:summarized.model}};
      },
     });
    }
    if(path==='/api/teacher/timetable/parse'&&req.method==='POST'){
     if(!take(`ai:${user.id}`,10))return json(res,429,{error:'AI 请求过于频繁，请稍后重试'});
     const data=await body(req,12100000);
     const hasPdf=typeof data.pdfBase64==='string'&&data.pdfBase64.trim().length>0;
     const hasImage=typeof data.imageDataUrl==='string'&&data.imageDataUrl.trim().length>0;
     const hasText=typeof data.text==='string'&&data.text.trim().length>=2;
     if(!hasPdf&&!hasImage&&!hasText)return json(res,400,{error:'请提供课表图片、PDF 或文字内容'});
     const vision=!hasPdf&&hasImage;
     const model=(vision?env.BOYU_VLM_MODEL||'kimi-k2.5':env.BOYU_TEACHER_MODEL)||env.BOYU_MODEL||'kimi-k3';
     return await runMeteredAI({
      vision,operation:'teacher_timetable',model,
      fn:async observe=>({status:200,body:await invokeTimetableParse({pdfBase64:data.pdfBase64,imageDataUrl:data.imageDataUrl,text:data.text,env,observe})}),
     });
    }
    if(path==='/api/teacher/agent/ingest'&&req.method==='POST'){
     if(!take(`ai:${user.id}`,10))return json(res,429,{error:'AI 请求过于频繁，请稍后重试'});
     const data=await body(req,12100000);
     const inputType=typeof data.inputType==='string'?data.inputType:'';
     if(!AGENT_INPUT_TYPES.has(inputType))return json(res,400,{error:'不支持的输入类型'});
     if(inputType==='pdf'&&(typeof data.pdfBase64!=='string'||!data.pdfBase64.trim()))return json(res,400,{error:'请提供 PDF 文件内容'});
     if(inputType==='image'&&(typeof data.imageDataUrl!=='string'||!data.imageDataUrl.trim()))return json(res,400,{error:'请提供图片内容'});
     if(['text','clipboard','voice'].includes(inputType)&&(typeof data.text!=='string'||data.text.trim().length<2||data.text.length>12000))return json(res,400,{error:'请填写 2～12000 字的通知内容'});
     const vision=inputType==='image';
     const model=(vision?env.BOYU_VLM_MODEL||'kimi-k2.5':env.BOYU_TEACHER_MODEL)||env.BOYU_MODEL||'kimi-k3';
     const [profile,workspace]=await Promise.all([getTeacherProfile(db,user.id),getTeacherWorkspace(db,user.id)]);
     const existingItems=workspace.state?.items??[];
     return await runMeteredAI({
      vision,operation:'teacher_agent_ingest',model,
      fn:async observe=>{
       const result=await invokeTeacherAgentIngest({inputType,text:data.text,imageDataUrl:data.imageDataUrl,pdfBase64:data.pdfBase64,profile,existingItems,today:teacherToday(),env,observe});
       const session=await createAgentSession(db,user.id,{inputType:result.inputType,normalizedText:result.normalizedText,summary:result.summary,drafts:result.drafts,questions:result.questions});
       return {status:200,body:{session,freeSlots:result.freeSlots,model:result.model}};
      },
     });
    }
    if(path==='/api/teacher/agent/refine'&&req.method==='POST'){
     const data=await body(req);
     const session=await getAgentSession(db,user.id,data.sessionId);
     if(!session)return json(res,404,{error:'会话不存在或已过期'});
     if(session.status!=='clarifying')return json(res,409,{error:'该会话已处理，无法继续调整'});
     const action=typeof data.action==='string'?data.action.trim():'';
     const userMessage=typeof data.userMessage==='string'?data.userMessage.trim():'';
     if(!action&&!userMessage)return json(res,400,{error:'请提供操作指令或补充说明'});
     const [profile,workspace]=await Promise.all([getTeacherProfile(db,user.id),getTeacherWorkspace(db,user.id)]);
     const existingItems=workspace.state?.items??[];
     const isDeterministic=!!action&&!userMessage;
     if(isDeterministic){
      if(!take(`refine:${user.id}`,120))return json(res,429,{error:'操作过于频繁，请稍后重试'});
      let result;
      try{
       result=await invokeTeacherAgentRefine({session,action,targetTempId:typeof data.targetTempId==='string'?data.targetTempId:undefined,questionId:typeof data.questionId==='string'?data.questionId:undefined,profile,existingItems,today:teacherToday(),env});
      }catch(error){
       return json(res,error?.status||400,{error:error?.message||'操作无效',...(error?.code?{code:error.code}:{})});
      }
      const updated=await updateAgentSession(db,user.id,session.id,{summary:result.summary,drafts:result.drafts,questions:result.questions});
      if(!updated)return json(res,409,{error:'会话状态已变化，请刷新后重试'});
      return json(res,200,{session:updated,llmCalled:false,model:null});
     }
     if(!take(`ai:${user.id}`,10))return json(res,429,{error:'AI 请求过于频繁，请稍后重试'});
     const model=env.BOYU_TEACHER_MODEL||env.BOYU_MODEL||'kimi-k3';
     return await runMeteredAI({
      vision:false,operation:'teacher_agent_refine',model,
      fn:async observe=>{
       const result=await invokeTeacherAgentRefine({session,action:action||undefined,targetTempId:typeof data.targetTempId==='string'?data.targetTempId:undefined,questionId:typeof data.questionId==='string'?data.questionId:undefined,userMessage,profile,existingItems,today:teacherToday(),env,observe});
       const updated=await updateAgentSession(db,user.id,session.id,{summary:result.summary,drafts:result.drafts,questions:result.questions});
       if(!updated)return {status:409,body:{error:'会话状态已变化，请刷新后重试'}};
       return {status:200,body:{session:updated,llmCalled:result.llmCalled,model:result.model}};
      },
     });
    }
    if((path==='/api/plan'||path==='/api/teacher/parse'||path==='/api/teacher/parse-image'||path==='/api/teacher/parse-pdf')&&(req.method==='GET'||req.method==='POST')){
     const teacherText=path==='/api/teacher/parse',vision=path==='/api/teacher/parse-image',pdf=path==='/api/teacher/parse-pdf',teacher=teacherText||vision||pdf,invoke=pdf?invokeTeacherPDF:vision?invokeTeacherVLM:teacherText?invokeTeacherLLM:invokeLLM;
     if(req.method==='GET'){
      const result=await invoke(new Request(origin+path),env);res.statusCode=result.status;result.headers.forEach((v,k)=>res.setHeader(k,v));res.end(await result.text());return;
     }
     if(!take(`ai:${user.id}`,10))return json(res,429,{error:'AI 请求过于频繁，请稍后重试'});
     const data=await body(req,pdf?12100000:vision?6100000:undefined);if(JSON.stringify(data).length>(pdf?12100000:vision?6100000:teacher?50000:12000))return json(res,413,{error:pdf?'PDF 过大':vision?'图片过大':teacher?'通知内容过长':'任务描述过长'});
     const textLimit=teacherText?12000:4000;
     if(!vision&&!pdf&&(typeof data.text!=='string'||data.text.trim().length<2||data.text.length>textLimit))return json(res,400,{error:`请填写 2～${textLimit} 字的${teacherText?'通知文字':'任务描述'}`});
     const active=userInFlight.get(user.id)||0;
     if(vision&&active>=1)return json(res,429,{error:'已有一张图片正在整理，请完成后再试',code:'ai_concurrency_limit'});
     if(inFlight>=2)return json(res,429,{error:'AI 正在处理其他请求，请稍后重试'});
     inFlight++;userInFlight.set(user.id,active+1);
     let usageId=null,status=500,usage;const started=Date.now();
     try{
      let reserved;
      try{reserved=await reserveAI(db,user.id,{vision,vlmDailyLimit,globalDailyLimit});}
      catch(error){if(error.status)return json(res,error.status,{error:error.message,code:error.code});throw error;}
      if(!reserved)return json(res,429,{error:'今日 AI 额度已用完，请明天再试',code:'quota_exhausted'});
      const operation=vision?'teacher_image':pdf?'teacher_pdf':teacherText?'teacher_text':'planner';
      usageId=await beginUsage(db,user.id,(vision?env.BOYU_VLM_MODEL||'kimi-k2.5':teacherText||pdf?env.BOYU_TEACHER_MODEL:'')||env.BOYU_MODEL||'kimi-k3',operation);
      const request=new Request(origin+path,{method:'POST',headers:req.headers.origin?{origin:req.headers.origin}:{},body:JSON.stringify(data)});
      const result=await invoke(request,env,event=>{usage=event;});status=result.status;const text=await result.text();res.statusCode=result.status;result.headers.forEach((v,k)=>res.setHeader(k,v));res.end(text);
     }finally{inFlight--;const remaining=(userInFlight.get(user.id)||1)-1;if(remaining>0)userInFlight.set(user.id,remaining);else userInFlight.delete(user.id);if(usageId)try{await finishUsage(db,usageId,status,Date.now()-started,usage);}catch{console.error('AI usage finalization unavailable; pending record retained');}}
     return;
    }
    return json(res,404,{error:'接口不存在'});
   }
   if(!['GET','HEAD'].includes(req.method))return json(res,405,{error:'不支持的请求方式'});
   let file=resolve(staticRoot,'.'+decodeURIComponent(path));
   if(!file.startsWith(staticRoot+sep)&&file!==staticRoot)return json(res,404,{error:'文件不存在'});
   if(path==='/')file=resolve(staticRoot,'index.html');
   let metadata;try{metadata=await stat(file);}catch{return json(res,404,{error:'文件不存在'});}
   if(!metadata.isFile())return json(res,404,{error:'文件不存在'});
   let content=await readFile(file);if(extname(file)==='.html')content=Buffer.from(content.toString().replace('</head>','<meta name="shixu-runtime" content="cloud"></head>'));
   res.writeHead(200,{'Content-Type':MIME[extname(file)]||'application/octet-stream','Cache-Control':path.startsWith('/assets/')?'public,max-age=31536000,immutable':'no-cache'});
   res.end(req.method==='HEAD'?undefined:content);
  }catch(e){json(res,e.status||500,{error:e.status?e.message:'服务暂时不可用，请稍后重试',...(e.status&&e.code?{code:e.code}:{})});}
 });
}
