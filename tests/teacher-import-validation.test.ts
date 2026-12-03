import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSelectedDrafts} from '../lib/teacher-import-validation.ts';
import {recognizeWorkSchedule} from '../lib/teacher.ts';
test('import reports missing dates with the first affected row and does not accept them',()=>{
 const rows=recognizeWorkSchedule('五年级教研活动\n公开课安排','2026-11-20').map(d=>({...d,selected:true}));
 const issue=validateSelectedDrafts(rows);assert.equal(issue?.index,0);assert.match(issue!.message,/2 项缺少有效日期/);assert.match(issue!.message,/五年级教研活动/);
 rows[0].date='2026-11-20';assert.equal(validateSelectedDrafts(rows)?.index,1);
 rows[1].selected=false;assert.equal(validateSelectedDrafts(rows),null);
});
test('invalid dates and empty selection are explicit; time may be empty',()=>{
 const rows=recognizeWorkSchedule('周五 公开课','2026-11-20').map(d=>({...d,selected:true}));
 assert.equal(validateSelectedDrafts(rows),null);
 rows[0].date='2026-02-30';assert.match(validateSelectedDrafts(rows)!.message,/有效日期/);
 rows[0].selected=false;assert.match(validateSelectedDrafts(rows)!.message,/尚未选择/);
});
