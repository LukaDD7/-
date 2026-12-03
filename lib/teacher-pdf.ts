/** PDF text only: scripts, attachments and links are never executed. */
export async function readSchedulePdf(buffer: ArrayBuffer): Promise<string> {
 const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
 if (typeof window !== 'undefined') {
   const worker = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
   pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
 }
 const task = pdfjs.getDocument({data: new Uint8Array(buffer), useSystemFonts:true});
 try {
   const pdf = await task.promise;
   if (pdf.numPages > 50) throw new Error('PDF 超过 50 页，请按周拆分后上传。');
   const pages:string[]=[];let length=0;
   for(let n=1;n<=pdf.numPages;n++) {
     const page=await pdf.getPage(n),content=await page.getTextContent();
     const rows: {y:number;parts:{x:number;text:string}[]}[]=[];
     for(const item of content.items) {
       if (!('str' in item) || !item.str.trim()) continue;
       const y=item.transform[5],x=item.transform[4];
       let row=rows.find(r=>Math.abs(r.y-y)<3);
       if(!row){row={y,parts:[]};rows.push(row);}
       row.parts.push({x,text:item.str});
     }
     const text=rows.sort((a,b)=>b.y-a.y).map(r=>r.parts.sort((a,b)=>a.x-b.x).map(p=>p.text).join(' ')).join('\n');
     pages.push(text);length+=text.length;
     if(length>20000)throw new Error('文档文字超过 20000 字，请按周拆分后上传。');
     page.cleanup();
   }
   const text=pages.join('\n').trim();
   if(!text)throw new Error('此 PDF 是扫描件或没有文字层，请将页面转为图片使用图片识别，或粘贴周程文字。');
   return text;
 } catch(error) {
   if(error instanceof Error && error.name==='PasswordException')throw new Error('PDF 已加密，请解锁后重新上传。');
   if(error instanceof Error && /超过|扫描件/.test(error.message))throw error;
   throw new Error('PDF 读取失败，请确认文件完整且未加密。');
 } finally {await task.destroy();}
}
