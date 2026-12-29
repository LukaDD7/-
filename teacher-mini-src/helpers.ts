import { isTeacherDate, type TeacherState, type WorkItem, type WorkCategory, type WorkPriority } from './core/teacher';

export type TimetableSlot = {
  id: string;
  weekday: number;
  startTime: string;
  endTime: string;
  title: string;
  location?: string;
};

export type TeacherPreferences = {
  workStart: string;
  workEnd: string;
  lunchStart: string;
  lunchEnd: string;
  preferredPrepSlots: ('morning' | 'afternoon' | 'after_school')[];
  defaultRemindBefore: number;
  bufferMinutes: number;
};

export type TeacherProfile = {
  roleTags: string[];
  fixedTimetable: TimetableSlot[];
  preferences: TeacherPreferences;
  habitSummary: string;
  updatedAt?: string | null;
};

export type ScheduleConflict = {
  kind: 'timetable' | 'work_item';
  refId: string;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  message: string;
};

export type AgentDraftItem = {
  tempId: string;
  title: string;
  date: string;
  time: string;
  endDate?: string;
  priority: WorkPriority;
  category: WorkCategory;
  status?: WorkItem['status'];
  remind: boolean;
  remindBefore: number;
  notes: string;
  durationMinutes?: number;
  location?: string;
  reason?: string;
  linkedToTempId?: string;
  isLocked?: boolean;
  conflicts?: ScheduleConflict[];
  needsReview?: boolean;
};

export type AgentQuestionOption = { label: string; action: string };

export type AgentQuestion = {
  id: string;
  prompt: string;
  targetTempId?: string;
  options: AgentQuestionOption[];
  resolved?: boolean;
  selectedAction?: string;
};

export type AgentSession = {
  id: string;
  inputType: 'text' | 'clipboard' | 'image' | 'pdf' | 'voice';
  normalizedText: string;
  summary: string;
  drafts: AgentDraftItem[];
  questions: AgentQuestion[];
  status: 'clarifying' | 'confirmed' | 'discarded';
};

export type TimelineEntry = {
  kind: 'timetable' | 'work';
  key: string;
  sortTime: string;
  startTime: string;
  endTime?: string;
  title: string;
  location?: string;
  slot?: TimetableSlot;
  item?: WorkItem & { categoryName?: string; priorityName?: string };
};

export const DEFAULT_PREFERENCES: TeacherPreferences = {
  workStart: '07:50',
  workEnd: '17:50',
  lunchStart: '12:00',
  lunchEnd: '13:30',
  preferredPrepSlots: ['afternoon', 'morning'],
  defaultRemindBefore: 30,
  bufferMinutes: 10,
};

export const DEFAULT_PROFILE: TeacherProfile = {
  roleTags: [],
  fixedTimetable: [],
  preferences: { ...DEFAULT_PREFERENCES, preferredPrepSlots: ['afternoon', 'morning'] },
  habitSummary: '',
  updatedAt: null,
};

export const ROLE_TAG_PRESETS = [
  '班主任', '语文', '数学', '英语', '物理', '化学', '政治', '历史', '地理', '生物',
  '小学', '初中', '高中', '七年级', '八年级', '九年级',
];

export const REMIND_BEFORE_OPTIONS = [
  { label: '准时', value: 0 },
  { label: '提前15分钟', value: 15 },
  { label: '提前30分钟', value: 30 },
  { label: '提前1小时', value: 60 },
  { label: '提前1天', value: 1440 },
];

export const WEEKDAY_NAMES = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export function dateWeekday(date: string): number {
  if (!isTeacherDate(date)) return 0;
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/** Deterministic FNV-1a hex hash for clipboard deduplication without Node crypto. */
export function hashNoticeText(text: string): string {
  const normalized = text.trim().replace(/\s+/g, ' ');
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

const NOTICE_KEYWORDS = /(?:\d{1,2}[:：]\d{2}|\d{1,2}\s*月\s*\d{1,2}|(?:今天|明天|后天)(?:上午|下午|晚上|中午|早|\s*\d|[一二三四五六七八九十]+点|前)|周[一二三四五六日天]|星期[一二三四五六日天]|会议|例会|家长会|通知|提交|截止|班主任|公开课|教研|检查|安排|报送|活动|考试|监考)/;

export function detectClipboardNotice(
  rawText: string,
  dismissedHash = '',
): { shouldShow: boolean; hash: string; text: string; preview: string } {
  const text = typeof rawText === 'string' ? rawText.trim() : '';
  if (text.length < 12 || !NOTICE_KEYWORDS.test(text)) {
    return { shouldShow: false, hash: '', text: '', preview: '' };
  }
  const hash = hashNoticeText(text);
  if (hash === dismissedHash) {
    return { shouldShow: false, hash, text, preview: '' };
  }
  const compact = text.replace(/\s+/g, ' ');
  const preview = compact.length > 42 ? `${compact.slice(0, 42)}…` : compact;
  return { shouldShow: true, hash, text, preview };
}

/** Merge fixed timetable classes and WorkItems for a single Shanghai date in chronological order. */
export function buildDailyTimeline(params: {
  date: string;
  timetable: TimetableSlot[];
  items: (WorkItem & { categoryName?: string; priorityName?: string })[];
}): TimelineEntry[] {
  const { date, timetable, items } = params;
  const weekday = dateWeekday(date);
  const entries: TimelineEntry[] = [];

  for (const slot of timetable || []) {
    if (slot.weekday !== weekday) continue;
    entries.push({
      kind: 'timetable',
      key: `tt:${slot.id}:${date}`,
      sortTime: slot.startTime || '99:99',
      startTime: slot.startTime,
      endTime: slot.endTime,
      title: slot.title,
      location: slot.location,
      slot,
    });
  }

  for (const item of items || []) {
    if (item.status === 'cancelled') continue;
    const endDate = item.endDate || item.date;
    if (!item.date || item.date > date || endDate < date) continue;
    entries.push({
      kind: 'work',
      key: `work:${item.id}`,
      sortTime: item.time || '23:59',
      startTime: item.time || '全天',
      title: item.title,
      item,
    });
  }

  return entries.sort((a, b) => {
    const t = a.sortTime.localeCompare(b.sortTime);
    if (t !== 0) return t;
    if (a.kind !== b.kind) return a.kind === 'timetable' ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
}

export function groupTimetableByWeekday(slots: TimetableSlot[]): { weekday: number; label: string; slots: TimetableSlot[] }[] {
  const result: { weekday: number; label: string; slots: TimetableSlot[] }[] = [];
  for (let weekday = 1; weekday <= 7; weekday++) {
    const daySlots = (slots || [])
      .filter(s => s.weekday === weekday)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
    if (weekday <= 5 || daySlots.length > 0) {
      result.push({ weekday, label: WEEKDAY_NAMES[weekday], slots: daySlots });
    }
  }
  return result;
}

export function hasWorkData(state: TeacherState | null | undefined): boolean {
  if (!state) return false;
  return state.items.length > 0 || state.students.length > 0 || state.incidents.length > 0 || state.meetings.length > 0;
}

/** Decide whether cloud sync should migrate local state, pull remote state, or stay in sync. */
export function resolveCloudSyncAction(params: {
  localRevision: number;
  cloudRevision: number;
  hasLocalData: boolean;
  hasCloudState: boolean;
}): 'migrate-up' | 'pull-down' | 'noop' {
  if (params.cloudRevision === 0 && params.hasLocalData) return 'migrate-up';
  if (params.hasCloudState && params.cloudRevision > params.localRevision) return 'pull-down';
  return 'noop';
}
