import test from 'node:test';
import assert from 'node:assert/strict';
import {readScheduleDocument} from '../lib/teacher-document.ts';
import {parseWorkText} from '../lib/teacher.ts';
test('document text imports as dated schedule drafts without saving',async()=>{
 const text=await readScheduleDocument(new File(['周一\r\n上午8:00 班主任例会\r\n周三 下午3点 主题班会'],'周程.txt'));
 const drafts=parseWorkText(text,'2026-11-18');
 assert.equal(drafts.length,2);assert.equal(drafts[0].date,'2026-11-16');assert.equal(drafts[1].time,'15:00');
});
test('document input rejects unsupported, empty, oversized and overlong files',async()=>{
 await assert.rejects(readScheduleDocument(new File(['test'],'周程.doc')),/暂不支持/);
 await assert.rejects(readScheduleDocument(new File(['  '],'周程.txt')),/没有可提取/);
 await assert.rejects(readScheduleDocument(new File([],'周程.docx')),/为空/);
 await assert.rejects(readScheduleDocument(new File([new Uint8Array(10*1024*1024+1)],'周程.txt')),/10 MB/);
 await assert.rejects(readScheduleDocument(new File(['字'.repeat(20001)],'周程.md')),/20000/);
});

function pdfFile(text:string){
 const stream='BT /F1 12 Tf 50 750 Td ('+text+') Tj ET';
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream'];
 let result='%PDF-1.4\n';const offsets=[0];objects.forEach((o,i)=>{offsets.push(result.length);result+=(i+1)+' 0 obj\n'+o+'\nendobj\n';});
 const start=result.length;result+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF';return new File([result],'schedule.pdf');
}
test('PDF text layer is extracted and invalid or image-only PDFs are rejected',async()=>{
 assert.match(await readScheduleDocument(pdfFile('2026-11-18 08:00 Meeting')),/2026-11-18 08:00 Meeting/);
 await assert.rejects(readScheduleDocument(pdfFile('')),/扫描件/);
 await assert.rejects(readScheduleDocument(new File(['broken'],'schedule.pdf')),/读取失败/);
});
