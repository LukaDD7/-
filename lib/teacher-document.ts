import {readSchedulePdf} from './teacher-pdf.ts';
/** Extract locally; never render document HTML or upload files. */
export async function readScheduleDocument(file: File): Promise<string> {
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (!['docx', 'pdf', 'txt', 'md'].includes(ext || '')) throw new Error('暂不支持此格式，请将文档另存为 .docx、.pdf 或 .txt 后上传。');
  if (!file.size) throw new Error('文档为空，请重新选择。');
  if (file.size > 10 * 1024 * 1024) throw new Error('文档不能超过 10 MB。');
  let text: string;
  if (ext === 'pdf') {
    text = await readSchedulePdf(await file.arrayBuffer());
  } else if (ext === 'docx') {
    try {
      const mammoth = await import('mammoth');
      const arrayBuffer=await file.arrayBuffer();
      if(typeof DOMParser==='undefined')text=(await mammoth.extractRawText({arrayBuffer})).value;
      else {
        const result=await mammoth.convertToHtml({arrayBuffer},{externalFileAccess:false,convertImage:mammoth.images.imgElement(async()=>({src:''}))});
        const doc=new DOMParser().parseFromString(result.value,'text/html');
        const lines:string[]=[];
        const cellText=(cell:Element)=>Array.from(cell.querySelectorAll('p')).map(p=>p.textContent||'').join(' ').trim()||cell.textContent?.trim()||'';
        for(const el of Array.from(doc.body.children)) {
          if(el.tagName!=='TABLE'){if(el.textContent?.trim())lines.push(el.textContent.trim());continue;}
          const carry=new Map<number,{text:string;remaining:number}>();
          for(const row of Array.from(el.querySelectorAll('tr'))) {
            const values:string[]=[];let col=0;
            const inherit=()=>{while(carry.has(col)){const entry=carry.get(col)!;values[col]=entry.text;entry.remaining--;if(!entry.remaining)carry.delete(col);col++;}};
            for(const cell of Array.from(row.children)) {
              inherit();const value=cellText(cell),span=Number(cell.getAttribute('rowspan')||1),width=Number(cell.getAttribute('colspan')||1);
              values[col]=value;if(span>1)carry.set(col,{text:value,remaining:span-1});col++;
              for(let n=1;n<width;n++)values[col++]='';
            }
            inherit();lines.push(values.join('\t'));
          }
        }
        text=lines.join('\n');
      }
    } catch { throw new Error('无法读取 Word 文档，请确认文件为有效的 .docx，或另存为文本后上传。'); }
  } else {
    const buffer = await file.arrayBuffer();
    text = new TextDecoder('utf-8').decode(buffer);
    if (text.includes('�')) text = new TextDecoder('gb18030').decode(buffer);
  }
  text = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new Error('文档没有可提取的文字。图片或扫描件请使用图片识别。');
  if (text.length > 20000) throw new Error('文档文字超过 20000 字，请按周拆分后上传。');
  return text;
}
