import { createTeacherState, teacherId, validateTeacherState } from '../lib/teacher.ts';
import {
  AgentDraftItemSchema,
  computeReminderTriggerAt,
  DEFAULT_TEACHER_PREFERENCES,
  DEFAULT_TEACHER_PROFILE,
  formatEventTimeText,
  TeacherProfileSchema,
} from '../lib/teacher-scheduler.ts';
import { transaction } from './access.mjs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatSession(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    inputType: row.input_type,
    normalizedText: row.normalized_text,
    summary: row.summary,
    drafts: Array.isArray(row.drafts_json) ? row.drafts_json : [],
    questions: Array.isArray(row.questions_json) ? row.questions_json : [],
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}

function extractLocationFromNotes(notes) {
  if (typeof notes !== 'string' || !notes) return '';
  const match = notes.match(/地点[:：]\s*([^\n；;，,]+)/);
  return match ? match[1].trim().slice(0, 200) : '';
}

/** Keep pending teacher_reminder_jobs in sync with active WorkItems in the workspace. */
async function syncWorkspaceReminders(client, userId, items) {
  const existing = (await client.query(
    "SELECT id, item_id, title, event_time_text, location, trigger_at FROM teacher_reminder_jobs WHERE user_id=$1 AND status='pending'",
    [userId],
  )).rows;

  const existingByItem = new Map();
  for (const row of existing) {
    const list = existingByItem.get(row.item_id) ?? [];
    list.push(row);
    existingByItem.set(row.item_id, list);
  }

  const keepJobIds = new Set();
  let createdOrKeptCount = 0;
  const now = Date.now();

  for (const item of items) {
    const triggerAt = computeReminderTriggerAt(item, now);
    if (!triggerAt) continue;
    const title = String(item.title || '').slice(0, 200);
    const eventTimeText = formatEventTimeText(item);
    const location = extractLocationFromNotes(item.notes);
    const candidates = existingByItem.get(item.id) ?? [];
    const matching = candidates.find(row =>
      !keepJobIds.has(row.id)
      && row.title === title
      && row.event_time_text === eventTimeText
      && row.location === location
      && new Date(row.trigger_at).getTime() === triggerAt.getTime(),
    );
    if (matching) {
      keepJobIds.add(matching.id);
      createdOrKeptCount++;
      continue;
    }
    await client.query(
      `INSERT INTO teacher_reminder_jobs(user_id, item_id, title, event_time_text, location, trigger_at, status)
       VALUES($1, $2, $3, $4, $5, $6, 'pending')`,
      [userId, item.id, title, eventTimeText, location, triggerAt.toISOString()],
    );
    createdOrKeptCount++;
  }

  const cancelIds = existing.filter(row => !keepJobIds.has(row.id)).map(row => row.id);
  if (cancelIds.length) {
    await client.query(
      "UPDATE teacher_reminder_jobs SET status='cancelled', updated_at=now() WHERE user_id=$1 AND status='pending' AND id = ANY($2::uuid[])",
      [userId, cancelIds],
    );
  }

  return createdOrKeptCount;
}

export async function getTeacherWorkspace(db, userId) {
  const { rows } = await db.query(
    'SELECT revision, state_json, updated_at FROM teacher_workspaces WHERE user_id=$1',
    [userId],
  );
  if (!rows.length) return { revision: 0, state: null, updatedAt: null };
  return {
    revision: rows[0].revision,
    state: rows[0].state_json,
    updatedAt: rows[0].updated_at,
  };
}

export async function saveTeacherWorkspace(db, userId, revision, state) {
  if (!Number.isInteger(revision) || revision < 0 || !validateTeacherState(state)) {
    return { status: 400, error: '教师工作台数据格式不正确' };
  }
  return transaction(db, async client => {
    let rows;
    if (revision === 0) {
      rows = (await client.query(
        `INSERT INTO teacher_workspaces(user_id, revision, state_json, updated_at)
         VALUES($1, 1, $2::jsonb, now())
         ON CONFLICT(user_id) DO NOTHING
         RETURNING revision, updated_at`,
        [userId, JSON.stringify(state)],
      )).rows;
    } else {
      rows = (await client.query(
        `UPDATE teacher_workspaces
         SET state_json=$1::jsonb, revision=revision+1, updated_at=now()
         WHERE user_id=$2 AND revision=$3
         RETURNING revision, updated_at`,
        [JSON.stringify(state), userId, revision],
      )).rows;
    }
    if (!rows.length) {
      return { status: 409, error: '其他设备已更新教师工作台，请先处理同步冲突' };
    }
    const reminderCount = await syncWorkspaceReminders(client, userId, state.items);
    return {
      status: 200,
      revision: rows[0].revision,
      updatedAt: rows[0].updated_at,
      reminderCount,
    };
  });
}

export async function getTeacherProfile(db, userId) {
  const { rows } = await db.query(
    'SELECT role_tags, fixed_timetable, preferences, habit_summary, updated_at FROM teacher_profiles WHERE user_id=$1',
    [userId],
  );
  if (!rows.length) {
    return {
      ...DEFAULT_TEACHER_PROFILE,
      preferences: {
        ...DEFAULT_TEACHER_PREFERENCES,
        preferredPrepSlots: [...DEFAULT_TEACHER_PREFERENCES.preferredPrepSlots],
      },
      updatedAt: null,
    };
  }
  const row = rows[0];
  const mergedPrefs = {
    ...DEFAULT_TEACHER_PREFERENCES,
    ...(row.preferences && typeof row.preferences === 'object' ? row.preferences : {}),
  };
  return {
    roleTags: Array.isArray(row.role_tags) ? row.role_tags : [],
    fixedTimetable: Array.isArray(row.fixed_timetable) ? row.fixed_timetable : [],
    preferences: mergedPrefs,
    habitSummary: typeof row.habit_summary === 'string' ? row.habit_summary : '',
    updatedAt: row.updated_at,
  };
}

export async function saveTeacherProfile(db, userId, input) {
  const normalizedInput = {
    roleTags: input?.roleTags ?? [],
    fixedTimetable: input?.fixedTimetable ?? [],
    preferences: {
      ...DEFAULT_TEACHER_PREFERENCES,
      ...(input?.preferences && typeof input.preferences === 'object' ? input.preferences : {}),
    },
    habitSummary: typeof input?.habitSummary === 'string' ? input.habitSummary : '',
  };
  const parsed = TeacherProfileSchema.safeParse(normalizedInput);
  if (!parsed.success) {
    return { status: 400, error: parsed.error.issues[0]?.message || '教师画像配置格式不正确' };
  }
  const profile = parsed.data;
  const { rows } = await db.query(
    `INSERT INTO teacher_profiles(user_id, role_tags, fixed_timetable, preferences, habit_summary, updated_at)
     VALUES($1, $2::jsonb, $3::jsonb, $4::jsonb, $5, now())
     ON CONFLICT(user_id) DO UPDATE SET
       role_tags=EXCLUDED.role_tags,
       fixed_timetable=EXCLUDED.fixed_timetable,
       preferences=EXCLUDED.preferences,
       habit_summary=EXCLUDED.habit_summary,
       updated_at=now()
     RETURNING updated_at`,
    [
      userId,
      JSON.stringify(profile.roleTags),
      JSON.stringify(profile.fixedTimetable),
      JSON.stringify(profile.preferences),
      profile.habitSummary,
    ],
  );
  return { status: 200, profile: { ...profile, updatedAt: rows[0].updated_at } };
}

export async function createAgentSession(db, userId, { inputType, normalizedText, summary = '', drafts = [], questions = [] }) {
  const draftsJson = JSON.stringify(drafts);
  const { rows } = await db.query(
    `INSERT INTO teacher_agent_sessions(user_id, input_type, normalized_text, summary, initial_drafts_json, drafts_json, questions_json, status, expires_at)
     VALUES($1, $2, $3, $4, $5::jsonb, $5::jsonb, $6::jsonb, 'clarifying', now() + interval '24 hours')
     RETURNING *`,
    [userId, inputType, normalizedText, summary, draftsJson, JSON.stringify(questions)],
  );
  return formatSession(rows[0]);
}

export async function getAgentSession(db, userId, sessionId) {
  if (typeof sessionId !== 'string' || !UUID_PATTERN.test(sessionId)) return null;
  const { rows } = await db.query(
    'SELECT * FROM teacher_agent_sessions WHERE id=$1 AND user_id=$2 AND expires_at > now()',
    [sessionId, userId],
  );
  return formatSession(rows[0]);
}

export async function updateAgentSession(db, userId, sessionId, { summary, drafts, questions, status }) {
  if (typeof sessionId !== 'string' || !UUID_PATTERN.test(sessionId)) return null;
  const sets = ['updated_at=now()'];
  const values = [sessionId, userId];
  let index = 3;
  if (summary !== undefined) { sets.push(`summary=$${index++}`); values.push(summary); }
  if (drafts !== undefined) { sets.push(`drafts_json=$${index++}::jsonb`); values.push(JSON.stringify(drafts)); }
  if (questions !== undefined) { sets.push(`questions_json=$${index++}::jsonb`); values.push(JSON.stringify(questions)); }
  if (status !== undefined) { sets.push(`status=$${index++}`); values.push(status); }
  const { rows } = await db.query(
    `UPDATE teacher_agent_sessions SET ${sets.join(', ')}
     WHERE id=$1 AND user_id=$2 AND expires_at > now() AND status='clarifying'
     RETURNING *`,
    values,
  );
  return formatSession(rows[0]);
}

export async function cleanupExpiredAgentSessions(db) {
  const result = await db.query('DELETE FROM teacher_agent_sessions WHERE expires_at < now()');
  return result.rowCount ?? 0;
}

function buildWorkItemFromDraft(draft, sessionId, createdAt) {
  const extraNotes = [];
  if (draft.location && !(draft.notes || '').includes(draft.location)) {
    extraNotes.push(`地点：${draft.location}`);
  }
  if (draft.reason && !(draft.notes || '').includes(draft.reason)) {
    extraNotes.push(`排程说明：${draft.reason}`);
  }
  const notes = [draft.notes?.trim() || '', ...extraNotes].filter(Boolean).join('\n').slice(0, 20000);
  const item = {
    id: teacherId(),
    title: draft.title.slice(0, 1000),
    date: draft.date,
    time: draft.time,
    priority: draft.priority,
    category: draft.category,
    status: draft.status ?? 'pending',
    remind: draft.remind,
    remindBefore: draft.remindBefore,
    notes,
    createdAt,
    source: `agent:${sessionId}`,
  };
  if (draft.endDate) item.endDate = draft.endDate;
  return item;
}

function draftBehaviorChanged(initial, final) {
  if (!initial) return false;
  return initial.date !== final.date
    || initial.time !== final.time
    || initial.remind !== final.remind
    || initial.remindBefore !== final.remindBefore
    || initial.priority !== final.priority
    || initial.category !== final.category;
}

export async function confirmAgentSession(db, userId, sessionId, finalDraftsInput) {
  if (typeof sessionId !== 'string' || !UUID_PATTERN.test(sessionId)) {
    return { status: 400, error: '会话标识无效' };
  }
  if (!Array.isArray(finalDraftsInput) || finalDraftsInput.length > 30) {
    return { status: 400, error: '待确认草稿格式不正确' };
  }
  if (!finalDraftsInput.length) {
    return { status: 400, error: '请至少保留一条要写入日程的事项' };
  }

  const finalDrafts = [];
  for (const rawDraft of finalDraftsInput) {
    const parsed = AgentDraftItemSchema.safeParse(rawDraft);
    if (!parsed.success) {
      return { status: 400, error: parsed.error.issues[0]?.message || '存在无效的日程草稿字段' };
    }
    finalDrafts.push(parsed.data);
  }

  return transaction(db, async client => {
    const sessionRows = (await client.query(
      'SELECT * FROM teacher_agent_sessions WHERE id=$1 AND user_id=$2 FOR UPDATE',
      [sessionId, userId],
    )).rows;
    if (!sessionRows.length) return { status: 404, error: '会话不存在或已过期' };
    const sessionRow = sessionRows[0];
    if (new Date(sessionRow.expires_at).getTime() <= Date.now()) {
      return { status: 410, error: '会话已过期，请重新整理' };
    }
    if (sessionRow.status !== 'clarifying') {
      return { status: 409, error: '该会话已处理，不能重复确认' };
    }

    const wsRows = (await client.query(
      'SELECT revision, state_json FROM teacher_workspaces WHERE user_id=$1 FOR UPDATE',
      [userId],
    )).rows;
    const baseState = wsRows.length ? wsRows[0].state_json : createTeacherState(false);
    const createdAt = new Date().toISOString();
    const addedItems = finalDrafts.map(draft => buildWorkItemFromDraft(draft, sessionId, createdAt));
    const nextState = {
      ...baseState,
      items: [...baseState.items, ...addedItems],
    };
    if (!validateTeacherState(nextState)) {
      return { status: 400, error: '合并后的工作台数据校验未通过' };
    }

    let revision;
    if (!wsRows.length) {
      const inserted = (await client.query(
        'INSERT INTO teacher_workspaces(user_id, revision, state_json, updated_at) VALUES($1, 1, $2::jsonb, now()) RETURNING revision',
        [userId, JSON.stringify(nextState)],
      )).rows;
      revision = inserted[0].revision;
    } else {
      const updated = (await client.query(
        'UPDATE teacher_workspaces SET state_json=$1::jsonb, revision=revision+1, updated_at=now() WHERE user_id=$2 RETURNING revision',
        [JSON.stringify(nextState), userId],
      )).rows;
      revision = updated[0].revision;
    }

    const reminderCount = await syncWorkspaceReminders(client, userId, nextState.items);

    const initialDrafts = Array.isArray(sessionRow.initial_drafts_json) && sessionRow.initial_drafts_json.length
      ? sessionRow.initial_drafts_json
      : (Array.isArray(sessionRow.drafts_json) ? sessionRow.drafts_json : []);
    const initialByTempId = new Map(initialDrafts.map(d => [d.tempId, d]));
    let feedbackCount = 0;
    for (const finalDraft of finalDrafts) {
      const initialDraft = initialByTempId.get(finalDraft.tempId);
      if (!draftBehaviorChanged(initialDraft, finalDraft)) continue;
      await client.query(
        `INSERT INTO teacher_habit_feedback(user_id, event_category, ai_suggested, user_final)
         VALUES($1, $2, $3::jsonb, $4::jsonb)`,
        [
          userId,
          finalDraft.category,
          JSON.stringify({
            date: initialDraft.date,
            time: initialDraft.time,
            remind: initialDraft.remind,
            remindBefore: initialDraft.remindBefore,
            priority: initialDraft.priority,
            category: initialDraft.category,
          }),
          JSON.stringify({
            date: finalDraft.date,
            time: finalDraft.time,
            remind: finalDraft.remind,
            remindBefore: finalDraft.remindBefore,
            priority: finalDraft.priority,
            category: finalDraft.category,
          }),
        ],
      );
      feedbackCount++;
    }

    await client.query(
      `UPDATE teacher_agent_sessions
       SET status='confirmed', drafts_json=$3::jsonb, updated_at=now()
       WHERE id=$1 AND user_id=$2`,
      [sessionId, userId, JSON.stringify(finalDrafts)],
    );

    return {
      status: 200,
      revision,
      addedItems,
      reminderCount,
      feedbackCount,
    };
  });
}

export async function listUpcomingTeacherReminders(db, userId, { limit = 50 } = {}) {
  const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(200, limit)) : 50;
  const { rows } = await db.query(
    `SELECT id, item_id, title, event_time_text, location, trigger_at, status, retry_count, last_error, created_at, updated_at
     FROM teacher_reminder_jobs
     WHERE user_id=$1
       AND (
         status IN ('pending', 'sending')
         OR (status IN ('sent', 'failed') AND updated_at >= now() - interval '7 days')
       )
     ORDER BY CASE WHEN status IN ('pending', 'sending') THEN 0 ELSE 1 END, trigger_at ASC
     LIMIT $2`,
    [userId, safeLimit],
  );
  return {
    reminders: rows.map(row => ({
      id: row.id,
      itemId: row.item_id,
      title: row.title,
      eventTimeText: row.event_time_text,
      location: row.location,
      triggerAt: row.trigger_at,
      status: row.status,
      retryCount: row.retry_count,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  };
}

export async function listUnprocessedHabitFeedback(db, userId, limit = 30) {
  const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(100, limit)) : 30;
  const { rows } = await db.query(
    `SELECT id, event_category, ai_suggested, user_final, created_at
     FROM teacher_habit_feedback
     WHERE user_id=$1 AND processed=false
     ORDER BY created_at DESC, id DESC
     LIMIT $2`,
    [userId, safeLimit],
  );
  return rows.map(row => ({
    id: row.id,
    eventCategory: row.event_category,
    aiSuggested: row.ai_suggested,
    userFinal: row.user_final,
    createdAt: row.created_at,
  }));
}

export async function applyHabitSummaryUpdate(db, userId, habitSummary, feedbackIds) {
  const summary = typeof habitSummary === 'string' ? habitSummary.slice(0, 800) : '';
  return transaction(db, async client => {
    await client.query(
      `INSERT INTO teacher_profiles(user_id, role_tags, fixed_timetable, preferences, habit_summary, updated_at)
       VALUES($1, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $2, now())
       ON CONFLICT(user_id) DO UPDATE SET habit_summary=EXCLUDED.habit_summary, updated_at=now()`,
      [userId, summary],
    );
    if (Array.isArray(feedbackIds) && feedbackIds.length) {
      await client.query(
        'UPDATE teacher_habit_feedback SET processed=true WHERE user_id=$1 AND id = ANY($2::bigint[])',
        [userId, feedbackIds],
      );
    }
    return getTeacherProfile(client, userId);
  });
}
