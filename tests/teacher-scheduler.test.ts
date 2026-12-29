import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDeterministicAction,
  computeFreeSlots,
  computeReminderTriggerAt,
  detectScheduleConflicts,
  shanghaiWeekday,
} from '../lib/teacher-scheduler.ts';
import type { AgentDraftItem, AgentQuestion, TimetableSlot } from '../lib/teacher-scheduler.ts';

// 2026-12-28 is Monday (weekday = 1)
const MONDAY = '2026-12-28';
const TUESDAY = '2026-12-29';

const timetable: TimetableSlot[] = [
  { id: 'tt-1', weekday: 1, startTime: '08:00', endTime: '08:45', title: '初二数学（1班）', location: '教学楼301' },
  { id: 'tt-2', weekday: 1, startTime: '09:00', endTime: '09:45', title: '初二数学（2班）' },
  { id: 'tt-3', weekday: 1, startTime: '14:00', endTime: '15:30', title: '数学教研组活动' },
  { id: 'tt-4', weekday: 2, startTime: '10:00', endTime: '10:45', title: '初二数学（1班）' },
];

test('computeFreeSlots deducts lunch, fixed timetable, timed items and filters short gaps', () => {
  assert.equal(shanghaiWeekday(MONDAY), 1);
  assert.equal(shanghaiWeekday(TUESDAY), 2);

  const slots = computeFreeSlots({
    timetable,
    existingItems: [
      { id: 'w1', title: '年级例会', date: MONDAY, time: '10:00', status: 'pending' }, // 10:00-10:45 + 10m buffer = 10:55
      { id: 'w2', title: '已完成任务', date: MONDAY, time: '11:00', status: 'done' }, // ignored
    ],
    preferences: {
      workStart: '07:50',
      workEnd: '17:50',
      lunchStart: '12:00',
      lunchEnd: '13:30',
      preferredPrepSlots: ['afternoon', 'morning'],
      defaultRemindBefore: 30,
      bufferMinutes: 10,
    },
    startDate: MONDAY,
    days: 2,
  });

  const mondaySlots = slots.filter(s => s.date === MONDAY);
  // Gaps on Monday:
  // 07:50-08:00 (10m, filtered)
  // 08:45-09:00 (15m, filtered)
  // 09:45-10:00 (15m, filtered)
  // 10:55-12:00 (65m, morning)
  // 13:30-14:00 (30m, afternoon)
  // 15:30-17:50 (140m, afternoon)
  assert.deepEqual(
    mondaySlots.map(s => ({ start: s.startTime, end: s.endTime, minutes: s.minutes, period: s.period, label: s.label })),
    [
      { start: '10:55', end: '12:00', minutes: 65, period: 'morning', label: '上午空课' },
      { start: '13:30', end: '14:00', minutes: 30, period: 'afternoon', label: '下午空课' },
      { start: '15:30', end: '17:50', minutes: 140, period: 'afternoon', label: '下午空课' },
    ],
  );

  // Tuesday has only one class 10:00-10:45 plus lunch 12:00-13:30
  const tuesdaySlots = slots.filter(s => s.date === TUESDAY);
  assert.equal(tuesdaySlots.length, 3);
  assert.equal(tuesdaySlots[0].startTime, '07:50');
  assert.equal(tuesdaySlots[0].endTime, '10:00');
  assert.equal(tuesdaySlots[1].startTime, '10:45');
  assert.equal(tuesdaySlots[1].endTime, '12:00');
  assert.equal(tuesdaySlots[2].startTime, '13:30');
  assert.equal(tuesdaySlots[2].endTime, '17:50');
});

test('computeFreeSlots labels late afternoon intervals as after_school', () => {
  const slots = computeFreeSlots({
    timetable: [{ id: 'tt-late', weekday: 1, startTime: '13:30', endTime: '16:40', title: '公开课观摩' }],
    existingItems: [],
    startDate: MONDAY,
    days: 1,
  });
  const afterSchool = slots.find(s => s.period === 'after_school');
  assert.ok(afterSchool);
  assert.equal(afterSchool.startTime, '16:40');
  assert.equal(afterSchool.endTime, '17:50');
  assert.equal(afterSchool.label, '放学后');
});

test('detectScheduleConflicts flags overlaps with fixed classes and active work items', () => {
  const conflicts = detectScheduleConflicts({
    draft: {
      tempId: 'd1',
      date: MONDAY,
      time: '08:30',
      durationMinutes: 45, // 08:30-09:15 overlaps tt-1 (08:00-08:45) and tt-2 (09:00-09:45)
      status: 'pending',
    },
    timetable,
    existingItems: [
      { id: 'w-overlap', title: '家长电话沟通', date: MONDAY, time: '09:00', status: 'pending' },
      { id: 'w-done', title: '已完成沟通', date: MONDAY, time: '08:30', status: 'done' },
      { id: 'w-far', title: '下午检查', date: MONDAY, time: '16:00', status: 'pending' },
    ],
  });
  assert.equal(conflicts.length, 3);
  assert.equal(conflicts.filter(c => c.kind === 'timetable').length, 2);
  assert.equal(conflicts.filter(c => c.kind === 'work_item').length, 1);
  assert.match(conflicts[0].message, /初二数学（1班）/);
  assert.match(conflicts[2].message, /家长电话沟通/);

  // No date or cancelled draft yields no conflict
  assert.deepEqual(detectScheduleConflicts({ draft: { date: '', time: '', status: 'pending' }, timetable }), []);
  assert.deepEqual(detectScheduleConflicts({ draft: { date: MONDAY, time: '08:30', status: 'cancelled' }, timetable }), []);
});

test('computeReminderTriggerAt uses Asia/Shanghai time and skips disabled or past reminders', () => {
  const now = Date.parse('2026-12-28T08:00:00+08:00');
  const trigger = computeReminderTriggerAt(
    { date: '2026-12-28', time: '14:30', remind: true, remindBefore: 30, status: 'pending' },
    now,
  );
  assert.equal(trigger?.toISOString(), new Date('2026-12-28T14:00:00+08:00').toISOString());

  // Empty clock defaults to 08:00 Asia/Shanghai
  const nextDayTrigger = computeReminderTriggerAt(
    { date: '2026-12-29', time: '', remind: true, remindBefore: 60, status: 'pending' },
    now,
  );
  assert.equal(nextDayTrigger?.toISOString(), new Date('2026-12-29T07:00:00+08:00').toISOString());

  // Disabled, done, cancelled, or expired returns null
  assert.equal(computeReminderTriggerAt({ date: '2026-12-28', time: '14:30', remind: false, remindBefore: 30, status: 'pending' }, now), null);
  assert.equal(computeReminderTriggerAt({ date: '2026-12-28', time: '14:30', remind: true, remindBefore: 30, status: 'done' }, now), null);
  assert.equal(computeReminderTriggerAt({ date: '2026-12-28', time: '14:30', remind: true, remindBefore: 30, status: 'cancelled' }, now), null);
  assert.equal(computeReminderTriggerAt({ date: '2026-12-28', time: '08:15', remind: true, remindBefore: 30, status: 'pending' }, now), null);
});

test('applyDeterministicAction supports keep, set_remind, move_slot, set_duration and remove_draft', () => {
  const initialDrafts: AgentDraftItem[] = [
    {
      tempId: 'd1',
      title: '家长会筹备',
      date: MONDAY,
      time: '08:30',
      priority: 'high',
      category: 'meeting',
      status: 'pending',
      remind: true,
      remindBefore: 30,
      notes: '准备 PPT',
      durationMinutes: 45,
      needsReview: true,
    },
    {
      tempId: 'd2',
      title: '提交安全报表',
      date: TUESDAY,
      time: '16:00',
      priority: 'medium',
      category: 'material',
      status: 'pending',
      remind: true,
      remindBefore: 30,
      notes: '',
    },
  ];
  const initialQuestions: AgentQuestion[] = [
    {
      id: 'q1',
      prompt: '筹备时间与数学课冲突，是否调整？',
      targetTempId: 'd1',
      options: [
        { label: '移到下午空课', action: `move_slot:${MONDAY}T15:40` },
        { label: '保留不变', action: 'keep' },
      ],
    },
    {
      id: 'q2',
      prompt: '安全报表是否删除？',
      targetTempId: 'd2',
      options: [{ label: '删除', action: 'remove_draft:d2' }],
    },
  ];

  // keep
  const kept = applyDeterministicAction({ drafts: initialDrafts, questions: initialQuestions, action: 'keep', questionId: 'q1' });
  assert.equal(kept.applied, true);
  assert.equal(kept.questions[0].resolved, true);
  assert.equal(kept.questions[0].selectedAction, 'keep');

  // move_slot recomputes conflicts (15:40 on Monday is free!)
  const moved = applyDeterministicAction({
    drafts: initialDrafts,
    questions: initialQuestions,
    action: `move_slot:${MONDAY}T15:40`,
    targetTempId: 'd1',
    questionId: 'q1',
    timetable,
  });
  assert.equal(moved.applied, true);
  assert.equal(moved.drafts[0].date, MONDAY);
  assert.equal(moved.drafts[0].time, '15:40');
  assert.equal(moved.drafts[0].needsReview, false);
  assert.equal(moved.drafts[0].conflicts?.length, 0);

  // set_remind numeric and off
  const reminded = applyDeterministicAction({ drafts: moved.drafts, questions: moved.questions, action: 'set_remind:120', targetTempId: 'd1' });
  assert.equal(reminded.applied, true);
  assert.equal(reminded.drafts[0].remind, true);
  assert.equal(reminded.drafts[0].remindBefore, 120);

  const muted = applyDeterministicAction({ drafts: reminded.drafts, questions: reminded.questions, action: 'set_remind:off', targetTempId: 'd1' });
  assert.equal(muted.applied, true);
  assert.equal(muted.drafts[0].remind, false);

  // set_duration triggers conflict recomputation
  const resized = applyDeterministicAction({
    drafts: initialDrafts,
    questions: initialQuestions,
    action: 'set_duration:90',
    targetTempId: 'd1',
    timetable,
  });
  assert.equal(resized.applied, true);
  assert.equal(resized.drafts[0].durationMinutes, 90);
  assert.ok((resized.drafts[0].conflicts?.length ?? 0) >= 2);

  // remove_draft cleans up associated question
  const removed = applyDeterministicAction({ drafts: initialDrafts, questions: initialQuestions, action: 'remove_draft:d2' });
  assert.equal(removed.applied, true);
  assert.equal(removed.drafts.length, 1);
  assert.equal(removed.drafts[0].tempId, 'd1');
  assert.equal(removed.questions.length, 1);
  assert.equal(removed.questions[0].id, 'q1');

  // Invalid action rejected cleanly
  const bad = applyDeterministicAction({ drafts: initialDrafts, questions: initialQuestions, action: 'move_slot:2026-02-30T10:00', targetTempId: 'd1' });
  assert.equal(bad.applied, false);
  assert.ok(bad.error);
});
