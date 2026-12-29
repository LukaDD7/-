import { visitTeacherPage, backTeacherPage, teacherStore, message, confirm } from '../../store';
import { createTeacherState, teacherId, QUOTE_COUNT } from '../../core/teacher';
import { teacherMiniConfig } from '../../config';
import {
  call,
  session,
  isApiBaseAllowed,
  saveTeacherProfile,
  refreshTeacherHabits,
  parseTeacherTimetable,
  fetchTeacherReminders,
} from '../../api';
import {
  DEFAULT_PREFERENCES,
  ROLE_TAG_PRESETS,
  REMIND_BEFORE_OPTIONS,
  WEEKDAY_NAMES,
  groupTimetableByWeekday,
} from '../../helpers';
import type { TimetableSlot } from '../../helpers';

const weekdays = [
  { value: 1, label: '每周一' },
  { value: 2, label: '每周二' },
  { value: 3, label: '每周三' },
  { value: 4, label: '每周四' },
  { value: 5, label: '每周五' },
  { value: 6, label: '每周六' },
  { value: 7, label: '每周日' },
];

function readBase64(path: string): Promise<string> {
  return new Promise((resolve, reject) =>
    wx.getFileSystemManager().readFile({
      filePath: path,
      encoding: 'base64',
      success: (r: any) => resolve(r.data),
      fail: () => reject(new Error('文件读取失败')),
    }),
  );
}

Page({
  back() { backTeacherPage(); },
  data: {
    form: {} as any,
    weekdays,
    dayIndex: 0,
    error: '',
    templateId: teacherMiniConfig.subscribeTemplateId,
    quoteCount: QUOTE_COUNT,
    shownQuotes: 0,
    aiConfigured: isApiBaseAllowed(),
    signedIn: false,
    // Sprint 2 profile, timetable, habits, sync & reminders
    rolePresetOptions: [] as { tag: string; selected: boolean }[],
    customTags: [] as string[],
    customTagInput: '',
    timetableGroups: [] as { weekday: number; label: string; slots: TimetableSlot[] }[],
    fixedTimetable: [] as TimetableSlot[],
    newSlot: { weekdayIndex: 0, startTime: '08:00', endTime: '08:45', title: '', location: '' },
    showPasteTimetable: false,
    timetablePasteText: '',
    parsedSlotsPreview: [] as TimetableSlot[],
    timetableBusy: false,
    prefs: { ...DEFAULT_PREFERENCES },
    remindOptions: REMIND_BEFORE_OPTIONS,
    remindIndex: 2,
    habitSummary: '',
    habitBusy: false,
    profileBusy: false,
    syncBusy: false,
    syncInfo: { revision: 0, lastSyncedAt: '', label: '本机保存' },
    reminderCount: 0,
    remindersPreview: [] as any[],
  },
  onShow() {
    this.setData({ canGoBack: visitTeacherPage('/pages/settings/index') });
    this.loadAll();
    if (teacherStore.syncState().ready) {
      this.refreshCloudStatus();
    }
  },
  loadAll() {
    const s = teacherStore.state();
    const profile = teacherStore.profile();
    let template = teacherMiniConfig.subscribeTemplateId;
    try { template = wx.getStorageSync('qinghe.teacher.subscribe-template') || template; } catch {}

    const roleSet = new Set(profile.roleTags || []);
    const rolePresetOptions = ROLE_TAG_PRESETS.map(tag => ({ tag, selected: roleSet.has(tag) }));
    const customTags = (profile.roleTags || []).filter(tag => !ROLE_TAG_PRESETS.includes(tag));
    const remindIdx = REMIND_BEFORE_OPTIONS.findIndex(o => o.value === (profile.preferences?.defaultRemindBefore ?? 30));
    const sync = teacherStore.syncState();
    const syncLabel = sync.ready
      ? (sync.lastError ? `同步异常：${sync.lastError}` : `云端已同步 · 版本 v${sync.revision}`)
      : '未登录云端（当前仅本机缓存）';

    this.setData({
      form: { ...s.settings },
      dayIndex: Math.max(0, weekdays.findIndex(d => d.value === s.settings.meetingReminderDay)),
      error: teacherStore.error(),
      shownQuotes: new Set(Object.values(s.quoteHistory)).size,
      templateId: template,
      aiConfigured: isApiBaseAllowed(),
      signedIn: !!session.get(),
      rolePresetOptions,
      customTags,
      fixedTimetable: profile.fixedTimetable || [],
      timetableGroups: groupTimetableByWeekday(profile.fixedTimetable || []),
      prefs: { ...DEFAULT_PREFERENCES, ...(profile.preferences || {}) },
      remindIndex: remindIdx >= 0 ? remindIdx : 2,
      habitSummary: profile.habitSummary || '',
      syncInfo: {
        revision: sync.revision,
        lastSyncedAt: sync.lastSyncedAt ? sync.lastSyncedAt.slice(0, 16).replace('T', ' ') : '',
        label: syncLabel,
      },
    });
  },
  async refreshCloudStatus() {
    try {
      const rem = await fetchTeacherReminders();
      const list = Array.isArray(rem?.reminders) ? rem.reminders : [];
      const pending = list.filter((r: any) => r.status === 'pending' || r.status === 'sending');
      this.setData({ reminderCount: pending.length, remindersPreview: pending.slice(0, 5) });
    } catch {}
  },
  async syncNow() {
    if (!this.ensureSignedIn()) return;
    this.setData({ syncBusy: true });
    try {
      await teacherStore.flushPendingSync();
      const res = await teacherStore.syncFromCloud();
      this.loadAll();
      await this.refreshCloudStatus();
      message(res.synced ? '云端同步完成' : (res.error || '同步失败'));
    } finally {
      this.setData({ syncBusy: false });
    }
  },
  ensureSignedIn(): boolean {
    if (!isApiBaseAllowed()) {
      wx.showModal({
        title: 'AI 与云端服务尚未配置',
        content: '配置服务地址后可使用云端同步、课表识别与 AI 习惯总结。',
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
  currentRoleTags(): string[] {
    const selectedPresets = this.data.rolePresetOptions.filter(o => o.selected).map(o => o.tag);
    return [...selectedPresets, ...this.data.customTags];
  },
  togglePresetTag(e: any) {
    const index = Number(e.currentTarget.dataset.index);
    const current = this.data.rolePresetOptions[index];
    if (!current) return;
    this.setData({ [`rolePresetOptions[${index}].selected`]: !current.selected });
  },
  onCustomTagInput(e: any) { this.setData({ customTagInput: e.detail.value }); },
  addCustomTag() {
    const tag = (this.data.customTagInput || '').trim().slice(0, 20);
    if (!tag) return;
    if (this.currentRoleTags().includes(tag)) {
      this.setData({ customTagInput: '' });
      return;
    }
    this.setData({ customTags: [...this.data.customTags, tag], customTagInput: '' });
  },
  removeCustomTag(e: any) {
    const index = Number(e.currentTarget.dataset.index);
    this.setData({ customTags: this.data.customTags.filter((_: string, i: number) => i !== index) });
  },
  prefInput(e: any) {
    const field = e.currentTarget.dataset.field;
    const raw = e.detail.value;
    const value = field === 'bufferMinutes' ? Math.max(0, Math.min(120, Number(raw) || 0)) : raw;
    this.setData({ [`prefs.${field}`]: value });
  },
  pickDefaultRemind(e: any) {
    const index = Number(e.detail.value);
    const opt = REMIND_BEFORE_OPTIONS[index];
    if (!opt) return;
    this.setData({ remindIndex: index, 'prefs.defaultRemindBefore': opt.value });
  },
  onHabitInput(e: any) { this.setData({ habitSummary: e.detail.value }); },
  slotField(e: any) {
    const field = e.currentTarget.dataset.field;
    const value = field === 'weekdayIndex' ? Number(e.detail.value) : e.detail.value;
    this.setData({ [`newSlot.${field}`]: value });
  },
  addManualSlot() {
    const s = this.data.newSlot;
    const title = String(s.title || '').trim();
    if (!title) { message('请填写课程名称'); return; }
    if (s.endTime <= s.startTime) { message('下课时间必须晚于上课时间'); return; }
    const slot: TimetableSlot = {
      id: `tt-${teacherId().slice(0, 8)}`,
      weekday: weekdays[s.weekdayIndex]?.value || 1,
      startTime: s.startTime,
      endTime: s.endTime,
      title,
      ...(s.location?.trim() ? { location: s.location.trim() } : {}),
    };
    const next = [...this.data.fixedTimetable, slot];
    this.setData({
      fixedTimetable: next,
      timetableGroups: groupTimetableByWeekday(next),
      'newSlot.title': '',
      'newSlot.location': '',
    });
    message('已添加，记得点击「保存教学画像」');
  },
  removeSlot(e: any) {
    const id = e.currentTarget.dataset.id;
    const next = this.data.fixedTimetable.filter(s => s.id !== id);
    this.setData({ fixedTimetable: next, timetableGroups: groupTimetableByWeekday(next) });
  },
  togglePasteTimetable() {
    this.setData({ showPasteTimetable: !this.data.showPasteTimetable });
  },
  onTimetablePasteInput(e: any) {
    this.setData({ timetablePasteText: e.detail.value });
  },
  async parseTimetableFromText() {
    const text = (this.data.timetablePasteText || '').trim();
    if (text.length < 2) { message('请先粘贴课表内容'); return; }
    if (!this.ensureSignedIn()) return;
    this.setData({ timetableBusy: true });
    try {
      const res = await parseTeacherTimetable({ text });
      const preview = (res.slots || []).map(slot => ({ ...slot, weekdayLabel: WEEKDAY_NAMES[slot.weekday] || '' })) as any;
      this.setData({ parsedSlotsPreview: preview });
      message(`识别到 ${preview.length} 节课程，请核对后合并`);
    } catch (e) {
      message(e);
    } finally {
      this.setData({ timetableBusy: false });
    }
  },
  async parseTimetableFromImage() {
    if (!this.ensureSignedIn()) return;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: async (media: any) => {
        const file = media.tempFiles?.[0];
        if (!file) return;
        if (file.size > 4 * 1024 * 1024) { message('图片不能超过 4 MB'); return; }
        this.setData({ timetableBusy: true });
        try {
          const ext = file.tempFilePath.split('.').pop()?.toLowerCase() || 'jpg';
          const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
          const base64 = await readBase64(file.tempFilePath);
          const res = await parseTeacherTimetable({ imageDataUrl: `data:${mime};base64,${base64}` });
          const preview = (res.slots || []).map(slot => ({ ...slot, weekdayLabel: WEEKDAY_NAMES[slot.weekday] || '' })) as any;
          this.setData({ parsedSlotsPreview: preview });
          message(`识别到 ${preview.length} 节课程，请核对后合并`);
        } catch (e) {
          message(e);
        } finally {
          this.setData({ timetableBusy: false });
        }
      },
    });
  },
  async parseTimetableFromPdf() {
    if (!this.ensureSignedIn()) return;
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['pdf'],
      success: async (choice: any) => {
        const file = choice.tempFiles?.[0];
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) { message('PDF 不能超过 8 MB'); return; }
        this.setData({ timetableBusy: true });
        try {
          const base64 = await readBase64(file.path);
          const res = await parseTeacherTimetable({ pdfBase64: `data:application/pdf;base64,${base64}` });
          const preview = (res.slots || []).map(slot => ({ ...slot, weekdayLabel: WEEKDAY_NAMES[slot.weekday] || '' })) as any;
          this.setData({ parsedSlotsPreview: preview });
          message(`识别到 ${preview.length} 节课程，请核对后合并`);
        } catch (e) {
          message(e);
        } finally {
          this.setData({ timetableBusy: false });
        }
      },
    });
  },
  async applyParsedTimetable() {
    const clean = this.data.parsedSlotsPreview.map((s: any) => ({
      id: s.id,
      weekday: s.weekday,
      startTime: s.startTime,
      endTime: s.endTime,
      title: s.title,
      ...(s.location ? { location: s.location } : {}),
    }));
    const merged = [...this.data.fixedTimetable, ...clean];
    this.setData({
      fixedTimetable: merged,
      timetableGroups: groupTimetableByWeekday(merged),
      parsedSlotsPreview: [],
      showPasteTimetable: false,
      timetablePasteText: '',
    });
    await this.saveProfile();
  },
  cancelParsedTimetable() {
    this.setData({ parsedSlotsPreview: [] });
  },
  async saveProfile() {
    const profile = {
      roleTags: this.currentRoleTags(),
      fixedTimetable: this.data.fixedTimetable,
      preferences: this.data.prefs,
      habitSummary: (this.data.habitSummary || '').slice(0, 800),
    };
    teacherStore.setProfile(profile);
    if (!teacherStore.syncState().ready) {
      message('已保存到本机，登录后自动同步云端');
      return;
    }
    this.setData({ profileBusy: true });
    try {
      const saved = await saveTeacherProfile(profile);
      teacherStore.setProfile(saved);
      this.loadAll();
      message('教学画像与课表已同步云端');
    } catch (e) {
      message(e);
    } finally {
      this.setData({ profileBusy: false });
    }
  },
  async refreshHabits() {
    if (!this.ensureSignedIn()) return;
    this.setData({ habitBusy: true });
    try {
      const res = await refreshTeacherHabits();
      if (res.profile) teacherStore.setProfile(res.profile);
      this.setData({ habitSummary: res.habitSummary || '' });
      message(res.updated ? `已根据 ${res.processedCount} 条调整更新习惯总结` : '暂无新的调整记录，未消耗 AI 额度');
    } catch (e) {
      message(e);
    } finally {
      this.setData({ habitBusy: false });
    }
  },
  input(e: any) { this.setData({ ['form.' + e.currentTarget.dataset.field]: e.detail.value }); },
  day(e: any) {
    const index = Number(e.detail.value);
    this.setData({ dayIndex: index, 'form.meetingReminderDay': weekdays[index].value });
  },
  save() {
    try {
      const f = this.data.form as any;
      if (!f.teacherName.trim() || !f.className.trim() || !f.termName.trim()) {
        throw new Error('请填写教师称呼、班级与学期');
      }
      if (!f.termStart) throw new Error('请选择学期开始日期');
      teacherStore.commit({
        ...teacherStore.state(),
        settings: { ...f, teacherName: f.teacherName.trim(), className: f.className.trim(), termName: f.termName.trim() },
      });
      this.setData({ error: '' });
      message(teacherStore.syncState().ready ? '工作台设置已保存并同步云端' : '工作台设置已保存到本机');
    } catch (e) {
      this.setData({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  login() {
    if (!isApiBaseAllowed()) {
      wx.showModal({
        title: 'AI 通知整理尚未配置',
        content: '本机规则整理无需登录。配置 HTTPS AI 服务后，可在这里进行微信登录。',
        showCancel: false,
      });
      return;
    }
    wx.navigateTo({ url: '/pages/login/index' });
  },
  async logout() {
    try { await call('/api/auth/logout', 'POST', {}); } catch (e) { message(e); return; }
    session.clear();
    this.setData({ signedIn: false, reminderCount: 0, remindersPreview: [] });
    this.loadAll();
    message('已退出 AI 通知整理账号');
  },
  template(e: any) { this.setData({ templateId: e.detail.value.trim() }); },
  subscribe() {
    const id = this.data.templateId.trim();
    if (!id) {
      wx.showModal({
        title: '微信提醒尚未接入',
        content: '需要在微信公众平台申请对应的订阅模板，并配置服务端定时任务。目前各模块只保存提醒偏好，不会发送微信消息。',
        showCancel: false,
      });
      return;
    }
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(id)) {
      message('请填写有效的微信订阅消息模板 ID');
      return;
    }
    try { wx.setStorageSync('qinghe.teacher.subscribe-template', id); } catch { message('模板 ID 保存失败'); return; }
    wx.requestSubscribeMessage({
      tmplIds: [id],
      success: (r: any) =>
        wx.showModal({
          title: r[id] === 'accept' ? '本次订阅已授权' : '本次订阅未授权',
          content: r[id] === 'accept'
            ? '已记录本次授权结果。云端定时提醒任务将按设置时间尝试发送。'
            : '你仍可正常使用待办和日程，提醒偏好会保留。',
          showCancel: false,
        }),
      fail: (e: any) => message(e.errMsg || '订阅授权失败，请核对模板和小程序 AppID'),
    });
  },
  async export() { try { await teacherStore.export(!!teacherStore.error()); } catch (e) { message(e); } },
  async import() { try { await teacherStore.import(); this.onShow(); } catch (e) { message(e); } },
  async clear() {
    if (!(await confirm('清空本机工作资料？', '这会删除当前小程序的工作、学生、访谈和事件资料。请先导出备份，此操作无法撤销。'))) return;
    try { teacherStore.replace(createTeacherState(false)); this.onShow(); message('已清空，可以开始自己的记录'); } catch (e) { message(e); }
  },
  async restoreDemo() {
    if (!(await confirm('恢复示例资料？', '示例将替换当前本机资料。请先导出备份。'))) return;
    try { teacherStore.replace(createTeacherState(true)); this.onShow(); message('已恢复示例资料'); } catch (e) { message(e); }
  },
});
