CREATE TABLE IF NOT EXISTS shixu_users (
 id uuid PRIMARY KEY,
 email text NOT NULL UNIQUE,
 display_name text NOT NULL,
 password_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shixu_sessions (
 token_hash text PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES shixu_users(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shixu_sessions_expiry ON shixu_sessions(expires_at);
CREATE TABLE IF NOT EXISTS shixu_plans (
 user_id uuid PRIMARY KEY REFERENCES shixu_users(id) ON DELETE CASCADE,
 revision integer NOT NULL DEFAULT 0,
 state_json jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shixu_ai_usage (
 id uuid PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES shixu_users(id) ON DELETE CASCADE,
 model text NOT NULL,
 operation text NOT NULL DEFAULT 'planner',
 outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending','success','error','rejected')),
 http_status integer,
 duration_ms integer,
 provider_called boolean NOT NULL DEFAULT false,
 prompt_tokens integer,
 completion_tokens integer,
 total_tokens integer,
 image_tokens integer,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shixu_ai_usage_user_created ON shixu_ai_usage(user_id,created_at DESC);
ALTER TABLE shixu_ai_usage ADD COLUMN IF NOT EXISTS image_tokens integer;
ALTER TABLE shixu_ai_usage ADD COLUMN IF NOT EXISTS operation text NOT NULL DEFAULT 'planner';
-- v0.5: WeChat identity, closed beta access and future subscription entitlements.
ALTER TABLE shixu_users ADD COLUMN IF NOT EXISTS access_mode text NOT NULL DEFAULT 'legacy';
ALTER TABLE shixu_users ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'active';
ALTER TABLE shixu_sessions ADD COLUMN IF NOT EXISTS client_type text NOT NULL DEFAULT 'web';
CREATE TABLE IF NOT EXISTS shixu_wechat_identities (
 app_id text NOT NULL, open_id text NOT NULL,
 user_id uuid NOT NULL REFERENCES shixu_users(id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(app_id,open_id), UNIQUE(app_id,user_id)
);
CREATE TABLE IF NOT EXISTS shixu_entitlements (
 user_id uuid PRIMARY KEY REFERENCES shixu_users(id) ON DELETE CASCADE,
 plan_code text NOT NULL DEFAULT 'internal', source text NOT NULL,
 starts_at timestamptz NOT NULL DEFAULT now(), ends_at timestamptz NOT NULL,
 daily_ai_limit integer NOT NULL CHECK(daily_ai_limit BETWEEN 0 AND 1000),
 status text NOT NULL DEFAULT 'active', updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shixu_invites (
 id uuid PRIMARY KEY, code_hash text NOT NULL UNIQUE,
 max_uses integer NOT NULL CHECK(max_uses BETWEEN 1 AND 1000),
 used_count integer NOT NULL DEFAULT 0, expires_at timestamptz NOT NULL,
 grant_days integer NOT NULL CHECK(grant_days BETWEEN 1 AND 366),
 daily_ai_limit integer NOT NULL CHECK(daily_ai_limit BETWEEN 0 AND 1000),
 revoked boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shixu_invite_redemptions (
 invite_id uuid NOT NULL REFERENCES shixu_invites(id),
 user_id uuid NOT NULL REFERENCES shixu_users(id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(invite_id,user_id)
);
CREATE TABLE IF NOT EXISTS shixu_link_tickets (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES shixu_users(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL, consumed_at timestamptz
);
CREATE TABLE IF NOT EXISTS shixu_daily_ai (
 user_id uuid NOT NULL REFERENCES shixu_users(id) ON DELETE CASCADE,
 day date NOT NULL, used_count integer NOT NULL DEFAULT 0,
 vlm_used_count integer NOT NULL DEFAULT 0, PRIMARY KEY(user_id,day)
);
ALTER TABLE shixu_daily_ai ADD COLUMN IF NOT EXISTS vlm_used_count integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS shixu_daily_ai_budget (
 day date PRIMARY KEY, used_count integer NOT NULL DEFAULT 0
);
-- Sprint 1: Teacher cloud workspace, profile, agent sessions, reminders, and habit feedback.
CREATE TABLE IF NOT EXISTS teacher_workspaces (
 user_id uuid PRIMARY KEY REFERENCES shixu_users(id) ON DELETE CASCADE,
 revision integer NOT NULL DEFAULT 1,
 state_json jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS teacher_profiles (
 user_id uuid PRIMARY KEY REFERENCES shixu_users(id) ON DELETE CASCADE,
 role_tags jsonb NOT NULL DEFAULT '[]'::jsonb,
 fixed_timetable jsonb NOT NULL DEFAULT '[]'::jsonb,
 preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
 habit_summary text NOT NULL DEFAULT '',
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS teacher_agent_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES shixu_users(id) ON DELETE CASCADE,
 input_type text NOT NULL CHECK (input_type IN ('text','clipboard','image','pdf','voice')),
 normalized_text text NOT NULL,
 summary text NOT NULL DEFAULT '',
 initial_drafts_json jsonb NOT NULL DEFAULT '[]'::jsonb,
 drafts_json jsonb NOT NULL DEFAULT '[]'::jsonb,
 questions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
 status text NOT NULL DEFAULT 'clarifying' CHECK (status IN ('clarifying','confirmed','discarded')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours')
);
ALTER TABLE teacher_agent_sessions ADD COLUMN IF NOT EXISTS initial_drafts_json jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS teacher_agent_sessions_expiry ON teacher_agent_sessions(expires_at);
CREATE INDEX IF NOT EXISTS teacher_agent_sessions_user ON teacher_agent_sessions(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS teacher_reminder_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES shixu_users(id) ON DELETE CASCADE,
 item_id text NOT NULL,
 title text NOT NULL,
 event_time_text text NOT NULL,
 location text NOT NULL DEFAULT '',
 trigger_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','cancelled')),
 retry_count integer NOT NULL DEFAULT 0,
 last_error text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS teacher_reminder_jobs_due ON teacher_reminder_jobs(status, trigger_at);
CREATE INDEX IF NOT EXISTS teacher_reminder_jobs_user_item ON teacher_reminder_jobs(user_id, item_id);
CREATE TABLE IF NOT EXISTS teacher_habit_feedback (
 id bigserial PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES shixu_users(id) ON DELETE CASCADE,
 event_category text NOT NULL,
 ai_suggested jsonb NOT NULL,
 user_final jsonb NOT NULL,
 processed boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS teacher_habit_feedback_user ON teacher_habit_feedback(user_id, processed, created_at DESC);
