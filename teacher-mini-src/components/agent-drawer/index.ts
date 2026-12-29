import { categoryNames, addEventToPhoneCalendar, savedTemplateId, message } from '../../store';
import { REMIND_BEFORE_OPTIONS } from '../../helpers';
import type { AgentDraftItem, AgentQuestion } from '../../helpers';

function decorateDraft(d: AgentDraftItem) {
  const remindIdx = REMIND_BEFORE_OPTIONS.findIndex(o => o.value === (d.remindBefore ?? 30));
  return {
    ...d,
    categoryName: categoryNames[d.category] || '日常工作',
    remindIndex: remindIdx >= 0 ? remindIdx : 2,
    remindLabel: REMIND_BEFORE_OPTIONS[remindIdx >= 0 ? remindIdx : 2].label,
    hasConflicts: Array.isArray(d.conflicts) && d.conflicts.length > 0,
  };
}

Component({
  properties: {
    visible: { type: Boolean, value: false },
    loading: { type: Boolean, value: false },
    loadingText: { type: String, value: 'AI 正在对照课表为您排程…' },
    error: { type: String, value: '' },
    session: { type: Object, value: null },
    refineBusy: { type: Boolean, value: false },
    confirming: { type: Boolean, value: false },
    done: { type: Boolean, value: false },
    confirmedCount: { type: Number, value: 0 },
    confirmedItems: { type: Array, value: [] },
  },
  data: {
    localDrafts: [] as any[],
    questions: [] as AgentQuestion[],
    summary: '',
    refineInput: '',
    remindOptions: REMIND_BEFORE_OPTIONS,
  },
  observers: {
    session(val: any) {
      if (!val) {
        this.setData({ localDrafts: [], questions: [], summary: '' });
        return;
      }
      const drafts = Array.isArray(val.drafts) ? val.drafts.map(decorateDraft) : [];
      const questions = Array.isArray(val.questions) ? val.questions : [];
      this.setData({
        localDrafts: drafts,
        questions,
        summary: typeof val.summary === 'string' ? val.summary : '',
      });
    },
  },
  methods: {
    noop() {},
    close() {
      this.setData({ refineInput: '' });
      this.triggerEvent('close');
    },
    editField(e: any) {
      const index = Number(e.currentTarget.dataset.index);
      const field = String(e.currentTarget.dataset.field || '');
      const value = e.detail.value;
      if (!Number.isInteger(index) || !this.data.localDrafts[index]) return;
      this.setData({ [`localDrafts[${index}].${field}`]: value });
    },
    toggleRemind(e: any) {
      const index = Number(e.currentTarget.dataset.index);
      if (!Number.isInteger(index) || !this.data.localDrafts[index]) return;
      this.setData({ [`localDrafts[${index}].remind`]: !!e.detail.value });
    },
    pickRemindBefore(e: any) {
      const index = Number(e.currentTarget.dataset.index);
      const optionIndex = Number(e.detail.value);
      const option = REMIND_BEFORE_OPTIONS[optionIndex];
      if (!Number.isInteger(index) || !option || !this.data.localDrafts[index]) return;
      this.setData({
        [`localDrafts[${index}].remindIndex`]: optionIndex,
        [`localDrafts[${index}].remindBefore`]: option.value,
        [`localDrafts[${index}].remindLabel`]: option.label,
        [`localDrafts[${index}].remind`]: true,
      });
    },
    removeDraft(e: any) {
      const index = Number(e.currentTarget.dataset.index);
      if (!Number.isInteger(index)) return;
      const next = this.data.localDrafts.filter((_: any, i: number) => i !== index);
      this.setData({ localDrafts: next });
    },
    tapOption(e: any) {
      if (this.data.refineBusy || this.data.confirming) return;
      const { questionId, targetTempId, action } = e.currentTarget.dataset;
      if (!action) return;
      this.triggerEvent('refine', {
        questionId: questionId || undefined,
        targetTempId: targetTempId || undefined,
        action,
      });
    },
    onRefineInput(e: any) {
      this.setData({ refineInput: e.detail.value });
    },
    sendRefine() {
      const text = (this.data.refineInput || '').trim();
      if (!text || this.data.refineBusy || this.data.confirming) return;
      this.setData({ refineInput: '' });
      this.triggerEvent('refine', { userMessage: text });
    },
    async confirmAll() {
      if (this.data.confirming || this.data.loading) return;
      const session = this.properties.session as any;
      if (!session?.id) return;
      const drafts = this.data.localDrafts;
      if (!drafts.length) {
        message('请至少保留一条待确认事项');
        return;
      }
      if (drafts.some((d: any) => !String(d.title || '').trim())) {
        message('请补充事项标题后再确认');
        return;
      }
      // Best-effort subscribe message authorization (never blocks confirmation flow).
      const tmpl = savedTemplateId();
      if (tmpl && typeof wx.requestSubscribeMessage === 'function') {
        await new Promise<void>(resolve => {
          wx.requestSubscribeMessage({
            tmplIds: [tmpl],
            complete: () => resolve(),
          });
        });
      }
      const cleanDrafts = drafts.map((d: any) => ({
        tempId: d.tempId,
        title: String(d.title || '').trim(),
        date: d.date || '',
        time: d.time || '',
        ...(d.endDate ? { endDate: d.endDate } : {}),
        priority: d.priority || 'medium',
        category: d.category || 'daily',
        status: d.status || 'pending',
        remind: !!d.remind,
        remindBefore: Number.isInteger(d.remindBefore) ? d.remindBefore : 30,
        notes: typeof d.notes === 'string' ? d.notes : '',
        ...(d.durationMinutes ? { durationMinutes: d.durationMinutes } : {}),
        ...(d.location ? { location: d.location } : {}),
        ...(d.reason ? { reason: d.reason } : {}),
        ...(d.linkedToTempId ? { linkedToTempId: d.linkedToTempId } : {}),
        ...(typeof d.isLocked === 'boolean' ? { isLocked: d.isLocked } : {}),
        ...(typeof d.needsReview === 'boolean' ? { needsReview: d.needsReview } : {}),
      }));
      this.triggerEvent('confirm', { sessionId: session.id, drafts: cleanDrafts });
    },
    async syncToPhoneCalendar() {
      const items = (this.properties.confirmedItems || []) as any[];
      const target = items.find(i => i.date && i.priority === 'high') || items.find(i => i.date) || items[0];
      if (!target) {
        message('暂无可写入手机日历的日程');
        return;
      }
      await addEventToPhoneCalendar(target);
    },
  },
});
