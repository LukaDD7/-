import { teacherMiniConfig } from './config';
import type { TeacherState } from './core/teacher';
import type { AgentDraftItem, AgentSession, TeacherProfile, TimetableSlot } from './helpers';

export class APIError extends Error {
  status: number;
  code: string;
  constructor(status: number, data: any) {
    super(data?.error || '服务暂不可用');
    this.status = status;
    this.code = data?.code || '';
  }
}

const key = () => `qinghe.teacher.session:${teacherMiniConfig.apiBase}`;

export const session = {
  get: () => wx.getStorageSync(key()) || '',
  set: (token: string) => wx.setStorageSync(key(), token),
  clear: () => wx.removeStorageSync(key()),
};

export function isDevMiniEnv(): boolean {
  try {
    const account = typeof wx.getAccountInfoSync === 'function' ? wx.getAccountInfoSync() : null;
    if (account?.miniProgram?.envVersion === 'develop') return true;
  } catch {}
  try {
    const sys = typeof wx.getSystemInfoSync === 'function' ? wx.getSystemInfoSync() : null;
    if (sys?.platform === 'devtools') return true;
  } catch {}
  return false;
}

export function isApiBaseAllowed(base = teacherMiniConfig.apiBase, allowDevHttp = teacherMiniConfig.allowDevHttp): boolean {
  if (!base) return false;
  if (/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(base)) return true;
  if (allowDevHttp === true && /^http:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(base) && isDevMiniEnv()) return true;
  return false;
}

function defaultTimeout(path: string): number {
  if (
    path === '/api/teacher/agent/ingest'
    || path === '/api/teacher/parse-image'
    || path === '/api/teacher/parse-pdf'
    || path === '/api/teacher/timetable/parse'
  ) return 100000;
  if (path === '/api/teacher/agent/refine') return 60000;
  if (path === '/api/teacher/parse' || path === '/api/teacher/profile/refresh-habits') return 70000;
  return 15000;
}

export function request(
  path: string,
  method = 'GET',
  data?: unknown,
  auth = true,
  timeoutMs?: number,
): Promise<{ status: number; data: any }> {
  if (!isApiBaseAllowed()) {
    return Promise.reject(new Error('管理员尚未配置可用的 AI 服务地址'));
  }
  return new Promise((resolve, reject) =>
    wx.request({
      url: teacherMiniConfig.apiBase + path,
      method,
      data,
      timeout: timeoutMs ?? defaultTimeout(path),
      header: {
        'Content-Type': 'application/json',
        ...(auth && session.get() ? { Authorization: `Bearer ${session.get()}` } : {}),
      },
      success: (r: any) => resolve({ status: r.statusCode, data: r.data }),
      fail: () => reject(new Error('网络连接失败，请检查连接后重试')),
    }),
  );
}

export async function call(path: string, method = 'GET', data?: unknown, auth = true, timeoutMs?: number) {
  const r = await request(path, method, data, auth, timeoutMs);
  if (r.status < 200 || r.status >= 300) throw new APIError(r.status, r.data);
  return r.data;
}

export const wechatCode = (): Promise<string> =>
  new Promise((resolve, reject) =>
    wx.login({
      timeout: 10000,
      success: (r: any) => (r.code ? resolve(r.code) : reject(new Error('未获得微信登录凭证'))),
      fail: () => reject(new Error('微信登录失败，请重试')),
    }),
  );

// Sprint 2 Cloud Workspace, Profile, Agent & Reminder APIs
export const fetchTeacherState = (): Promise<{ revision: number; state: TeacherState | null; updatedAt: string | null }> =>
  call('/api/teacher/state', 'GET');

export const saveTeacherState = (revision: number, state: TeacherState): Promise<{ revision: number; updatedAt: string; reminderCount?: number }> =>
  call('/api/teacher/state', 'PUT', { revision, state });

export const fetchTeacherProfile = (): Promise<TeacherProfile> =>
  call('/api/teacher/profile', 'GET');

export const saveTeacherProfile = (profile: TeacherProfile): Promise<TeacherProfile> =>
  call('/api/teacher/profile', 'PUT', profile);

export const refreshTeacherHabits = (): Promise<{ updated: boolean; habitSummary: string; processedCount: number; profile: TeacherProfile }> =>
  call('/api/teacher/profile/refresh-habits', 'POST', {}, true, 70000);

export const parseTeacherTimetable = (payload: { imageDataUrl?: string; pdfBase64?: string; text?: string }): Promise<{ slots: TimetableSlot[]; model: string; source: string }> =>
  call('/api/teacher/timetable/parse', 'POST', payload, true, 100000);

export const ingestTeacherAgent = (payload: {
  inputType: 'text' | 'clipboard' | 'image' | 'pdf' | 'voice';
  text?: string;
  imageDataUrl?: string;
  pdfBase64?: string;
}): Promise<{ session: AgentSession; freeSlots: any[]; model: string }> =>
  call('/api/teacher/agent/ingest', 'POST', payload, true, 100000);

export const refineTeacherAgent = (payload: {
  sessionId: string;
  action?: string;
  targetTempId?: string;
  questionId?: string;
  userMessage?: string;
}): Promise<{ session: AgentSession; llmCalled: boolean; model: string | null }> =>
  call('/api/teacher/agent/refine', 'POST', payload, true, 60000);

export const confirmTeacherAgent = (payload: {
  sessionId: string;
  drafts: AgentDraftItem[];
}): Promise<{ revision: number; addedItems: any[]; reminderCount: number; feedbackCount: number }> =>
  call('/api/teacher/agent/confirm', 'POST', payload);

export const fetchTeacherReminders = (): Promise<{ reminders: any[] }> =>
  call('/api/teacher/reminders', 'GET');
