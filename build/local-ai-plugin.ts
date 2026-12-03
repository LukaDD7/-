import type { Plugin } from 'vite';
import { llmResponse } from '../lib/llm-service';
import { teacherLlmResponse, teacherVlmResponse, teacherPdfResponse } from '../lib/teacher-llm-service';
export function localAI():Plugin{return{name:'shixu-local-ai',apply:'serve',configureServer(server){
  server.middlewares.use(async(req,res,next)=>{
    const path=req.url?.split('?')[0];
    if(path!=='/api/plan'&&path!=='/api/teacher/parse'&&path!=='/api/teacher/parse-image'&&path!=='/api/teacher/parse-pdf')return next();
    try{
      const chunks:Buffer[]=[];let length=0;
      const limit=path==='/api/teacher/parse-pdf'?12100000:path==='/api/teacher/parse-image'?6100000:50000;
      for await(const chunk of req){length+=chunk.length;if(length>limit){res.statusCode=413;res.end(JSON.stringify({error:'输入过长'}));return;}chunks.push(chunk);}
      const host=req.headers.host||'127.0.0.1:5173';
      const headers=new Headers();if(req.headers.origin)headers.set('origin',req.headers.origin);
      const request=new Request(`http://${host}${path}`,{method:req.method,headers,...(req.method==='POST'?{body:Buffer.concat(chunks).toString()}: {})});
      const result=await (path==='/api/teacher/parse-pdf'?teacherPdfResponse(request,process.env):path==='/api/teacher/parse-image'?teacherVlmResponse(request,process.env):path==='/api/teacher/parse'?teacherLlmResponse(request,process.env):llmResponse(request,process.env));
      res.statusCode=result.status;result.headers.forEach((v,k)=>res.setHeader(k,v));res.end(await result.text());
    }catch{res.statusCode=500;res.end(JSON.stringify({error:'服务暂时不可用'}));}
  });
}};}
