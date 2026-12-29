import { z } from 'zod';
import { isTeacherDate, teacherAddDays, teacherToday } from './teacher.ts';
import type { WorkItem } from './teacher.ts';

const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_ITEM_DURATION_MINUTES = 45;
const MIN_FREE_SLOT_MINUTES = 20;

export const dayOrEmptySchema = z.string().regex(DATE_PATTERN).or(z.literal('')).refine(
  value => value === '' || isTeacherDate(value),
  '无效日期',
);
export const timeOrEmptySchema = z.string().regex(TIME_PATTERN).or(z.literal(''));
export const strictTimeSchema = z.string().regex(TIME_PATTERN, '时间格式须为 HH:MM');

export function timeToMinutes(value: string): number {
  if (!TIME_PATTERN.test(value)) return NaN;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}

export function minutesToTime(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const hours = Math.floor(clamped / 60);
  const minutes = clamped % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** ISO weekday in Asia/Shanghai calendar date: Monday=1 ... Sunday=7. */
export function shanghaiWeekday(date: string): number {
  if (!isTeacherDate(date)) return 0;
  const utcDay = new Date(`${date}T00:00:00Z`).getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
}

export function weekdayLabel(weekday: number): string {
  return ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'][weekday] || '';
}

export function formatEventTimeText(item: Pick<WorkItem, 'date' | 'time'>): string {
  if (!item.date) return '待定';
  return item.time ? `${item.date} ${item.time}` : `${item.date} 全天`;
}

export const TimetableSlotSchema = z.object({
  id: z.string().trim().min(1).max(200),
  weekday: z.number().int().min(1).max(7),
  startTime: strictTimeSchema,
  endTime: strictTimeSchema,
  title: z.string().trim().min(1).max(200),
  location: z.string().trim().max(200).optional(),
}).refine(slot => timeToMinutes(slot.endTime) > timeToMinutes(slot.startTime), {
  message: '结束时间必须晚于开始时间',
  path: ['endTime'],
});

export type TimetableSlot = z.infer<typeof TimetableSlotSchema>;

export const PrepSlotPeriodSchema = z.enum(['morning', 'afternoon', 'after_school']);
export type PrepSlotPeriod = z.infer<typeof PrepSlotPeriodSchema>;

export const TeacherPreferencesSchema = z.object({
  workStart: strictTimeSchema.default('07:50'),
  workEnd: strictTimeSchema.default('17:50'),
  lunchStart: strictTimeSchema.default('12:00'),
  lunchEnd: strictTimeSchema.default('13:30'),
  preferredPrepSlots: z.array(PrepSlotPeriodSchema).max(3).default(['afternoon', 'morning']),
  defaultRemindBefore: z.number().int().min(0).max(525600).default(30),
  bufferMinutes: z.number().int().min(0).max(120).default(10),
}).refine(prefs => timeToMinutes(prefs.workEnd) > timeToMinutes(prefs.workStart), {
  message: '下班时间必须晚于上班时间',
  path: ['workEnd'],
}).refine(prefs => timeToMinutes(prefs.lunchEnd) >= timeToMinutes(prefs.lunchStart), {
  message: '午休结束时间不能早于开始时间',
  path: ['lunchEnd'],
});

export type TeacherPreferences = z.infer<typeof TeacherPreferencesSchema>;

export const DEFAULT_TEACHER_PREFERENCES: TeacherPreferences = {
  workStart: '07:50',
  workEnd: '17:50',
  lunchStart: '12:00',
  lunchEnd: '13:30',
  preferredPrepSlots: ['afternoon', 'morning'],
  defaultRemindBefore: 30,
  bufferMinutes: 10,
};

export const TeacherProfileSchema = z.object({
  roleTags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  fixedTimetable: z.array(TimetableSlotSchema).max(200).default([]),
  preferences: TeacherPreferencesSchema.default(DEFAULT_TEACHER_PREFERENCES),
  habitSummary: z.string().max(800).default(''),
});

export type TeacherProfile = z.infer<typeof TeacherProfileSchema>;

export const DEFAULT_TEACHER_PROFILE: TeacherProfile = {
  roleTags: [],
  fixedTimetable: [],
  preferences: { ...DEFAULT_TEACHER_PREFERENCES, preferredPrepSlots: [...DEFAULT_TEACHER_PREFERENCES.preferredPrepSlots] },
  habitSummary: '',
};

export const ScheduleConflictSchema = z.object({
  kind: z.enum(['timetable', 'work_item']),
  refId: z.string(),
  title: z.string(),
  date: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  message: z.string(),
});

export type ScheduleConflict = z.infer<typeof ScheduleConflictSchema>;

export type FreeSlot = {
  date: string;
  weekday: number;
  startTime: string;
  endTime: string;
  minutes: number;
  period: PrepSlotPeriod;
  label: string;
};

export const AgentDraftItemSchema = z.object({
  tempId: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(1000),
  date: dayOrEmptySchema,
  time: timeOrEmptySchema,
  endDate: dayOrEmptySchema.optional(),
  priority: z.enum(['high', 'medium', 'low']),
  category: z.enum(['daily', 'meeting', 'exam', 'activity', 'material', 'care', 'incident']),
  status: z.enum(['pending', 'progress', 'done', 'cancelled']).default('pending'),
  remind: z.boolean(),
  remindBefore: z.number().int().min(0).max(525600).default(30),
  notes: z.string().max(2000).default(''),
  durationMinutes: z.number().int().min(5).max(720).optional(),
  location: z.string().trim().max(200).optional(),
  reason: z.string().trim().max(500).optional(),
  linkedToTempId: z.string().trim().max(100).optional(),
  isLocked: z.boolean().optional(),
  conflicts: z.array(ScheduleConflictSchema).optional(),
  needsReview: z.boolean().optional(),
}).refine(item => !item.time || !!item.date, {
  message: '有具体时间时必须包含日期',
  path: ['date'],
}).refine(item => !item.endDate || (!!item.date && item.endDate >= item.date), {
  message: '结束日期不能早于开始日期',
  path: ['endDate'],
});

export type AgentDraftItem = z.infer<typeof AgentDraftItemSchema>;

export const AgentQuestionOptionSchema = z.object({
  label: z.string().trim().min(1).max(80),
  action: z.string().trim().min(1).max(200),
});

export type AgentQuestionOption = z.infer<typeof AgentQuestionOptionSchema>;

export const AgentQuestionSchema = z.object({
  id: z.string().trim().min(1).max(100),
  prompt: z.string().trim().min(1).max(300),
  targetTempId: z.string().trim().max(100).optional(),
  options: z.array(AgentQuestionOptionSchema).min(1).max(4),
  resolved: z.boolean().optional(),
  selectedAction: z.string().max(200).optional(),
});

export type AgentQuestion = z.infer<typeof AgentQuestionSchema>;

export const TeacherAgentResultSchema = z.object({
  summary: z.string().max(1000),
  drafts: z.array(AgentDraftItemSchema).max(30),
  questions: z.array(AgentQuestionSchema).max(2),
});

export type TeacherAgentResult = z.infer<typeof TeacherAgentResultSchema>;

export type SchedulableWorkItem = Pick<WorkItem, 'id' | 'title' | 'date' | 'time' | 'status'> & {
  durationMinutes?: number;
};

type Interval = { start: number; end: number };

function mergeIntervals(intervals: Interval[]): Interval[] {
  if (!intervals.length) return [];
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Interval[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const current = sorted[i];
    const last = merged[merged.length - 1];
    if (current.start <= last.end) last.end = Math.max(last.end, current.end);
    else merged.push({ ...current });
  }
  return merged;
}

function classifyFreeSlot(start: number, end: number, prefs: TeacherPreferences): { period: PrepSlotPeriod; label: string } {
  const lunchStart = timeToMinutes(prefs.lunchStart);
  const lunchEnd = timeToMinutes(prefs.lunchEnd);
  const hasLunch = Number.isFinite(lunchStart) && Number.isFinite(lunchEnd) && lunchEnd > lunchStart;
  const afterSchoolStart = 16 * 60 + 30;
  if (start >= afterSchoolStart) return { period: 'after_school', label: '放学后' };
  if (hasLunch && end <= lunchStart) return { period: 'morning', label: '上午空课' };
  if (hasLunch && start >= lunchEnd) return { period: 'afternoon', label: '下午空课' };
  if (start < 12 * 60) return { period: 'morning', label: '上午空课' };
  return { period: 'afternoon', label: '下午空课' };
}

function resolvePreferences(input?: Partial<TeacherPreferences>): TeacherPreferences {
  const merged = {
    ...DEFAULT_TEACHER_PREFERENCES,
    ...input,
    preferredPrepSlots: input?.preferredPrepSlots ?? [...DEFAULT_TEACHER_PREFERENCES.preferredPrepSlots],
  };
  const parsed = TeacherPreferencesSchema.safeParse(merged);
  return parsed.success ? parsed.data : { ...DEFAULT_TEACHER_PREFERENCES, preferredPrepSlots: [...DEFAULT_TEACHER_PREFERENCES.preferredPrepSlots] };
}

/** Compute deterministic free intervals in Asia/Shanghai after subtracting lunch, timetable, and timed tasks. */
export function computeFreeSlots(params: {
  timetable?: TimetableSlot[];
  existingItems?: SchedulableWorkItem[];
  preferences?: Partial<TeacherPreferences>;
  startDate?: string;
  days?: number;
}): FreeSlot[] {
  const prefs = resolvePreferences(params.preferences);
  const startDate = params.startDate && isTeacherDate(params.startDate) ? params.startDate : teacherToday();
  const days = Number.isInteger(params.days) ? Math.max(1, Math.min(31, params.days as number)) : 7;
  const timetable = params.timetable ?? [];
  const existingItems = params.existingItems ?? [];

  const dayStart = timeToMinutes(prefs.workStart);
  const dayEnd = timeToMinutes(prefs.workEnd);
  if (!Number.isFinite(dayStart) || !Number.isFinite(dayEnd) || dayEnd <= dayStart) return [];

  const lunchStart = timeToMinutes(prefs.lunchStart);
  const lunchEnd = timeToMinutes(prefs.lunchEnd);
  const buffer = prefs.bufferMinutes;

  const result: FreeSlot[] = [];
  for (let offset = 0; offset < days; offset++) {
    const date = teacherAddDays(startDate, offset);
    if (!date) continue;
    const weekday = shanghaiWeekday(date);
    const busy: Interval[] = [];

    if (Number.isFinite(lunchStart) && Number.isFinite(lunchEnd) && lunchEnd > lunchStart) {
      busy.push({ start: Math.max(dayStart, lunchStart), end: Math.min(dayEnd, lunchEnd) });
    }

    for (const slot of timetable) {
      if (slot.weekday !== weekday) continue;
      const start = timeToMinutes(slot.startTime);
      const end = timeToMinutes(slot.endTime);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      const clippedStart = Math.max(dayStart, start);
      const clippedEnd = Math.min(dayEnd, end);
      if (clippedEnd > clippedStart) busy.push({ start: clippedStart, end: clippedEnd });
    }

    for (const item of existingItems) {
      if (item.date !== date) continue;
      if (item.status === 'done' || item.status === 'cancelled') continue;
      if (!item.time || !TIME_PATTERN.test(item.time)) continue;
      const start = timeToMinutes(item.time);
      const duration = typeof item.durationMinutes === 'number' && Number.isFinite(item.durationMinutes) && item.durationMinutes > 0
        ? item.durationMinutes
        : DEFAULT_ITEM_DURATION_MINUTES;
      const end = start + duration + buffer;
      const clippedStart = Math.max(dayStart, start);
      const clippedEnd = Math.min(dayEnd, end);
      if (clippedEnd > clippedStart) busy.push({ start: clippedStart, end: clippedEnd });
    }

    const merged = mergeIntervals(busy.filter(interval => interval.end > interval.start));
    let cursor = dayStart;
    const pushFree = (start: number, end: number) => {
      const minutes = end - start;
      if (minutes < MIN_FREE_SLOT_MINUTES) return;
      const { period, label } = classifyFreeSlot(start, end, prefs);
      result.push({
        date,
        weekday,
        startTime: minutesToTime(start),
        endTime: minutesToTime(end),
        minutes,
        period,
        label,
      });
    };

    for (const interval of merged) {
      if (interval.start > cursor) pushFree(cursor, interval.start);
      cursor = Math.max(cursor, interval.end);
    }
    if (cursor < dayEnd) pushFree(cursor, dayEnd);
  }

  return result;
}

/** Detect overlaps between a single draft item and fixed classes or existing active work items. */
export function detectScheduleConflicts(params: {
  draft: Pick<AgentDraftItem, 'date' | 'time' | 'durationMinutes' | 'status'> & { tempId?: string };
  timetable?: TimetableSlot[];
  existingItems?: SchedulableWorkItem[];
}): ScheduleConflict[] {
  const { draft } = params;
  if (draft.status === 'done' || draft.status === 'cancelled') return [];
  if (!draft.date || !isTeacherDate(draft.date) || !draft.time || !TIME_PATTERN.test(draft.time)) return [];

  const draftStart = timeToMinutes(draft.time);
  const duration = typeof draft.durationMinutes === 'number' && Number.isFinite(draft.durationMinutes) && draft.durationMinutes > 0
    ? draft.durationMinutes
    : DEFAULT_ITEM_DURATION_MINUTES;
  const draftEnd = draftStart + duration;
  const weekday = shanghaiWeekday(draft.date);
  const conflicts: ScheduleConflict[] = [];

  for (const slot of params.timetable ?? []) {
    if (slot.weekday !== weekday) continue;
    const slotStart = timeToMinutes(slot.startTime);
    const slotEnd = timeToMinutes(slot.endTime);
    if (!Number.isFinite(slotStart) || !Number.isFinite(slotEnd) || slotEnd <= slotStart) continue;
    if (draftStart < slotEnd && draftEnd > slotStart) {
      conflicts.push({
        kind: 'timetable',
        refId: slot.id,
        title: slot.title,
        date: draft.date,
        startTime: slot.startTime,
        endTime: slot.endTime,
        message: `与固定课表「${slot.title}」（${slot.startTime}-${slot.endTime}）冲突`,
      });
    }
  }

  for (const item of params.existingItems ?? []) {
    if (draft.tempId && item.id === draft.tempId) continue;
    if (item.date !== draft.date) continue;
    if (item.status === 'done' || item.status === 'cancelled') continue;
    if (!item.time || !TIME_PATTERN.test(item.time)) continue;
    const itemStart = timeToMinutes(item.time);
    const itemDuration = typeof item.durationMinutes === 'number' && Number.isFinite(item.durationMinutes) && item.durationMinutes > 0
      ? item.durationMinutes
      : DEFAULT_ITEM_DURATION_MINUTES;
    const itemEnd = itemStart + itemDuration;
    if (draftStart < itemEnd && draftEnd > itemStart) {
      const startTime = minutesToTime(itemStart);
      const endTime = minutesToTime(itemEnd);
      conflicts.push({
        kind: 'work_item',
        refId: item.id,
        title: item.title,
        date: draft.date,
        startTime,
        endTime,
        message: `与已有日程「${item.title}」（${startTime}-${endTime}）冲突`,
      });
    }
  }

  return conflicts;
}

/** Exact Asia/Shanghai reminder trigger time for a WorkItem, or null when disabled/invalid/expired. */
export function computeReminderTriggerAt(
  item: Pick<WorkItem, 'date' | 'time' | 'remind' | 'remindBefore' | 'status'>,
  now: number = Date.now(),
): Date | null {
  if (!item.remind || item.status === 'done' || item.status === 'cancelled') return null;
  if (!isTeacherDate(item.date)) return null;
  const clock = item.time && TIME_PATTERN.test(item.time) ? item.time : '08:00';
  const eventMs = Date.parse(`${item.date}T${clock}:00+08:00`);
  if (!Number.isFinite(eventMs)) return null;
  if (new Date(eventMs + 8 * 60 * 60_000).toISOString().slice(0, 10) !== item.date) return null;
  const before = Number.isFinite(item.remindBefore) && item.remindBefore >= 0
    ? Math.min(Math.floor(item.remindBefore), 525600)
    : 0;
  const triggerMs = eventMs - before * 60_000;
  if (triggerMs <= now) return null;
  return new Date(triggerMs);
}

export type DeterministicActionResult = {
  applied: boolean;
  error?: string;
  drafts: AgentDraftItem[];
  questions: AgentQuestion[];
};

function resolveQuestionList(questions: AgentQuestion[], questionId: string | undefined, action: string): AgentQuestion[] {
  if (!questionId) return questions.map(q => ({ ...q, options: q.options.map(o => ({ ...o })) }));
  return questions.map(q => q.id === questionId
    ? { ...q, options: q.options.map(o => ({ ...o })), resolved: true, selectedAction: action }
    : { ...q, options: q.options.map(o => ({ ...o })) });
}

/** Millisecond deterministic draft edits without calling an LLM. */
export function applyDeterministicAction(params: {
  drafts: AgentDraftItem[];
  questions: AgentQuestion[];
  action: string;
  targetTempId?: string;
  questionId?: string;
  timetable?: TimetableSlot[];
  existingItems?: SchedulableWorkItem[];
}): DeterministicActionResult {
  const action = typeof params.action === 'string' ? params.action.trim() : '';
  const drafts = params.drafts.map(d => ({ ...d, ...(d.conflicts ? { conflicts: d.conflicts.map(c => ({ ...c })) } : {}) }));
  const questions = resolveQuestionList(params.questions, params.questionId, action);
  const questionTarget = params.questionId ? params.questions.find(q => q.id === params.questionId)?.targetTempId : undefined;
  const effectiveTarget = params.targetTempId || questionTarget;

  const refreshConflicts = (draft: AgentDraftItem): AgentDraftItem => ({
    ...draft,
    conflicts: detectScheduleConflicts({ draft, timetable: params.timetable, existingItems: params.existingItems }),
  });

  if (action === 'keep') {
    return { applied: true, drafts, questions };
  }

  if (action.startsWith('set_remind:')) {
    const rawValue = action.slice('set_remind:'.length).trim().toLowerCase();
    const targetIndex = effectiveTarget ? drafts.findIndex(d => d.tempId === effectiveTarget) : (drafts.length === 1 ? 0 : -1);
    if (targetIndex < 0) return { applied: false, error: '未找到要调整提醒的草稿', drafts: params.drafts, questions: params.questions };
    const draft = drafts[targetIndex];
    if (rawValue === 'off' || rawValue === 'false' || rawValue === 'none') {
      drafts[targetIndex] = { ...draft, remind: false };
      return { applied: true, drafts, questions };
    }
    if (rawValue === 'on' || rawValue === 'true') {
      drafts[targetIndex] = { ...draft, remind: true };
      return { applied: true, drafts, questions };
    }
    if (/^\d+$/.test(rawValue)) {
      const minutes = Number(rawValue);
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > 525600) {
        return { applied: false, error: '提醒提前时间超出有效范围', drafts: params.drafts, questions: params.questions };
      }
      drafts[targetIndex] = { ...draft, remind: true, remindBefore: minutes };
      return { applied: true, drafts, questions };
    }
    return { applied: false, error: '提醒指令格式无效', drafts: params.drafts, questions: params.questions };
  }

  if (action.startsWith('move_slot:')) {
    const rawSlot = action.slice('move_slot:'.length).trim();
    const match = rawSlot.match(/^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)$/);
    if (!match || !isTeacherDate(match[1])) {
      return { applied: false, error: '目标时段格式无效，须为 YYYY-MM-DDTHH:MM', drafts: params.drafts, questions: params.questions };
    }
    const targetIndex = effectiveTarget ? drafts.findIndex(d => d.tempId === effectiveTarget) : (drafts.length === 1 ? 0 : -1);
    if (targetIndex < 0) return { applied: false, error: '未找到要调整时间的草稿', drafts: params.drafts, questions: params.questions };
    drafts[targetIndex] = refreshConflicts({ ...drafts[targetIndex], date: match[1], time: match[2], needsReview: false });
    return { applied: true, drafts, questions };
  }

  if (action.startsWith('remove_draft:')) {
    const removeId = action.slice('remove_draft:'.length).trim() || effectiveTarget;
    if (!removeId) return { applied: false, error: '缺少要删除的草稿标识', drafts: params.drafts, questions: params.questions };
    const nextDrafts = drafts.filter(d => d.tempId !== removeId);
    if (nextDrafts.length === drafts.length) {
      return { applied: false, error: '未找到要删除的草稿', drafts: params.drafts, questions: params.questions };
    }
    const nextQuestions = questions.filter(q => q.targetTempId !== removeId);
    return { applied: true, drafts: nextDrafts, questions: nextQuestions };
  }

  if (action.startsWith('set_duration:')) {
    const rawMinutes = action.slice('set_duration:'.length).trim();
    if (!/^\d+$/.test(rawMinutes)) {
      return { applied: false, error: '时长格式无效', drafts: params.drafts, questions: params.questions };
    }
    const durationMinutes = Number(rawMinutes);
    if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 720) {
      return { applied: false, error: '预计时长须在 5～720 分钟之间', drafts: params.drafts, questions: params.questions };
    }
    const targetIndex = effectiveTarget ? drafts.findIndex(d => d.tempId === effectiveTarget) : (drafts.length === 1 ? 0 : -1);
    if (targetIndex < 0) return { applied: false, error: '未找到要调整时长的草稿', drafts: params.drafts, questions: params.questions };
    drafts[targetIndex] = refreshConflicts({ ...drafts[targetIndex], durationMinutes });
    return { applied: true, drafts, questions };
  }

  return { applied: false, error: '不支持的确定性操作', drafts: params.drafts, questions: params.questions };
}
