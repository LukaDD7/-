import {
  visitTeacherPage,
  backTeacherPage,
  teacherStore,
  categoryNames,
  priorityNames,
  sorted,
  go,
  message,
  confirm,
  addEventToPhoneCalendar,
} from '../../store';
import { teacherToday, teacherAddDays, teacherMonday, teacherStats, dailyQuote } from '../../core/teacher';
import {
  ingestTeacherAgent,
  refineTeacherAgent,
  confirmTeacherAgent,
  isApiBaseAllowed,
  session,
  APIError,
} from '../../api';
import { buildDailyTimeline, detectClipboardNotice } from '../../helpers';
import type { AgentSession, TimelineEntry } from '../../helpers';

const DISMISSED_CLIP_KEY = 'qinghe.teacher.dismissed-clipboard';

function readFileBase64(filePath: string): Promise<string> {
  return new Promise((resolve, reject) =>
    wx.getFileSystemManager().readFile({
      filePath,
      encoding: 'base64',
      success: (r: any) => resolve(r.data),
      fail: () => reject(new Error('文件读取失败，请重新选择')),
    }),
  );
}

Page({
  back() {
    backTeacherPage();
  },
  data: {
    greetingName: '老师',
    today: '',
    tab: 'today',
    sort: 'time',
    items: [] as any[],
    timeline: [] as TimelineEntry[],
    hasTimetable: false,
    quote: {},
    stats: {},
    followUps: [] as any[],
    incidents: [] as any[],
    unrecorded: 0,
    error: '',
    demo: false,
    cloudReady: false,
    syncLabel: '本机保存',
    clipBanner: { show: false, hash: '', text: '', preview: '' },
    dockText: '',
    drawerVisible: false,
    drawerLoading: false,
    drawerLoadingText: 'AI 正在对照课表为您排程…',
    drawerError: '',
    drawerSession: null as AgentSession | null,
    drawerRefineBusy: false,
    drawerConfirming: false,
    drawerDone: false,
    drawerConfirmedCount: 0,
    drawerConfirmedItems: [] as any[],
  },
  onShow() {
    this.setData({ canGoBack: visitTeacherPage('/pages/home/index') });
    this.render();
    this.checkClipboardNotice();
    if (teacherStore.syncState().ready) {
      teacherStore.syncFromCloud().then(res => {
        if (res.synced) this.render();
      }).catch(() => {});
    }
  },
  render() {
    const state = teacherStore.state();
    const today = teacherToday();
    const quote = dailyQuote(state, today);
    if (state.quoteHistory[today] !== quote.index) {
      try {
        teacherStore.commit({ ...state, quoteHistory: { ...state.quoteHistory, [today]: quote.index } });
      } catch (e) {
        message(e);
      }
    }
    const active = state.items.filter(i => i.status !== 'cancelled');
    const view = this.data.tab;
    const items = sorted(
      active.filter(i =>
        view === 'today'
          ? i.date === today && i.status !== 'done'
          : view === 'overdue'
            ? i.date && i.date < today && i.status !== 'done'
            : view === 'done'
              ? i.status === 'done'
              : i.status !== 'done',
      ),
      this.data.sort,
    ).map(i => ({ ...i, categoryName: categoryNames[i.category], priorityName: priorityNames[i.priority] }));

    const profile = teacherStore.profile();
    const todayItems = active
      .filter(i => i.date && i.date <= today && (i.endDate || i.date) >= today)
      .map(i => ({ ...i, categoryName: categoryNames[i.category], priorityName: priorityNames[i.priority] }));
    const timeline = buildDailyTimeline({
      date: today,
      timetable: profile.fixedTimetable,
      items: todayItems,
    });

    const monday = teacherMonday(today);
    const sunday = teacherAddDays(monday, 6);
    const stats = teacherStats(state, monday, sunday);
    const weekDays = Array.from({ length: 7 }, (_, i) => {
      const date = teacherAddDays(monday, i);
      return {
        date,
        label: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'][i],
        day: Number(date.slice(8)),
        count: active.filter(w => w.date <= date && (w.endDate || w.date) >= date).length,
        today: date === today,
      };
    });
    const weeklyMeetings = state.meetings.filter(m => m.date >= monday && m.date <= sunday);
    const localClock = new Date(Date.now() + 8 * 3600000).toISOString().slice(11, 16);
    const weekday = new Date(today + 'T12:00:00Z').getUTCDay() || 7;
    const meetingNudge =
      weekday === state.settings.meetingReminderDay
      && localClock >= state.settings.meetingReminderTime
      && !state.meetings.some(m => m.date >= monday && m.date <= sunday && m.topic.trim());
    const name = state.settings.teacherName.trim();
    const greetingName = !name || name === '班主任' ? '老师' : name.endsWith('老师') ? name : name + '老师';
    const sync = teacherStore.syncState();
    const syncLabel = sync.ready
      ? (sync.lastError ? `云端待重试 · ${sync.lastError}` : `云端已同步 (v${sync.revision})`)
      : '本机保存 · 登录可同步云端与智能排程';

    this.setData({
      weekDays,
      weeklyMeetingCount: weeklyMeetings.length,
      weeklyMeetingHeld: weeklyMeetings.filter(m => m.status === 'held').length,
      followUpCount: state.students.filter(s => s.followUpDate && s.followUpDate <= teacherAddDays(today, 7)).length,
      openIncidentCount: state.incidents.filter(i => i.status !== 'closed').length,
      greetingName,
      today,
      items,
      timeline,
      hasTimetable: profile.fixedTimetable.length > 0,
      quote,
      stats,
      meetingNudge,
      settings: state.settings,
      error: teacherStore.error(),
      demo: state.items.some(i => i.id.startsWith('demo-')),
      todayCount: active.filter(i => i.date === today && i.status !== 'done').length,
      overdueCount: active.filter(i => i.date && i.date < today && i.status !== 'done').length,
      followUps: state.students.filter(s => s.followUpDate && s.followUpDate <= today).map(s => ({ id: s.id, code: s.code, date: s.followUpDate, followUpDate: s.followUpDate })),
      incidents: state.incidents.filter(i => i.status !== 'closed'),
      unrecorded: state.meetings.filter(m => m.date <= today && m.status === 'planned').length,
      cloudReady: sync.ready,
      syncLabel,
    });
  },
  checkClipboardNotice() {
    if (typeof wx.getClipboardData !== 'function') return;
    let dismissed = '';
    try { dismissed = wx.getStorageSync(DISMISSED_CLIP_KEY) || ''; } catch {}
    wx.getClipboardData({
      success: (res: any) => {
        const hit = detectClipboardNotice(res?.data || '', dismissed);
        if (hit.shouldShow) {
          this.setData({ clipBanner: { show: true, hash: hit.hash, text: hit.text, preview: hit.preview } });
        }
      },
      fail: () => {},
    });
  },
  dismissClipboard() {
    const hash = this.data.clipBanner.hash;
    if (hash) {
      try { wx.setStorageSync(DISMISSED_CLIP_KEY, hash); } catch {}
    }
    this.setData({ 'clipBanner.show': false });
  },
  async parseClipboard() {
    const { text, hash } = this.data.clipBanner;
    if (!text) return;
    try { wx.setStorageSync(DISMISSED_CLIP_KEY, hash); } catch {}
    this.setData({ 'clipBanner.show': false });
    await this.runAgentIngest({ inputType: 'clipboard', text }, 'AI 正在读取剪贴板并对照课表排程…');
  },
  onDockInput(e: any) {
    this.setData({ dockText: e.detail.value });
  },
  async sendDockText() {
    const text = (this.data.dockText || '').trim();
    if (!text) return;
    if (text.length < 2) {
      message('请至少输入 2 个字');
      return;
    }
    this.setData({ dockText: '' });
    await this.runAgentIngest({ inputType: 'text', text }, 'AI 正在对照课表为您排程…');
  },
  openAttachMenu() {
    wx.showActionSheet({
      itemList: ['从微信聊天选 PDF（≤8MB）', '从微信聊天选截图/图片', '相册或拍照识别'],
      success: async (res: any) => {
        if (res.tapIndex === 0) await this.pickChatPdf();
        else if (res.tapIndex === 1) await this.pickChatImage();
        else if (res.tapIndex === 2) await this.pickCameraImage();
      },
    });
  },
  async pickChatPdf() {
    if (!this.ensureCloudAuth()) return;
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['pdf'],
      success: async (choice: any) => {
        const file = choice.tempFiles?.[0];
        if (!file || !/\.pdf$/i.test(file.name || file.path || '')) {
          message('请选择 PDF 文件');
          return;
        }
        if (file.size > 8 * 1024 * 1024) {
          message('PDF 不能超过 8 MB，请压缩后重试');
          return;
        }
        try {
          const base64 = await readFileBase64(file.path);
          await this.runAgentIngest(
            { inputType: 'pdf', pdfBase64: `data:application/pdf;base64,${base64}` },
            '正在读取 PDF 并对照课表为您排程…',
          );
        } catch (e) {
          message(e);
        }
      },
      fail: () => {},
    });
  },
  async pickChatImage() {
    if (!this.ensureCloudAuth()) return;
    wx.chooseMessageFile({
      count: 1,
      type: 'image',
      success: async (choice: any) => {
        const file = choice.tempFiles?.[0];
        if (!file) return;
        await this.ingestImageFile(file.path, file.size);
      },
      fail: () => {},
    });
  },
  async pickCameraImage() {
    if (!this.ensureCloudAuth()) return;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: async (media: any) => {
        const file = media.tempFiles?.[0];
        if (!file) return;
        await this.ingestImageFile(file.tempFilePath, file.size);
      },
      fail: () => {},
    });
  },
  async ingestImageFile(filePath: string, size: number) {
    if (size > 4 * 1024 * 1024) {
      message('图片不能超过 4 MB，请压缩后重试');
      return;
    }
    const ext = filePath.split('.').pop()?.toLowerCase() || 'jpg';
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    try {
      const base64 = await readFileBase64(filePath);
      await this.runAgentIngest(
        { inputType: 'image', imageDataUrl: `data:${mime};base64,${base64}` },
        '正在识别图片并对照课表为您排程…',
      );
    } catch (e) {
      message(e);
    }
  },
  voicePlaceholder() {
    message('语音互动即将上线，当前支持文字/粘贴/PDF/截图');
  },
  ensureCloudAuth(): boolean {
    if (!isApiBaseAllowed()) {
      wx.showModal({
        title: 'AI 智能整理尚未配置',
        content: '配置云端服务地址后可使用 AI 自动排程。你仍可进入「识别通知」使用本机规则。',
        showCancel: false,
      });
      return false;
    }
    if (!session.get()) {
      wx.navigateTo({ url: '/pages/login/index' });
      return false;
    }
    return true;
  },
  async runAgentIngest(
    payload: { inputType: 'text' | 'clipboard' | 'image' | 'pdf' | 'voice'; text?: string; imageDataUrl?: string; pdfBase64?: string },
    loadingText: string,
  ) {
    if (!this.ensureCloudAuth()) return;
    this.setData({
      drawerVisible: true,
      drawerLoading: true,
      drawerLoadingText: loadingText,
      drawerError: '',
      drawerSession: null,
      drawerDone: false,
      drawerConfirmedCount: 0,
      drawerConfirmedItems: [],
    });
    try {
      const res = await ingestTeacherAgent(payload);
      this.setData({ drawerLoading: false, drawerSession: res.session });
    } catch (e) {
      if (e instanceof APIError && e.status === 401) {
        session.clear();
        this.setData({ drawerVisible: false, drawerLoading: false });
        wx.navigateTo({ url: '/pages/login/index' });
        return;
      }
      this.setData({
        drawerLoading: false,
        drawerError: e instanceof Error ? e.message : 'AI 整理失败，请稍后重试',
      });
    }
  },
  async onDrawerRefine(e: any) {
    const currentSession = this.data.drawerSession;
    if (!currentSession?.id) return;
    const { questionId, targetTempId, action, userMessage } = e.detail || {};
    this.setData({ drawerRefineBusy: true, drawerError: '' });
    try {
      const res = await refineTeacherAgent({
        sessionId: currentSession.id,
        questionId,
        targetTempId,
        action,
        userMessage,
      });
      this.setData({ drawerSession: res.session });
    } catch (err) {
      if (err instanceof APIError && err.status === 401) {
        session.clear();
        wx.navigateTo({ url: '/pages/login/index' });
        return;
      }
      this.setData({ drawerError: err instanceof Error ? err.message : '微调失败，请重试' });
    } finally {
      this.setData({ drawerRefineBusy: false });
    }
  },
  async onDrawerConfirm(e: any) {
    const { sessionId, drafts } = e.detail || {};
    if (!sessionId || !Array.isArray(drafts)) return;
    this.setData({ drawerConfirming: true, drawerError: '' });
    try {
      const res = await confirmTeacherAgent({ sessionId, drafts });
      teacherStore.applyConfirmedState(res.revision, res.addedItems || []);
      this.setData({
        drawerConfirming: false,
        drawerDone: true,
        drawerConfirmedCount: (res.addedItems || []).length,
        drawerConfirmedItems: res.addedItems || [],
      });
      this.render();
    } catch (err) {
      if (err instanceof APIError && err.status === 401) {
        session.clear();
        wx.navigateTo({ url: '/pages/login/index' });
        return;
      }
      this.setData({
        drawerConfirming: false,
        drawerError: err instanceof Error ? err.message : '确认入库失败，请重试',
      });
    }
  },
  closeDrawer() {
    this.setData({ drawerVisible: false, drawerError: '', drawerDone: false });
  },
  async exportItemToCalendar(e: any) {
    const id = e.currentTarget.dataset.id;
    const item = teacherStore.state().items.find(i => i.id === id);
    if (item) await addEventToPhoneCalendar(item);
  },
  goSettings() {
    wx.switchTab({ url: '/pages/settings/index' });
  },
  tab(e: any) {
    this.setData({ tab: e.currentTarget.dataset.tab });
    this.render();
  },
  sort() {
    this.setData({ sort: this.data.sort === 'time' ? 'priority' : 'time' });
    this.render();
  },
  add() { go('item'); },
  incident() { go('incident'); },
  meeting() { go('meeting'); },
  import() { wx.navigateTo({ url: '/pages/import/index' }); },
  edit(e: any) { go('item', e.currentTarget.dataset.id); },
  student(e: any) { go('student', e.currentTarget.dataset.id); },
  event(e: any) { go('incident', e.currentTarget.dataset.id); },
  toggle(e: any) {
    try {
      teacherStore.toggle(e.currentTarget.dataset.id);
      this.render();
    } catch (err) {
      message(err);
    }
  },
  remind(e: any) {
    const state = teacherStore.state();
    try {
      teacherStore.commit({
        ...state,
        items: state.items.map(i => (i.id === e.currentTarget.dataset.id ? { ...i, remind: !i.remind } : i)),
      });
      this.render();
      message(teacherStore.syncState().ready ? '提醒设置已同步云端' : '已保存提醒偏好；微信推送未连接');
    } catch (err) {
      message(err);
    }
  },
  archives() { wx.switchTab({ url: '/pages/archive/index' }); },
  schedule(e: any) {
    const date = e.currentTarget.dataset.date || teacherToday();
    wx.setStorageSync('banzhu.calendar.focus', date);
    wx.switchTab({ url: '/pages/calendar/index' });
  },
  students() { wx.switchTab({ url: '/pages/students/index' }); },
  summary() {
    wx.setStorageSync('banzhu.archive.tab', 'summary');
    wx.switchTab({ url: '/pages/archive/index' });
  },
  meetingArchives() {
    wx.setStorageSync('banzhu.archive.tab', 'meetings');
    wx.switchTab({ url: '/pages/archive/index' });
  },
  async clearDemo() {
    if (!(await confirm('清空示例资料？', '只清除标记为示例的数据，保留你自己创建的工作和档案。'))) return;
    const s = teacherStore.state();
    try {
      teacherStore.commit({
        ...s,
        items: s.items
          .filter(x => !x.id.startsWith('demo-'))
          .map(x => ({
            ...x,
            studentId: x.studentId?.startsWith('demo-') ? undefined : x.studentId,
            source: x.source && /^(care|incident|meeting):demo-/.test(x.source) ? undefined : x.source,
          })),
        students: s.students.filter(x => !x.id.startsWith('demo-')),
        incidents: s.incidents
          .filter(x => !x.id.startsWith('demo-'))
          .map(x => ({ ...x, studentId: x.studentId?.startsWith('demo-') ? undefined : x.studentId })),
        meetings: s.meetings.filter(x => !x.id.startsWith('demo-')),
      });
      this.render();
    } catch (e) {
      message(e);
    }
  },
});
