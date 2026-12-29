import {
  createTeacherState,
  validateTeacherState,
  dailyQuote,
  teacherToday,
  teacherId,
  type TeacherState,
  type WorkItem,
} from './core/teacher';
import { teacherMiniConfig } from './config';
import {
  APIError,
  fetchTeacherProfile,
  fetchTeacherState,
  isApiBaseAllowed,
  saveTeacherState,
  session,
} from './api';
import {
  DEFAULT_PREFERENCES,
  DEFAULT_PROFILE,
  hasWorkData,
  resolveCloudSyncAction,
  type TeacherProfile,
} from './helpers';

const KEY = 'qinghe.teacher.mini.v1';
const SYNC_KEY = 'qinghe.teacher.mini.sync.v1';
const PROFILE_KEY = 'qinghe.teacher.mini.profile.v1';
const SYNC_DEBOUNCE_MS = 600;

let current: TeacherState | null = null;
let cachedProfile: TeacherProfile | null = null;
let saveError = '';
let storageBlocked = false;
let localRevision = 0;
let lastSyncedAt: string | null = null;
let syncing = false;
let lastSyncError = '';
let pushTimer: ReturnType<typeof setTimeout> | null = null;

export const categoryNames = {
  daily: '日常工作',
  meeting: '班会',
  exam: '考试安排',
  activity: '班级活动',
  material: '材料提交',
  care: '学生关爱',
  incident: '突发事件',
};
export const priorityNames = { high: '重要紧急', medium: '正常安排', low: '有空处理' };
export const statusNames = { pending: '待办', progress: '进行中', done: '已完成', cancelled: '已取消' };

export function message(error: unknown) {
  wx.showToast({ title: error instanceof Error ? error.message : String(error), icon: 'none', duration: 3000 });
}

export function confirm(title: string, content: string): Promise<boolean> {
  return new Promise(resolve =>
    wx.showModal({ title, content, success: (r: any) => resolve(!!r.confirm), fail: () => resolve(false) }),
  );
}

function loadSyncMeta() {
  try {
    const meta = wx.getStorageSync(SYNC_KEY);
    if (meta && typeof meta === 'object') {
      if (Number.isInteger(meta.revision) && meta.revision >= 0) localRevision = meta.revision;
      if (typeof meta.lastSyncedAt === 'string' || meta.lastSyncedAt === null) lastSyncedAt = meta.lastSyncedAt;
    }
  } catch {}
}

function persistSyncMeta() {
  try {
    wx.setStorageSync(SYNC_KEY, { revision: localRevision, lastSyncedAt });
  } catch {}
}

function cloudReady(): boolean {
  return isApiBaseAllowed() && !!session.get();
}

function scheduleCloudPush() {
  if (!cloudReady()) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    teacherStore.pushToCloud().catch(() => {});
  }, SYNC_DEBOUNCE_MS);
}

export function savedTemplateId(): string {
  try {
    return wx.getStorageSync('qinghe.teacher.subscribe-template') || teacherMiniConfig.subscribeTemplateId || '';
  } catch {
    return teacherMiniConfig.subscribeTemplateId || '';
  }
}

export const teacherStore = {
  load() {
    if (current) return current;
    loadSyncMeta();
    try {
      const stored = wx.getStorageSync(KEY);
      if (stored) {
        if (!validateTeacherState(stored)) {
          throw new Error('已有本地资料格式异常，未覆盖。请先导出原始备份后排查。');
        }
        current = stored;
      } else {
        current = createTeacherState(true);
        try {
          wx.setStorageSync(KEY, current);
        } catch {
          saveError = '本机存储不可用，修改无法保存。';
        }
      }
    } catch (e) {
      saveError = e instanceof Error ? e.message : '本地读取失败';
      storageBlocked = true;
      current = createTeacherState(false);
    }
    return current!;
  },
  state() {
    return teacherStore.load();
  },
  error() {
    return saveError;
  },
  profile(): TeacherProfile {
    if (cachedProfile) return cachedProfile;
    try {
      const stored = wx.getStorageSync(PROFILE_KEY);
      if (stored && typeof stored === 'object') {
        cachedProfile = {
          roleTags: Array.isArray(stored.roleTags) ? stored.roleTags : [],
          fixedTimetable: Array.isArray(stored.fixedTimetable) ? stored.fixedTimetable : [],
          preferences: { ...DEFAULT_PREFERENCES, ...(stored.preferences || {}) },
          habitSummary: typeof stored.habitSummary === 'string' ? stored.habitSummary : '',
          updatedAt: stored.updatedAt ?? null,
        };
        return cachedProfile;
      }
    } catch {}
    cachedProfile = {
      ...DEFAULT_PROFILE,
      preferences: { ...DEFAULT_PREFERENCES, preferredPrepSlots: [...DEFAULT_PREFERENCES.preferredPrepSlots] },
    };
    return cachedProfile;
  },
  setProfile(profile: TeacherProfile) {
    cachedProfile = {
      roleTags: Array.isArray(profile.roleTags) ? profile.roleTags : [],
      fixedTimetable: Array.isArray(profile.fixedTimetable) ? profile.fixedTimetable : [],
      preferences: { ...DEFAULT_PREFERENCES, ...(profile.preferences || {}) },
      habitSummary: typeof profile.habitSummary === 'string' ? profile.habitSummary : '',
      updatedAt: profile.updatedAt ?? null,
    };
    try {
      wx.setStorageSync(PROFILE_KEY, cachedProfile);
    } catch {}
  },
  syncState() {
    return {
      ready: cloudReady(),
      revision: localRevision,
      lastSyncedAt,
      syncing,
      lastError: lastSyncError,
    };
  },
  commit(next: TeacherState) {
    if (storageBlocked) {
      throw new Error('本地资料异常，已阻止覆盖。请先导出原始备份，或在“我的”导入备份恢复。');
    }
    teacherStore.replace(next);
    scheduleCloudPush();
  },
  replace(next: TeacherState) {
    if (!validateTeacherState(next)) throw new Error('资料格式不正确，未保存');
    try {
      wx.setStorageSync(KEY, next);
    } catch {
      saveError = '保存失败：请检查本机存储空间并导出备份。';
      throw new Error(saveError);
    }
    current = next;
    saveError = '';
    storageBlocked = false;
  },
  async pushToCloud(): Promise<{ pushed: boolean; conflict?: boolean; error?: string }> {
    if (!cloudReady() || storageBlocked) return { pushed: false };
    if (syncing) return { pushed: false };
    syncing = true;
    lastSyncError = '';
    try {
      const saved = await saveTeacherState(localRevision, teacherStore.state());
      localRevision = saved.revision;
      lastSyncedAt = saved.updatedAt || new Date().toISOString();
      persistSyncMeta();
      return { pushed: true };
    } catch (e) {
      if (e instanceof APIError && e.status === 409) {
        lastSyncError = '云端版本冲突，正在拉取最新日程';
        try {
          const remote = await fetchTeacherState();
          if (remote.state && validateTeacherState(remote.state)) {
            teacherStore.replace(remote.state);
            localRevision = remote.revision;
            lastSyncedAt = remote.updatedAt || new Date().toISOString();
            persistSyncMeta();
            message('云端有更新，已同步最新日程');
          }
        } catch {}
        return { pushed: false, conflict: true, error: lastSyncError };
      }
      if (e instanceof APIError && e.status === 401) {
        session.clear();
        lastSyncError = '登录已过期，请重新登录云端账号';
        return { pushed: false, error: lastSyncError };
      }
      lastSyncError = e instanceof Error ? e.message : '云端同步失败';
      return { pushed: false, error: lastSyncError };
    } finally {
      syncing = false;
    }
  },
  async flushPendingSync() {
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
      return teacherStore.pushToCloud();
    }
    return { pushed: false };
  },
  async syncFromCloud(): Promise<{ synced: boolean; action?: string; error?: string }> {
    if (!cloudReady()) return { synced: false, action: 'offline' };
    if (syncing) return { synced: false, action: 'busy' };
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    syncing = true;
    lastSyncError = '';
    try {
      const [remoteState, remoteProfile] = await Promise.all([
        fetchTeacherState(),
        fetchTeacherProfile(),
      ]);
      teacherStore.setProfile(remoteProfile);

      const localState = teacherStore.load();
      const action = resolveCloudSyncAction({
        localRevision,
        cloudRevision: remoteState.revision,
        hasLocalData: hasWorkData(localState),
        hasCloudState: !!remoteState.state,
      });

      if (action === 'migrate-up' && !storageBlocked) {
        const migrated = await saveTeacherState(0, localState);
        localRevision = migrated.revision;
        lastSyncedAt = migrated.updatedAt || new Date().toISOString();
        persistSyncMeta();
      } else if (action === 'pull-down' && remoteState.state && validateTeacherState(remoteState.state)) {
        teacherStore.replace(remoteState.state);
        localRevision = remoteState.revision;
        lastSyncedAt = remoteState.updatedAt || new Date().toISOString();
        persistSyncMeta();
      } else {
        lastSyncedAt = remoteState.updatedAt || lastSyncedAt || new Date().toISOString();
        persistSyncMeta();
      }
      return { synced: true, action };
    } catch (e) {
      if (e instanceof APIError && e.status === 401) {
        session.clear();
        lastSyncError = '登录已过期，请重新登录云端账号';
      } else {
        lastSyncError = e instanceof Error ? e.message : '云端拉取失败';
      }
      return { synced: false, error: lastSyncError };
    } finally {
      syncing = false;
    }
  },
  applyConfirmedState(nextRevision: number, addedItems: WorkItem[]) {
    const state = teacherStore.state();
    const existingIds = new Set(state.items.map(i => i.id));
    const uniqueAdded = (addedItems || []).filter(item => item && !existingIds.has(item.id));
    if (uniqueAdded.length) {
      teacherStore.replace({ ...state, items: [...state.items, ...uniqueAdded] });
    }
    if (Number.isInteger(nextRevision) && nextRevision > localRevision) {
      localRevision = nextRevision;
      lastSyncedAt = new Date().toISOString();
      persistSyncMeta();
    }
  },
  quote() {
    const state = teacherStore.state();
    const date = teacherToday();
    const quote = dailyQuote(state, date);
    if (state.quoteHistory[date] !== quote.index) {
      try {
        teacherStore.commit({ ...state, quoteHistory: { ...state.quoteHistory, [date]: quote.index } });
      } catch (e) {
        message(e);
      }
    }
    return quote;
  },
  toggle(id: string) {
    const state = teacherStore.state();
    const item = state.items.find(i => i.id === id);
    if (!item) return;
    const done = item.status !== 'done';
    const next = {
      ...state,
      items: state.items.map(i =>
        i.id === id
          ? { ...i, status: done ? ('done' as const) : ('pending' as const), completedAt: done ? new Date().toISOString() : undefined }
          : i,
      ),
    };
    if (item.source?.startsWith('meeting:')) {
      const mid = item.source.slice(8);
      const meeting = state.meetings.find(m => m.id === mid);
      if (done && meeting && !meeting.content.trim()) {
        go('meeting', mid);
        message('请先补全班会开展内容');
        return;
      }
      next.meetings = state.meetings.map(m => (m.id === mid ? { ...m, status: done ? 'held' : 'planned' } : m));
    }
    if (item.source?.startsWith('care:')) {
      const sid = item.source.slice(5);
      next.students = state.students.map(s =>
        s.id === sid ? { ...s, followUpDate: done && s.followUpDate === item.date ? '' : !done ? item.date : s.followUpDate } : s,
      );
    }
    if (item.source?.startsWith('incident:')) {
      const iid = item.source.slice(9);
      next.incidents = state.incidents.map(i =>
        i.id === iid ? { ...i, followUpDate: done && i.followUpDate === item.date ? '' : !done ? item.date : i.followUpDate } : i,
      );
    }
    teacherStore.commit(next);
  },
  reminder(id: string) {
    const state = teacherStore.state();
    teacherStore.commit({ ...state, items: state.items.map(i => (i.id === id ? { ...i, remind: !i.remind } : i)) });
  },
  delete(kind: string, id: string) {
    const s = teacherStore.state();
    if (kind === 'item') teacherStore.commit({ ...s, items: s.items.filter(i => i.id !== id) });
    if (kind === 'incident') teacherStore.commit({ ...s, incidents: s.incidents.filter(i => i.id !== id) });
    if (kind === 'meeting') teacherStore.commit({ ...s, meetings: s.meetings.filter(i => i.id !== id) });
    if (kind === 'student') {
      teacherStore.commit({
        ...s,
        students: s.students.filter(i => i.id !== id),
        items: s.items.map(i => (i.studentId === id ? { ...i, studentId: undefined } : i)),
        incidents: s.incidents.map(i => (i.studentId === id ? { ...i, studentId: undefined } : i)),
      });
    }
  },
  async subscribe() {
    const tmpl = savedTemplateId();
    if (!tmpl) {
      await new Promise<void>(resolve =>
        wx.showModal({
          title: '微信提醒尚未接入',
          content: '目前仅保存提醒设置。上线需要配置订阅模板与服务端定时发送；本地体验版不会主动发送微信消息。',
          showCancel: false,
          complete: () => resolve(),
        }),
      );
      return;
    }
    await new Promise<void>((resolve, reject) =>
      wx.requestSubscribeMessage({
        tmplIds: [tmpl],
        success: (r: any) => {
          message(r[tmpl] === 'accept' ? '已获得本次订阅授权' : '未获得订阅授权');
          resolve();
        },
        fail: (e: any) => reject(new Error(e.errMsg || '订阅失败')),
      }),
    );
  },
  async export(raw = false) {
    const data = raw ? wx.getStorageSync(KEY) : teacherStore.state();
    const path = `${wx.env.USER_DATA_PATH}/班助班助班主任备份-${teacherToday()}.json`;
    await new Promise<void>((resolve, reject) =>
      wx.getFileSystemManager().writeFile({
        filePath: path,
        data: JSON.stringify(data, null, 2),
        encoding: 'utf8',
        success: () => resolve(),
        fail: () => reject(new Error('备份写入失败')),
      }),
    );
    await new Promise<void>((resolve, reject) =>
      wx.shareFileMessage({
        filePath: path,
        fileName: `班助班助班主任备份-${teacherToday()}.json`,
        success: () => resolve(),
        fail: () => reject(new Error('分享未完成，备份已保存在本机')),
      }),
    );
  },
  async import() {
    const picked: any = await new Promise((resolve, reject) =>
      wx.chooseMessageFile({ count: 1, type: 'file', extension: ['json'], success: resolve, fail: () => reject(new Error('未选择备份')) }),
    );
    const file = picked.tempFiles[0];
    if (file.size > 5 * 1024 * 1024) throw new Error('备份大于5MB，请先整理资料');
    const result: any = await new Promise((resolve, reject) =>
      wx.getFileSystemManager().readFile({ filePath: file.path, encoding: 'utf8', success: resolve, fail: () => reject(new Error('读取备份失败')) }),
    );
    let next: unknown;
    try {
      next = JSON.parse(result.data);
    } catch {
      throw new Error('备份不是有效JSON文件');
    }
    if (!validateTeacherState(next)) throw new Error('备份格式不符合班主任资料规范，未更改原资料');
    if (await confirm('导入并替换本机资料？', '建议先导出当前备份。导入会替换当前班级资料。')) teacherStore.replace(next);
  },
};

/** Fallback strong reminder using system calendar via wx.addPhoneCalendar. */
export function addEventToPhoneCalendar(item: Pick<WorkItem, 'title' | 'date' | 'time' | 'notes' | 'remind' | 'remindBefore'>): Promise<boolean> {
  if (typeof wx.addPhoneCalendar !== 'function') {
    message('当前微信版本不支持写入系统日历，请升级后重试');
    return Promise.resolve(false);
  }
  if (!item.date) {
    message('请先补充日程日期后再写入手机日历');
    return Promise.resolve(false);
  }
  const clock = item.time && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(item.time) ? item.time : '09:00';
  const startMs = Date.parse(`${item.date}T${clock}:00+08:00`);
  if (!Number.isFinite(startMs)) {
    message('日程时间格式无效');
    return Promise.resolve(false);
  }
  const startTime = Math.floor(startMs / 1000);
  const endTime = startTime + 3600;
  const alarmOffset = item.remind && Number.isFinite(item.remindBefore) ? Math.max(0, Math.round(item.remindBefore) * 60) : 1800;

  return new Promise(resolve => {
    wx.addPhoneCalendar({
      title: item.title || '班级日程',
      startTime,
      endTime,
      allDay: !item.time,
      description: item.notes || '由知班工作台同步',
      alarm: item.remind !== false,
      alarmOffset,
      success: () => {
        message('已添加到手机系统日历');
        resolve(true);
      },
      fail: (err: any) => {
        const msg = String(err?.errMsg || '');
        if (/auth deny|authorize|permission/i.test(msg)) {
          message('未授权写入系统日历，可在微信设置中开启');
        } else if (/cancel/i.test(msg)) {
          message('已取消写入手机日历');
        } else {
          message('写入系统日历失败，请稍后重试');
        }
        resolve(false);
      },
    });
  });
}

export function itemView(item: WorkItem) {
  return {
    ...item,
    categoryLabel: categoryNames[item.category],
    priorityLabel: priorityNames[item.priority],
    statusLabel: statusNames[item.status],
    dateLabel: item.date || '待安排',
    done: item.status === 'done',
    cancelled: item.status === 'cancelled',
  };
}

export function sorted(items: WorkItem[], sort = 'time') {
  const ranks = { high: 0, medium: 1, low: 2 };
  return [...items].sort((a, b) =>
    sort === 'priority'
      ? ranks[a.priority] - ranks[b.priority] || (a.date || '9999').localeCompare(b.date || '9999') || (a.time || '99').localeCompare(b.time || '99')
      : (a.date || '9999').localeCompare(b.date || '9999') || (a.time || '99').localeCompare(b.time || '99') || ranks[a.priority] - ranks[b.priority],
  );
}

export function go(kind: string, id = '', extra = '') {
  if (kind === 'item' && id) {
    const s = teacherStore.state();
    const item = s.items.find(i => i.id === id);
    const source = item?.source || '';
    if (source.startsWith('meeting:') && s.meetings.some(m => m.id === source.slice(8))) {
      kind = 'meeting';
      id = source.slice(8);
    } else if (source.startsWith('care:') && s.students.some(x => x.id === source.slice(5))) {
      kind = 'student';
      id = source.slice(5);
    } else if (source.startsWith('incident:') && s.incidents.some(x => x.id === source.slice(9))) {
      kind = 'incident';
      id = source.slice(9);
    }
  }
  wx.navigateTo({ url: `/pages/record/index?kind=${kind}${id ? '&id=' + encodeURIComponent(id) : ''}${extra}` });
}

export function followUpItem(title: string, date: string, studentId?: string): WorkItem {
  return {
    id: teacherId(),
    title,
    date,
    time: '',
    priority: 'medium',
    category: 'care',
    status: 'pending',
    remind: true,
    remindBefore: 0,
    notes: '由访谈或事件记录生成的跟进事项',
    createdAt: new Date().toISOString(),
    studentId,
  };
}

export function reminderLabel(item: WorkItem) {
  if (!item.remind) return '不提醒';
  const configured = cloudReady() && !!savedTemplateId();
  return `${item.remindBefore ? `提前${item.remindBefore}分钟` : '当天'} · ${configured ? '云端提醒' : '微信未连接'}`;
}

export async function shareTextFile(name: string, content: string) {
  const path = `${wx.env.USER_DATA_PATH}/${name}`;
  await new Promise<void>((resolve, reject) =>
    wx.getFileSystemManager().writeFile({
      filePath: path,
      data: content,
      encoding: 'utf8',
      success: () => resolve(),
      fail: () => reject(new Error('文件写入失败，请检查本机存储空间')),
    }),
  );
  await new Promise<void>((resolve, reject) =>
    wx.shareFileMessage({
      filePath: path,
      fileName: name,
      success: () => resolve(),
      fail: () => reject(new Error('分享未完成，文件已保存在小程序本机目录')),
    }),
  );
}

const teacherPageHistory: string[] = [];
export function visitTeacherPage(path: string) {
  if (teacherPageHistory[teacherPageHistory.length - 1] !== path) teacherPageHistory.push(path);
  return teacherPageHistory.length > 1;
}
export function backTeacherPage() {
  if (teacherPageHistory.length > 1) teacherPageHistory.pop();
  const url = teacherPageHistory[teacherPageHistory.length - 1] || '/pages/home/index';
  wx.switchTab({ url });
}
