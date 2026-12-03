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

export const PDF_MAX_BYTES = 8 * 1024 * 1024;
export const PDF_MAX_PAGES = 20;
export const PDF_MAX_CHARACTERS = 12000;

export class PdfExtractionError extends Error {
  status: number;
  constructor(message: string, status = 422) {
    super(message);
    this.name = 'PdfExtractionError';
    this.status = status;
  }
}

export type PdfLayoutItem = {
  str: string;
  transform: number[];
  width: number;
  height: number;
};

export function layoutPdfTextItems(items: PdfLayoutItem[]): string {
  const sorted = items.filter(item => item.str.trim()).map(item => ({
    ...item,
    x: item.transform[4],
    y: item.transform[5],
  })).sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: (typeof sorted)[] = [];
  for (const item of sorted) {
    const line = lines.at(-1);
    if (!line || Math.abs(line[0].y - item.y) > Math.max(2, item.height * 0.65)) lines.push([item]);
    else line.push(item);
  }
  return lines.map(line => {
    line.sort((a, b) => a.x - b.x);
    let text = '';
    let previous: (typeof sorted)[number] | undefined;
    for (const item of line) {
      const gap = previous ? item.x - (previous.x + previous.width) : 0;
      const separator = previous && gap > Math.max(8, previous.height * 0.65) ? ' | '
        : previous && gap > 1 && /[\x00-\x7F]$/.test(previous.str) && /^[\x00-\x7F]/.test(item.str) ? ' ' : '';
      text += separator + item.str.trim();
      previous = item;
    }
    return text;
  }).filter(Boolean).join('\n');
}

export async function extractPdfText(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > PDF_MAX_BYTES) throw new PdfExtractionError('PDF 不能超过 8 MB，请压缩后重试', 413);
  if (Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(5, bytes.byteLength)).toString() !== '%PDF-') {
    throw new PdfExtractionError('请选择有效的 PDF 文件', 400);
  }
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useSystemFonts: true, verbosity: 0 });
  let document;
  try {
    document = await loading.promise;
    if (document.numPages > PDF_MAX_PAGES) throw new PdfExtractionError(`PDF 最多支持 ${PDF_MAX_PAGES} 页，请拆分后重试`, 413);
    const pages: string[] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      const items = content.items.filter(item => 'str' in item && Array.isArray(item.transform)) as PdfLayoutItem[];
      const text = layoutPdfTextItems(items);
      if (text.replace(/\s/g, '').length < 10) {
        throw new PdfExtractionError(`PDF 第 ${number} 页没有可用文字层，可能是扫描件。请将页面保存为图片后使用 VLM 整理`, 422);
      }
      pages.push(`【第 ${number} 页】\n${text}`);
      page.cleanup();
    }
    const text = pages.join('\n\n');
    if (text.length > PDF_MAX_CHARACTERS) throw new PdfExtractionError(`PDF 提取文字超过 ${PDF_MAX_CHARACTERS} 字，为避免遗漏请拆分文件后重试`, 413);
    return { text, pageCount: document.numPages, characterCount: text.length };
  } catch (error) {
    if (error instanceof PdfExtractionError) throw error;
    const name = error instanceof Error ? error.name : '';
    if (name === 'PasswordException') throw new PdfExtractionError('暂不支持加密 PDF，请解除密码保护后重试', 422);
    throw new PdfExtractionError('PDF 读取失败，请确认文件未损坏，或转成图片后使用 VLM 整理', 422);
  } finally {
    await loading.destroy();
  }
}
