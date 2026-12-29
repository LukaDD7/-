import { transaction } from './access.mjs';
import { wechatConfigured } from './wechat.mjs';

const tokenCache = new Map();

export function clearWechatTokenCache() {
  tokenCache.clear();
}

export async function getWechatAccessToken(env = process.env, fetchImpl = fetch) {
  if (!wechatConfigured(env)) {
    throw new Error('wechat_not_configured');
  }
  const appId = env.WECHAT_APP_ID;
  const cached = tokenCache.get(appId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.token;
  }
  const url = new URL('https://api.weixin.qq.com/cgi-bin/token');
  url.searchParams.set('grant_type', 'client_credential');
  url.searchParams.set('appid', appId);
  url.searchParams.set('secret', env.WECHAT_APP_SECRET);

  const response = await fetchImpl(url, { signal: AbortSignal.timeout(10000) });
  const data = await response.json();
  if (!response.ok || data.errcode || typeof data.access_token !== 'string' || !data.access_token) {
    throw new Error(`wechat_token_error:${data.errcode ?? response.status}`);
  }
  const ttlSeconds = Number.isFinite(data.expires_in) ? Math.max(60, data.expires_in - 300) : 600;
  tokenCache.set(appId, {
    token: data.access_token,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
  return data.access_token;
}

/** Claim due pending reminder jobs safely across concurrent workers and push WeChat subscribe messages. */
export async function processDueTeacherReminders(pool, env = process.env, fetchImpl = fetch) {
  const templateId = typeof env.WECHAT_SUBSCRIBE_TEMPLATE_ID === 'string' ? env.WECHAT_SUBSCRIBE_TEMPLATE_ID.trim() : '';
  if (!templateId) {
    return { skipped: true, reason: 'template_not_configured', claimed: 0, sent: 0, failed: 0, retried: 0 };
  }
  if (!wechatConfigured(env)) {
    return { skipped: true, reason: 'wechat_not_configured', claimed: 0, sent: 0, failed: 0, retried: 0 };
  }

  const jobs = await transaction(pool, async client => {
    const due = (await client.query(
      `SELECT id, user_id, item_id, title, event_time_text, location, trigger_at, retry_count
       FROM teacher_reminder_jobs
       WHERE status='pending' AND trigger_at <= now()
       ORDER BY trigger_at ASC
       LIMIT 20
       FOR UPDATE SKIP LOCKED`,
    )).rows;
    if (!due.length) return [];
    const ids = due.map(row => row.id);
    await client.query(
      "UPDATE teacher_reminder_jobs SET status='sending', updated_at=now() WHERE id = ANY($1::uuid[])",
      [ids],
    );
    return due;
  });

  if (!jobs.length) {
    return { skipped: false, claimed: 0, sent: 0, failed: 0, retried: 0 };
  }

  let sent = 0;
  let failed = 0;
  let retried = 0;

  for (const job of jobs) {
    try {
      const identity = (await pool.query(
        'SELECT open_id FROM shixu_wechat_identities WHERE user_id=$1 AND app_id=$2 LIMIT 1',
        [job.user_id, env.WECHAT_APP_ID],
      )).rows[0];
      if (!identity?.open_id) {
        await pool.query(
          "UPDATE teacher_reminder_jobs SET status='failed', retry_count=retry_count+1, last_error=$2, updated_at=now() WHERE id=$1",
          [job.id, '未绑定微信身份'],
        );
        failed++;
        continue;
      }

      const accessToken = await getWechatAccessToken(env, fetchImpl);
      const sendUrl = new URL('https://api.weixin.qq.com/cgi-bin/message/subscribe/send');
      sendUrl.searchParams.set('access_token', accessToken);

      const response = await fetchImpl(sendUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          touser: identity.open_id,
          template_id: templateId,
          page: 'pages/home/home',
          data: {
            thing1: { value: String(job.title || '').slice(0, 20) },
            time2: { value: String(job.event_time_text || '').slice(0, 32) },
            thing3: { value: String(job.location || '待确认').slice(0, 20) },
          },
        }),
        signal: AbortSignal.timeout(10000),
      });
      const result = await response.json();
      if (response.ok && result.errcode === 0) {
        await pool.query(
          "UPDATE teacher_reminder_jobs SET status='sent', last_error=NULL, updated_at=now() WHERE id=$1",
          [job.id],
        );
        sent++;
        continue;
      }

      if (result.errcode === 40001 || result.errcode === 42001) {
        tokenCache.delete(env.WECHAT_APP_ID);
      }
      throw new Error(`wechat_send_error:${result.errcode ?? response.status}`);
    } catch (error) {
      const nextRetry = Number(job.retry_count || 0) + 1;
      const terminal = nextRetry > 2;
      const message = error instanceof Error ? error.message.slice(0, 300) : 'reminder_send_failed';
      await pool.query(
        'UPDATE teacher_reminder_jobs SET status=$2, retry_count=$3, last_error=$4, updated_at=now() WHERE id=$1',
        [job.id, terminal ? 'failed' : 'pending', nextRetry, message],
      );
      if (terminal) failed++;
      else retried++;
    }
  }

  return { skipped: false, claimed: jobs.length, sent, failed, retried };
}
