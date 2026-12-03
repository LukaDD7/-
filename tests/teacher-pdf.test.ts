import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPdfText, layoutPdfTextItems, PdfExtractionError } from '../lib/teacher-pdf.ts';
import { teacherPdfResponse } from '../lib/teacher-llm-service.ts';

const item = (str: string, x: number, y: number, width = str.length * 10) => ({ str, transform: [1, 0, 0, 1, x, y], width, height: 10 });
const draft = { title: '参加班主任会议', date: '2026-11-23', time: '10:35', priority: 'medium', category: 'meeting', remind: true, notes: '开始时间10:35；地点：二楼录播室；参加人员：班主任', needsReview: false };
const env = { BOYU_API_KEY: 'unit-test-not-a-key', BOYU_API_BASE: 'https://example.invalid/v1/', BOYU_TEACHER_MODEL: 'cheap-text-model' };
const pdfRequest = () => new Request('http://localhost:5173/api/teacher/parse-pdf', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pdf: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.7\nfixture').toString('base64'), baseDate: '2026-11-23' }) });

test('ZB-PDF-001 layout extraction preserves rows and explicit column boundaries', () => {
  const text = layoutPdfTextItems([
    item('11 月 23 日', 0, 90), item('禾园 10:35', 60, 100), item('二楼录播室', 210, 100), item('班主任会议', 390, 100),
    item('星期一', 0, 70), item('斗园 10:55-12:25', 60, 80), item('班主任工作会议', 390, 80),
  ]);
  assert.match(text, /禾园 10:35 \| 二楼录播室 \| 班主任会议/);
  assert.ok(text.indexOf('禾园') < text.indexOf('11 月 23 日'));
  assert.match(text, /斗园 10:55-12:25 \| 班主任工作会议/);
});

test('ZB-PDF-002 non-PDF data fails before document parsing', async () => {
  await assert.rejects(extractPdfText(new TextEncoder().encode('not-a-pdf')), (error: any) => error instanceof PdfExtractionError && error.status === 400);
});

test('ZB-PDF-003 PDF uses extraction plus one text-model call and retains page metadata', async () => {
  const original = globalThis.fetch;
  let sent: any, calls = 0, usage: any;
  globalThis.fetch = async (_url, init) => {
    calls++;
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ usage: { prompt_tokens: 500, completion_tokens: 100, total_tokens: 600 }, choices: [{ message: { content: JSON.stringify({ items: [draft] }) } }] }));
  };
  try {
    const extract = async () => ({ text: '11 月 23 日 | 禾园 10:35 | 二楼录播室 | 班主任会议', pageCount: 2, characterCount: 48 });
    const response = await teacherPdfResponse(pdfRequest(), env, event => { usage = event; }, extract);
    assert.equal(response.status, 200);
    assert.equal(calls, 1);
    assert.equal(typeof sent.messages[1].content, 'string');
    assert.match(sent.messages[1].content, /二楼录播室/);
    assert.match(sent.messages[0].content, /合并单元格/);
    assert.equal(sent.model, 'cheap-text-model');
    assert.equal(usage.totalTokens, 600);
    const data = await response.json() as any;
    assert.deepEqual(data.drafts, [draft]);
    assert.equal(data.tableReview, false);
    assert.equal(data.pageCount, 2);
    assert.equal(data.characterCount, 48);
  } finally { globalThis.fetch = original; }
});

test('ZB-PDF-004 missing text layer never silently invokes the model', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({}); };
  try {
    const extract = async () => { throw new PdfExtractionError('第 2 页没有文字层，请转图片', 422); };
    const response = await teacherPdfResponse(pdfRequest(), env, undefined, extract);
    assert.equal(response.status, 422);
    assert.match((await response.json() as any).error, /转图片/);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});


test('ZB-PDF-009 multi-date table drafts stay explicitly reviewable', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items: [draft] }) } }] }));
  try {
    const extract = async () => ({ text: '11 月 25 日 | 新教师研讨\n11 月 26 日 | 小学数学课堂展示', pageCount: 1, characterCount: 55 });
    const response = await teacherPdfResponse(pdfRequest(), env, undefined, extract);
    const data = await response.json() as any;
    assert.equal(response.status, 200);
    assert.equal(data.tableReview, true);
    assert.equal(data.drafts[0].needsReview, true);
  } finally { globalThis.fetch = original; }
});
