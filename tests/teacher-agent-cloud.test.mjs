import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { makeServer } from '../server/app.mjs';
import { createUser } from '../server/auth.mjs';
import { clearWechatTokenCache, processDueTeacherReminders } from '../server/teacher-reminders.mjs';
import { createTeacherState, teacherAddDays, teacherToday } from '../lib/teacher.ts';
import { runTeacherAgentIngest, parseTimetableInput, summarizeTeacherHabits } from '../lib/teacher-agent-service.ts';
import { PdfExtractionError } from '../lib/teacher-pdf.ts';

const pg = new PGlite();
await pg.exec(await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8'));
const db = { query: (sql, params) => pg.query(sql, params), transaction: fn => pg.transaction(fn) };

const alice = await createUser(db, 'teacher-a@example.test', 'test-password-alice', '林老师');
const bob = await createUser(db, 'teacher-b@example.test', 'test-password-bobby', '陈老师');

const tomorrow = teacherAddDays(teacherToday(), 1);
const dayAfter = teacherAddDays(teacherToday(), 2);

let agentIngestCalls = 0;
let agentRefineLlmCalls = 0;
let timetableCalls = 0;
let habitSummarizeCalls = 0;

const fakeEnv = {
  APP_ORIGIN: 'https://planner.example.test',
  WECHAT_APP_ID: 'wx1234567890abcdef',
  WECHAT_APP_SECRET: 'test-wechat-secret',
  BOYU_API_KEY: 'test-key-not-real',
  BOYU_API_BASE: 'https://llm.example.invalid/v1/',
  BOYU_TEACHER_MODEL: 'test-text-model',
  BOYU_VLM_MODEL: 'test-vlm-model',
};

const server = await makeServer({
  db,
  env: fakeEnv,
  invokeTeacherAgentIngest: async ({ inputType, text, profile, observe }) => {
    agentIngestCalls++;
    observe?.({ providerCalled: true, promptTokens: 120, completionTokens: 80, totalTokens: 200 });
    return {
      inputType,
      normalizedText: text || '（图片通知）',
      summary: `已为${profile.roleTags.join('/') || '教师'}提取家长会与筹备任务，已忽略无关年级通知。`,
      drafts: [
        {
          tempId: 'd1',
          title: '召开初二（3）班家长会',
          date: tomorrow,
          time: '15:00',
          priority: 'high',
          category: 'meeting',
          status: 'pending',
          remind: true,
          remindBefore: 30,
          notes: '地点：初二3班教室；开始时间',
          durationMinutes: 60,
          location: '初二3班教室',
          isLocked: true,
          conflicts: [],
          needsReview: false,
        },
        {
          tempId: 'd2',
          title: '准备家长会 PPT 与学生情况表',
          date: tomorrow,
          time: '10:00',
          priority: 'medium',
          category: 'material',
          status: 'pending',
          remind: true,
          remindBefore: 30,
          notes: '提前准备发言要点',
          durationMinutes: 45,
          reason: '安排在上午空课',
          linkedToTempId: 'd1',
          isLocked: false,
          conflicts: [],
          needsReview: false,
        },
      ],
      questions: [
        {
          id: 'q1',
          prompt: '家长会是否需要提前 1 小时提醒？',
          targetTempId: 'd1',
          options: [
            { label: '提前 60 分钟提醒', action: 'set_remind:60' },
            { label: '保持默认', action: 'keep' },
          ],
        },
      ],
      freeSlots: [],
      model: 'test-text-model',
      llmCalled: true,
    };
  },
  invokeTeacherAgentRefine: async params => {
    // Delegate deterministic path to the real implementation to prove zero LLM invocation!
    if (params.action && !params.userMessage) {
      const { runTeacherAgentRefine } = await import('../lib/teacher-agent-service.ts');
      return runTeacherAgentRefine(params);
    }
    agentRefineLlmCalls++;
    params.observe?.({ providerCalled: true, promptTokens: 60, completionTokens: 40, totalTokens: 100 });
    return {
      summary: '已按要求把筹备任务改到后天下午',
      drafts: params.session.drafts.map(d =>
        d.tempId === 'd2' ? { ...d, date: dayAfter, time: '14:30' } : d,
      ),
      questions: params.session.questions,
      model: 'test-text-model',
      llmCalled: true,
    };
  },
  invokeTimetableParse: async ({ observe }) => {
    timetableCalls++;
    observe?.({ providerCalled: true, promptTokens: 50, completionTokens: 30, totalTokens: 80 });
    return {
      slots: [{ id: 'tt-parsed-1', weekday: 1, startTime: '08:00', endTime: '08:45', title: '初二数学', location: '302' }],
      model: 'test-text-model',
      source: 'text',
    };
  },
  invokeSummarizeHabits: async ({ feedbackRows, observe }) => {
    habitSummarizeCalls++;
    observe?.({ providerCalled: true, promptTokens: 40, completionTokens: 20, totalTokens: 60 });
    return {
      habitSummary: `已总结 ${feedbackRows.length} 条偏好：家长会习惯提前 60 分钟提醒，筹备优先安排下午。`,
      llmCalled: true,
      model: 'test-text-model',
    };
  },
});

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

async function call(path, { method = 'GET', cookie, body } = {}) {
  return fetch(origin + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function login(email, password) {
  const res = await call('/api/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie').split(';')[0];
}

const aliceCookie = await login(alice.email, 'test-password-alice');
const bobCookie = await login(bob.email, 'test-password-bobby');

test.after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await pg.close();
});

test('teacher_workspaces supports optimistic locking and syncs pending reminders', async () => {
  // Initial unsaved workspace returns revision 0 and state null
  const initial = await (await call('/api/teacher/state', { cookie: aliceCookie })).json();
  assert.deepEqual(initial, { revision: 0, state: null, updatedAt: null });

  const state = createTeacherState(false);
  state.items.push({
    id: 'ws-item-1',
    title: '教研组周会',
    date: tomorrow,
    time: '14:00',
    priority: 'high',
    category: 'meeting',
    status: 'pending',
    remind: true,
    remindBefore: 30,
    notes: '地点：综合楼201',
    createdAt: new Date().toISOString(),
  });

  // First concurrent save with revision 0 succeeds once and conflicts once
  const saves = await Promise.all([
    call('/api/teacher/state', { cookie: aliceCookie, method: 'PUT', body: { revision: 0, state } }),
    call('/api/teacher/state', { cookie: aliceCookie, method: 'PUT', body: { revision: 0, state } }),
  ]);
  assert.deepEqual(saves.map(r => r.status).sort(), [200, 409]);

  // Verify revision incremented and reminder job created
  const saved = await (await call('/api/teacher/state', { cookie: aliceCookie })).json();
  assert.equal(saved.revision, 1);
  assert.equal(saved.state.items.length, 1);

  const reminders = await (await call('/api/teacher/reminders', { cookie: aliceCookie })).json();
  assert.equal(reminders.reminders.length, 1);
  assert.equal(reminders.reminders[0].title, '教研组周会');
  assert.equal(reminders.reminders[0].location, '综合楼201');
  assert.equal(reminders.reminders[0].status, 'pending');

  // Completing the item cancels the pending reminder
  const updatedState = { ...saved.state, items: [{ ...saved.state.items[0], status: 'done', completedAt: new Date().toISOString() }] };
  const secondSave = await call('/api/teacher/state', { cookie: aliceCookie, method: 'PUT', body: { revision: 1, state: updatedState } });
  assert.equal(secondSave.status, 200);
  const afterDone = await (await call('/api/teacher/reminders', { cookie: aliceCookie })).json();
  assert.equal(afterDone.reminders.length, 0);

  // Stale revision fails with 409
  const conflict = await call('/api/teacher/state', { cookie: aliceCookie, method: 'PUT', body: { revision: 1, state: updatedState } });
  assert.equal(conflict.status, 409);

  // Isolated by authenticated user
  const bobState = await (await call('/api/teacher/state', { cookie: bobCookie })).json();
  assert.equal(bobState.revision, 0);
  assert.equal(bobState.state, null);
});

test('teacher_profiles read/write and timetable parse endpoint work with defaults and validation', async () => {
  const def = await (await call('/api/teacher/profile', { cookie: aliceCookie })).json();
  assert.deepEqual(def.roleTags, []);
  assert.equal(def.preferences.workStart, '07:50');
  assert.equal(def.preferences.defaultRemindBefore, 30);

  const invalid = await call('/api/teacher/profile', {
    cookie: aliceCookie,
    method: 'PUT',
    body: {
      roleTags: ['班主任'],
      fixedTimetable: [{ id: 'bad', weekday: 1, startTime: '10:00', endTime: '09:00', title: '反向时间' }],
    },
  });
  assert.equal(invalid.status, 400);

  const saved = await call('/api/teacher/profile', {
    cookie: aliceCookie,
    method: 'PUT',
    body: {
      roleTags: ['班主任', '初二', '数学'],
      fixedTimetable: [{ id: 'tt-1', weekday: 1, startTime: '08:00', endTime: '08:45', title: '初二数学', location: '302' }],
      preferences: { workStart: '07:45', workEnd: '17:50', lunchStart: '12:00', lunchEnd: '13:30', preferredPrepSlots: ['morning'], defaultRemindBefore: 30, bufferMinutes: 10 },
      habitSummary: '习惯上午空课备课',
    },
  });
  assert.equal(saved.status, 200);
  const profile = await saved.json();
  assert.deepEqual(profile.roleTags, ['班主任', '初二', '数学']);
  assert.equal(profile.fixedTimetable.length, 1);

  const parsedTimetable = await call('/api/teacher/timetable/parse', {
    cookie: aliceCookie,
    method: 'POST',
    body: { text: '周一第一节 08:00-08:45 初二数学 302' },
  });
  assert.equal(parsedTimetable.status, 200);
  const parsedBody = await parsedTimetable.json();
  assert.equal(parsedBody.slots.length, 1);
  assert.equal(timetableCalls, 1);
});

test('full agent flow: ingest -> deterministic refine (0 quota) -> NL refine (1 quota) -> confirm (workspace + reminders + habit feedback)', async () => {
  const beforeQuota = (await (await call('/api/access', { cookie: bobCookie })).json()).dailyUsed;

  // 1. Ingest (uses 1 AI quota)
  const ingestRes = await call('/api/teacher/agent/ingest', {
    cookie: bobCookie,
    method: 'POST',
    body: { inputType: 'text', text: '明天下午3点初二3班召开家长会；高三年级模考另行通知。' },
  });
  assert.equal(ingestRes.status, 200);
  const ingestData = await ingestRes.json();
  assert.equal(agentIngestCalls, 1);
  const sessionId = ingestData.session.id;
  assert.equal(ingestData.session.status, 'clarifying');
  assert.equal(ingestData.session.drafts.length, 2);

  const afterIngestQuota = (await (await call('/api/access', { cookie: bobCookie })).json()).dailyUsed;
  assert.equal(afterIngestQuota, beforeQuota + 1);

  // 2. Deterministic refine (MUST NOT call LLM or consume AI quota!)
  const detRes = await call('/api/teacher/agent/refine', {
    cookie: bobCookie,
    method: 'POST',
    body: { sessionId, action: 'set_remind:60', targetTempId: 'd1', questionId: 'q1' },
  });
  assert.equal(detRes.status, 200);
  const detData = await detRes.json();
  assert.equal(detData.llmCalled, false);
  assert.equal(detData.model, null);
  assert.equal(agentRefineLlmCalls, 0);
  assert.equal(detData.session.drafts.find(d => d.tempId === 'd1').remindBefore, 60);
  assert.equal(detData.session.questions[0].resolved, true);

  const afterDetQuota = (await (await call('/api/access', { cookie: bobCookie })).json()).dailyUsed;
  assert.equal(afterDetQuota, afterIngestQuota);

  // 3. Natural language refine (MUST call LLM and consume 1 AI quota!)
  const nlRes = await call('/api/teacher/agent/refine', {
    cookie: bobCookie,
    method: 'POST',
    body: { sessionId, userMessage: '把筹备任务改到后天下午两点半' },
  });
  assert.equal(nlRes.status, 200);
  const nlData = await nlRes.json();
  assert.equal(nlData.llmCalled, true);
  assert.equal(agentRefineLlmCalls, 1);
  assert.equal(nlData.session.drafts.find(d => d.tempId === 'd2').date, dayAfter);
  assert.equal(nlData.session.drafts.find(d => d.tempId === 'd2').time, '14:30');

  const afterNlQuota = (await (await call('/api/access', { cookie: bobCookie })).json()).dailyUsed;
  assert.equal(afterNlQuota, afterIngestQuota + 1);

  // 4. Confirm session -> writes workspace, generates reminder jobs, records habit feedback
  const confirmRes = await call('/api/teacher/agent/confirm', {
    cookie: bobCookie,
    method: 'POST',
    body: { sessionId, drafts: nlData.session.drafts },
  });
  assert.equal(confirmRes.status, 200);
  const confirmData = await confirmRes.json();
  assert.equal(confirmData.revision, 1);
  assert.equal(confirmData.addedItems.length, 2);
  assert.equal(confirmData.reminderCount, 2);
  assert.equal(confirmData.feedbackCount, 2); // d1 changed remindBefore 30->60, d2 changed date/time

  // Confirming again fails with 409
  const duplicateConfirm = await call('/api/teacher/agent/confirm', {
    cookie: bobCookie,
    method: 'POST',
    body: { sessionId, drafts: nlData.session.drafts },
  });
  assert.equal(duplicateConfirm.status, 409);

  // Verify DB persistence across tables
  const ws = await (await call('/api/teacher/state', { cookie: bobCookie })).json();
  assert.equal(ws.state.items.length, 2);
  const reminders = await (await call('/api/teacher/reminders', { cookie: bobCookie })).json();
  assert.equal(reminders.reminders.length, 2);
  const feedbackRows = (await db.query('SELECT event_category, ai_suggested, user_final FROM teacher_habit_feedback WHERE user_id=$1 ORDER BY id', [bob.id])).rows;
  assert.equal(feedbackRows.length, 2);
  assert.equal(feedbackRows[0].ai_suggested.remindBefore, 30);
  assert.equal(feedbackRows[0].user_final.remindBefore, 60);

  // 5. Refresh habits (uses 1 quota, marks feedback processed)
  const beforeHabitQuota = (await (await call('/api/access', { cookie: bobCookie })).json()).dailyUsed;
  const habitRes = await call('/api/teacher/profile/refresh-habits', { cookie: bobCookie, method: 'POST', body: {} });
  assert.equal(habitRes.status, 200);
  const habitData = await habitRes.json();
  assert.equal(habitData.updated, true);
  assert.equal(habitData.processedCount, 2);
  assert.equal(habitSummarizeCalls, 1);
  assert.match(habitData.habitSummary, /提前 60 分钟提醒/);
  const afterHabitQuota = (await (await call('/api/access', { cookie: bobCookie })).json()).dailyUsed;
  assert.equal(afterHabitQuota, beforeHabitQuota + 1);

  // 6. Refresh habits again with zero unprocessed rows -> 0 LLM call, 0 quota
  const noopHabitRes = await call('/api/teacher/profile/refresh-habits', { cookie: bobCookie, method: 'POST', body: {} });
  assert.equal(noopHabitRes.status, 200);
  const noopHabitData = await noopHabitRes.json();
  assert.equal(noopHabitData.updated, false);
  assert.equal(noopHabitData.processedCount, 0);
  assert.equal(habitSummarizeCalls, 1);
  assert.equal((await (await call('/api/access', { cookie: bobCookie })).json()).dailyUsed, afterHabitQuota);
});

test('processDueTeacherReminders skips safely without template ID, sends with token cache, and retries/fails cleanly', async () => {
  clearWechatTokenCache();

  // Bind WeChat identity for alice
  await db.query(
    'INSERT INTO shixu_wechat_identities(app_id, open_id, user_id) VALUES($1, $2, $3) ON CONFLICT DO NOTHING',
    [fakeEnv.WECHAT_APP_ID, 'openid-alice-test', alice.id],
  );

  // Insert one due reminder job
  const jobId = (await db.query(
    `INSERT INTO teacher_reminder_jobs(user_id, item_id, title, event_time_text, location, trigger_at, status)
     VALUES($1, 'rem-1', '安全演练提醒', '2026-12-30 14:00', '操场', now() - interval '1 minute', 'pending')
     RETURNING id`,
    [alice.id],
  )).rows[0].id;

  // Without WECHAT_SUBSCRIBE_TEMPLATE_ID -> safe skip, zero network calls
  let fetchCalls = 0;
  const skipped = await processDueTeacherReminders(db, { WECHAT_APP_ID: fakeEnv.WECHAT_APP_ID, WECHAT_APP_SECRET: fakeEnv.WECHAT_APP_SECRET }, async () => {
    fetchCalls++;
    throw new Error('should_not_be_called');
  });
  assert.equal(skipped.skipped, true);
  assert.equal(fetchCalls, 0);

  // With template ID -> fetches token once, sends message, marks sent
  const pushEnv = { ...fakeEnv, WECHAT_SUBSCRIBE_TEMPLATE_ID: 'tpl-test-123' };
  const sentUrls = [];
  const sentRes = await processDueTeacherReminders(db, pushEnv, async url => {
    const u = String(url);
    sentUrls.push(u);
    if (u.includes('/cgi-bin/token')) {
      return Response.json({ access_token: 'wx-access-tok-1', expires_in: 7200 });
    }
    return Response.json({ errcode: 0, errmsg: 'ok' });
  });
  assert.equal(sentRes.claimed, 1);
  assert.equal(sentRes.sent, 1);
  assert.equal(sentUrls.length, 2);
  assert.equal((await db.query('SELECT status FROM teacher_reminder_jobs WHERE id=$1', [jobId])).rows[0].status, 'sent');

  // Failing job retries up to 3 attempts (retry_count > 2 => failed), reusing cached token
  const failJobId = (await db.query(
    `INSERT INTO teacher_reminder_jobs(user_id, item_id, title, event_time_text, location, trigger_at, status)
     VALUES($1, 'rem-2', '失败重试测试', '2026-12-30 15:00', '会议室', now() - interval '1 minute', 'pending')
     RETURNING id`,
    [alice.id],
  )).rows[0].id;

  let tokenFetchCount = 0;
  const failingFetch = async url => {
    if (String(url).includes('/cgi-bin/token')) {
      tokenFetchCount++;
      return Response.json({ access_token: 'wx-access-tok-2', expires_in: 7200 });
    }
    return Response.json({ errcode: 43101, errmsg: 'user refuse to accept the msg' });
  };

  for (const expected of [{ status: 'pending', retry: 1 }, { status: 'pending', retry: 2 }, { status: 'failed', retry: 3 }]) {
    await processDueTeacherReminders(db, pushEnv, failingFetch);
    const row = (await db.query('SELECT status, retry_count, last_error FROM teacher_reminder_jobs WHERE id=$1', [failJobId])).rows[0];
    assert.equal(row.status, expected.status);
    assert.equal(row.retry_count, expected.retry);
    assert.match(row.last_error, /43101/);
  }
  assert.equal(tokenFetchCount, 0); // reused cached token from earlier send!
});

test('teacher-agent-service handles image single-call, scanned PDF error, timetable parse and habit summary', async () => {
  // Scanned PDF error translates cleanly
  await assert.rejects(
    () => runTeacherAgentIngest({
      inputType: 'pdf',
      pdfBase64: 'data:application/pdf;base64,' + Buffer.from('%PDF-empty').toString('base64'),
      env: fakeEnv,
      extractPdf: async () => { throw new PdfExtractionError('PDF 第 1 页没有可用文字层，可能是扫描件。请将页面保存为图片后使用 VLM 整理', 422); },
    }),
    err => err.status === 422 && /截图/.test(err.message),
  );

  // Image ingest calls VLM once and attaches conflict detection
  let vlmCalls = 0;
  let capturedUsage;
  const imageResult = await runTeacherAgentIngest({
    inputType: 'image',
    imageDataUrl: 'data:image/png;base64,' + Buffer.from('fake-png-bytes').toString('base64'),
    profile: { roleTags: ['数学'], fixedTimetable: [{ id: 'tt-1', weekday: 1, startTime: '08:00', endTime: '08:45', title: '数学课' }] },
    today: '2026-12-28',
    env: fakeEnv,
    observe: u => { capturedUsage = u; },
    fetchImpl: async (_url, init) => {
      vlmCalls++;
      const payload = JSON.parse(String(init.body));
      assert.equal(payload.model, 'test-vlm-model');
      return Response.json({
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, prompt_tokens_details: { image_tokens: 80 } },
        choices: [{
          message: {
            content: JSON.stringify({
              normalizedText: '周一上午8:30教学检查',
              summary: '提取到教学检查',
              drafts: [{ tempId: 'd1', title: '教学检查', date: '2026-12-28', time: '08:30', priority: 'high', category: 'daily', remind: true, notes: '' }],
              questions: [],
            }),
          },
        }],
      });
    },
  });
  assert.equal(vlmCalls, 1);
  assert.equal(imageResult.normalizedText, '周一上午8:30教学检查');
  assert.equal(imageResult.drafts[0].conflicts.length, 1);
  assert.equal(capturedUsage.imageTokens, 80);

  // Timetable parsing skips invalid rows and keeps valid slots
  const tt = await parseTimetableInput({
    text: '周一 08:00-08:45 数学',
    env: fakeEnv,
    fetchImpl: async () => Response.json({
      choices: [{
        message: {
          content: JSON.stringify({
            slots: [
              { weekday: 1, startTime: '10:00', endTime: '09:00', title: '坏数据' },
              { weekday: 1, startTime: '08:00', endTime: '08:45', title: '初二数学', location: '302' },
            ],
          }),
        },
      }],
    }),
  });
  assert.equal(tt.slots.length, 1);
  assert.equal(tt.slots[0].title, '初二数学');

  // Habit summary respects <= 600 chars cap
  const habits = await summarizeTeacherHabits({
    currentSummary: '偏好下午备课',
    feedbackRows: [{ eventCategory: 'meeting', aiSuggested: { remindBefore: 30 }, userFinal: { remindBefore: 60 } }],
    env: fakeEnv,
    fetchImpl: async () => Response.json({
      choices: [{ message: { content: JSON.stringify({ habitSummary: '喜'.repeat(700) }) } }],
    }),
  });
  assert.equal(habits.llmCalled, true);
  assert.equal(habits.habitSummary.length, 600);
});
