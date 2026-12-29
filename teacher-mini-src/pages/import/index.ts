import { teacherStore, message, categoryNames } from '../../store';
import { teacherMiniConfig } from '../../config';
import {
  ingestTeacherAgent,
  refineTeacherAgent,
  confirmTeacherAgent,
  isApiBaseAllowed,
  session,
  APIError,
} from '../../api';
import { recognizeWorkSchedule, scheduleDetails, isTeacherDate, teacherToday, teacherId, type WorkItem } from '../../core/teacher';
import type { AgentSession } from '../../helpers';

const categories = Object.entries(categoryNames).map(([value, label]) => ({ value, label }));
const editableDrafts = (items: any[]) =>
  items.map((d, index) => ({
    ...d,
    draftId: 'draft-' + index,
    selected: true,
    categoryIndex: Math.max(0, categories.findIndex(c => c.value === d.category)),
  }));
const draftDetails = (d: any) =>
  [...new Set(`${scheduleDetails(d)}；${d.notes || ''}`.split('；').map((x: string) => x.trim()).filter(Boolean))].join('；');

Page({
  back() { wx.navigateBack(); },
  data: {
    schedule: false,
    text: '',
    sourceName: '',
    sourceType: '',
    baseDate: teacherToday(),
    drafts: [] as any[],
    error: '',
    busy: false,
    aiConfigured: isApiBaseAllowed(),
    ocrConfigured: !!teacherMiniConfig.ocrUrl,
    categories,
    // Shared agent-drawer state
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
  onLoad(params: any) {
    this.setData({
      schedule: params?.mode === 'week',
      aiConfigured: isApiBaseAllowed(),
      ...(isTeacherDate(params?.date) ? { baseDate: params.date } : {}),
    });
    if (params?.mode === 'week') wx.setNavigationBarTitle({ title: '周程文本识别' });
  },
  input(e: any) { this.setData({ text: e.detail.value, sourceName: '', sourceType: '', drafts: [], error: '' }); },
  date(e: any) { this.setData({ baseDate: e.detail.value, drafts: [] }); },
  clipboard() {
    wx.getClipboardData({
      success: (r: any) => this.setData({ text: r.data, sourceName: '', sourceType: '', drafts: [], error: '' }),
      fail: () => message('没有读取剪贴板，请直接粘贴文字'),
    });
  },
  sample() {
    this.setData({
      text: '周一 08:00 班主任例会\n周二 16:00 开展班会：学会倾听\n周三 14:30 学生访谈\n周五 17:00前提交班级活动总结，重要',
      sourceName: '',
      sourceType: '',
      drafts: [],
    });
  },
  // Local zero-network fallback parser
  parse() {
    try {
      if (this.data.text.trim().length < 2) throw new Error('请先粘贴通知或周程文字');
      const drafts = editableDrafts(recognizeWorkSchedule(this.data.text, this.data.baseDate));
      if (!drafts.length) throw new Error('未识别到会议、活动、研讨、公开课等相关安排，无关内容已排除');
      this.setData({ drafts, error: '' });
    } catch (e) {
      this.setData({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  async runAgent(
    payload: { inputType: 'text' | 'clipboard' | 'image' | 'pdf'; text?: string; imageDataUrl?: string; pdfBase64?: string },
    loadingText: string,
  ) {
    this.setData({
      busy: true,
      error: '',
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
      const result = await ingestTeacherAgent(payload);
      this.setData({ drawerLoading: false, drawerSession: result.session });
    } catch (e) {
      if (e instanceof APIError && e.status === 401) {
        session.clear();
        this.setData({ drawerVisible: false, drawerLoading: false });
        wx.navigateTo({ url: '/pages/login/index' });
        return;
      }
      this.setData({
        drawerLoading: false,
        drawerError: e instanceof Error ? e.message : 'AI 整理失败，可使用本机规则',
        error: e instanceof Error ? e.message : 'AI 整理失败，可使用本机规则',
      });
    } finally {
      this.setData({ busy: false });
    }
  },
  async aiParse() {
    if (this.data.busy) return;
    if (this.data.text.trim().length < 2) { this.setData({ error: '请先粘贴通知或周程文字' }); return; }
    if (this.data.text.length > 12000) { this.setData({ error: 'AI 文字整理最多 12000 字，请分批整理或使用本机规则' }); return; }
    if (!isApiBaseAllowed()) {
      wx.showModal({
        title: 'AI 文字整理尚未配置',
        content: '目前可使用本机规则整理，文字不会发送到外部服务。正式 AI 服务需要配置 HTTPS 接口和微信登录。',
        showCancel: false,
      });
      return;
    }
    if (!session.get()) { wx.navigateTo({ url: '/pages/login/index' }); return; }
    await this.runAgent({ inputType: 'text', text: this.data.text }, 'AI 正在对照课表为您排程…');
  },
  async vlmImage() {
    if (this.data.busy) return;
    if (!isApiBaseAllowed()) {
      wx.showModal({
        title: 'VLM 图片整理尚未配置',
        content: '目前可使用本机规则或已配置的 OCR。正式 VLM 服务需要配置 HTTPS 接口和微信登录。',
        showCancel: false,
      });
      return;
    }
    if (!session.get()) { wx.navigateTo({ url: '/pages/login/index' }); return; }
    wx.showModal({
      title: '上传图片给 AI 智能整理？',
      content: '图片将发送至服务端配置的模型，一次调用直接生成可微调草稿。请先遮挡无关学生信息，确认后才会入库。',
      success: (r: any) => {
        if (!r.confirm) return;
        wx.chooseMedia({
          count: 1,
          mediaType: ['image'],
          sourceType: ['album', 'camera'],
          success: async (media: any) => {
            const file = media.tempFiles[0];
            if (file.size > 4 * 1024 * 1024) {
              this.setData({ error: '图片不能超过 4 MB，请压缩后重试' });
              return;
            }
            const extension = file.tempFilePath.split('.').pop()?.toLowerCase();
            if (!['png', 'jpg', 'jpeg', 'webp'].includes(extension || '')) {
              this.setData({ error: '请选择 PNG、JPEG 或 WebP 图片' });
              return;
            }
            try {
              const base64 = await new Promise<string>((resolve, reject) =>
                wx.getFileSystemManager().readFile({
                  filePath: file.tempFilePath,
                  encoding: 'base64',
                  success: (res: any) => resolve(res.data),
                  fail: () => reject(new Error('图片读取失败，请重新选择')),
                }),
              );
              const mime = extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : 'image/jpeg';
              this.setData({ sourceName: file.tempFilePath.split('/').pop() || '通知图片', sourceType: 'image' });
              await this.runAgent(
                { inputType: 'image', imageDataUrl: `data:${mime};base64,${base64}` },
                '正在识别图片并对照课表为您排程…',
              );
            } catch (e) {
              this.setData({ error: e instanceof Error ? e.message : '图片读取失败' });
            }
          },
        });
      },
    });
  },
  async pdf() {
    if (this.data.busy) return;
    if (!isApiBaseAllowed()) {
      wx.showModal({
        title: 'PDF 整理尚未配置',
        content: '目前可粘贴文字、使用本机规则或已配置的图片识别。PDF 服务需要配置 HTTPS 接口和微信登录。',
        showCancel: false,
      });
      return;
    }
    if (!session.get()) { wx.navigateTo({ url: '/pages/login/index' }); return; }
    wx.showModal({
      title: '上传 PDF 智能整理周程？',
      content: 'PDF 将上传至服务端提取文字后调用智能体排程，原文件不保存。最大 8 MB / 20 页，扫描件请改用图片。请先遮挡无关学生信息。',
      success: (r: any) => {
        if (!r.confirm) return;
        wx.chooseMessageFile({
          count: 1,
          type: 'file',
          extension: ['pdf'],
          success: async (choice: any) => {
            const file = choice.tempFiles[0];
            if (!file || !/\.pdf$/i.test(file.name || file.path || '')) {
              this.setData({ error: '请选择 PDF 文件' });
              return;
            }
            if (file.size > 8 * 1024 * 1024) {
              this.setData({ error: 'PDF 不能超过 8 MB，请压缩后重试' });
              return;
            }
            try {
              const base64 = await new Promise<string>((resolve, reject) =>
                wx.getFileSystemManager().readFile({
                  filePath: file.path,
                  encoding: 'base64',
                  success: (res: any) => resolve(res.data),
                  fail: () => reject(new Error('PDF 读取失败，请重新选择')),
                }),
              );
              this.setData({ sourceName: file.name || file.path.split('/').pop() || '周程.pdf', sourceType: 'pdf' });
              await this.runAgent(
                { inputType: 'pdf', pdfBase64: `data:application/pdf;base64,${base64}` },
                '正在读取 PDF 并对照课表为您排程…',
              );
            } catch (e) {
              this.setData({ error: e instanceof Error ? e.message : 'PDF 读取失败' });
            }
          },
          fail: () => {},
        });
      },
    });
  },
  async image() {
    if (!teacherMiniConfig.ocrUrl) {
      wx.showModal({
        title: '图片识别服务尚未配置',
        content: '目前可以粘贴通知或周程文字进行识别。图片文字识别需要连接 HTTPS OCR 服务，配置后才会上传和识别图片。',
        showCancel: false,
      });
      return;
    }
    wx.showModal({
      title: '上传图片识别文字？',
      content: '图片将发送到你配置的 OCR 服务。请先遮挡与工作无关的学生个人信息。',
      success: (r: any) => {
        if (!r.confirm) return;
        wx.chooseMedia({
          count: 1,
          mediaType: ['image'],
          sourceType: ['album', 'camera'],
          success: (media: any) => {
            this.setData({ busy: true, error: '' });
            wx.uploadFile({
              url: teacherMiniConfig.ocrUrl,
              filePath: media.tempFiles[0].tempFilePath,
              name: 'image',
              success: (response: any) => {
                try {
                  if (response.statusCode < 200 || response.statusCode >= 300) throw new Error('图片识别服务返回错误');
                  const result = JSON.parse(response.data);
                  if (typeof result.text !== 'string' || !result.text.trim()) throw new Error('没有识别到文字，请更换清晰图片或粘贴文字');
                  this.setData({ text: result.text, sourceName: media.tempFiles[0].tempFilePath.split('/').pop() || '通知图片', sourceType: 'image', drafts: [] });
                  message('文字已识别，请核对后生成草稿');
                } catch (e) {
                  this.setData({ error: e instanceof Error ? e.message : '图片识别结果格式不正确' });
                }
              },
              fail: () => this.setData({ error: '图片识别连接失败，请检查服务地址和微信合法域名配置' }),
              complete: () => this.setData({ busy: false }),
            });
          },
        });
      },
    });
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
    } catch (err) {
      if (err instanceof APIError && err.status === 401) {
        session.clear();
        wx.navigateTo({ url: '/pages/login/index' });
        return;
      }
      this.setData({ drawerConfirming: false, drawerError: err instanceof Error ? err.message : '确认入库失败，请重试' });
    }
  },
  closeDrawer() {
    this.setData({ drawerVisible: false, drawerError: '', drawerDone: false });
  },
  draft(e: any) { const index = Number(e.currentTarget.dataset.index); this.setData({ [`drafts[${index}].${e.currentTarget.dataset.field}`]: e.detail.value }); },
  toggle(e: any) { const index = Number(e.currentTarget.dataset.index); this.setData({ [`drafts[${index}].selected`]: !this.data.drafts[index].selected }); },
  remind(e: any) { const index = Number(e.currentTarget.dataset.index); this.setData({ [`drafts[${index}].remind`]: !!e.detail.value }); },
  category(e: any) {
    const index = Number(e.currentTarget.dataset.index);
    const value = Number(e.detail.value);
    this.setData({ [`drafts[${index}].categoryIndex`]: value, [`drafts[${index}].category`]: categories[value].value });
  },
  accept() {
    const drafts = this.data.drafts.filter((d: any) => d.selected);
    const s = teacherStore.state();
    try {
      if (!drafts.length) throw new Error('请至少选择一项工作');
      if (drafts.some((d: any) => !d.title.trim() || !d.date)) throw new Error('请逐项补充事项名称和日期，再确认导入');
      const tasks: WorkItem[] = [];
      let duplicate = 0;
      for (const d of drafts) {
        if ([...s.items, ...tasks].some(i => i.title.trim() === d.title.trim() && i.date === d.date && i.time === d.time && i.notes === draftDetails(d))) {
          duplicate++;
          continue;
        }
        tasks.push({
          id: teacherId(),
          title: d.title.trim(),
          date: d.date,
          time: d.time,
          priority: d.priority,
          category: d.category,
          status: 'pending',
          remind: d.remind,
          remindBefore: d.category === 'exam' ? 1440 : 0,
          notes: draftDetails(d),
          createdAt: new Date().toISOString(),
          source: ((this.data.sourceName ? `${this.data.sourceType === 'pdf' ? 'PDF通知' : this.data.sourceType === 'image' ? '图片通知' : '文档通知'}：${this.data.sourceName}\n` : '') + this.data.text).slice(0, 1000),
        });
      }
      if (!tasks.length) throw new Error('所选工作已存在，未重复导入');
      teacherStore.commit({ ...s, items: [...s.items, ...tasks] });
      wx.showModal({
        title: `已导入 ${tasks.length} 项工作`,
        content: `已同步进入日程和待办。${duplicate ? `跳过 ${duplicate} 项重复工作。` : ''}`,
        showCancel: false,
        success: () => wx.navigateBack(),
      });
    } catch (e) {
      this.setData({ error: e instanceof Error ? e.message : String(e) });
    }
  },
});
