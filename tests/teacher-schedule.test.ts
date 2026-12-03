import test from 'node:test';
import assert from 'node:assert/strict';
import {recognizeWorkSchedule,parseWorkText} from '../lib/teacher.ts';
test('meetings, activities, seminars and open lessons are retained with dates and times while unrelated work is excluded',()=>{
 const drafts=recognizeWorkSchedule('周一 09:00 提交名单\n周五 10:00 公开课\n周三 15:00 教学研讨\n周三 08:00 教师会议\n周四 14:00 阅读活动','2026-11-18');
 assert.deepEqual(drafts.map(d=>d.title),['教师会议','教学研讨','阅读活动','公开课']);
 assert.deepEqual(drafts.map(d=>d.date),['2026-11-18','2026-11-18','2026-11-19','2026-11-20']);
 assert.equal(drafts.filter(d=>d.recommended).length,4);
 assert.ok(drafts[3].keywords.includes('公开课'));
});
test('explicit dates with weekdays, headings, and unknown dates remain reviewable',()=>{
 const drafts=recognizeWorkSchedule('日期 时间 内容\n11月19日（周四）\n上午9点 公开课\n下午2点 教研活动\n会议日期待定','2026-11-18');
 assert.equal(drafts.length,3);assert.equal(drafts[0].date,'2026-11-19');assert.equal(drafts[0].time,'09:00');assert.equal(drafts[0].title,'公开课');
 assert.equal(drafts[2].date,'2026-11-19');
 const unknown=recognizeWorkSchedule('研讨会议待定','2026-11-18')[0];assert.equal(unknown.date,'');assert.ok(unknown.needsReview);
 assert.equal(parseWorkText('周三 08:00 教师会议','2026-11-18')[0].category,'daily');
});
test('without event keywords no work is offered for import',()=>{
 const drafts=recognizeWorkSchedule('周五 09:00 提交材料\n周一 09:00 整理教室','2026-11-18');
 assert.deepEqual(drafts,[]);
});

test('six-column school schedule preserves date merges, campus, time range, venue and people',()=>{
 const text='日期\t校区\t时间\t地点\t内容\t参加人员\n11月23日 星期一\t禾园\t10:35\t二楼录播室\t1～5年级班主任会议\t1～5年级班主任、级长\n\t斗园\t10:55–12:25\t五楼阶梯会议室\t斗园校区级长、班主任工作会议\t6-9年级各级长、班主任\n11月24日 星期二\t全校\t14:30–17:00\t广州市荔湾区教育评估中心\t现场审核区2024年度课题结项材料\t课题主持人';
 const rows=recognizeWorkSchedule(text,'2026-11-23');assert.equal(rows.length,3);
 assert.equal(rows[0].date,'2026-11-23');assert.equal(rows[0].campus,'禾园');assert.equal(rows[0].location,'二楼录播室');assert.equal(rows[0].participants,'1～5年级班主任、级长');
 assert.equal(rows[1].date,'2026-11-23');assert.equal(rows[1].campus,'斗园');assert.equal(rows[1].time,'10:55');assert.equal(rows[1].timeRange,'10:55–12:25');assert.equal(rows[1].location,'五楼阶梯会议室');assert.ok(!rows[0].needsReview);
 assert.equal(rows[2].date,'2026-11-24');assert.equal(rows[2].campus,'全校');assert.equal(rows[2].title,'现场审核区2024年度课题结项材料');
});
