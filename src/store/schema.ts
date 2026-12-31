/** 对话、运行记录、审批、机器登记、存档，全部在一个 SQLite 文件里。 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS threads (
  id text PRIMARY KEY NOT NULL,
  title text NOT NULL,
  provider text NOT NULL,
  approval text NOT NULL,
  pair_id text,
  computer integer NOT NULL DEFAULT 0,
  created_at integer NOT NULL,
  updated_at integer NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  thread_id text PRIMARY KEY NOT NULL,
  messages_json text NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  run_id text PRIMARY KEY NOT NULL,
  thread_id text NOT NULL,
  status text NOT NULL,
  started_at integer NOT NULL,
  finished_at integer,
  error text,
  error_code text,
  usage_json text
);
CREATE INDEX IF NOT EXISTS runs_thread ON runs (thread_id, started_at);
CREATE TABLE IF NOT EXISTS interrupts (
  interrupt_id text PRIMARY KEY NOT NULL,
  run_id text NOT NULL,
  thread_id text NOT NULL,
  status text NOT NULL,
  requested_at integer NOT NULL,
  resolved_at integer,
  payload_json text NOT NULL,
  response_json text
);
CREATE INDEX IF NOT EXISTS interrupts_thread ON interrupts (thread_id, requested_at);
CREATE TABLE IF NOT EXISTS metadata (
  scope text NOT NULL,
  key text NOT NULL,
  value_json text NOT NULL,
  PRIMARY KEY (scope, key)
);
CREATE TABLE IF NOT EXISTS sandbox_instances (
  key text PRIMARY KEY NOT NULL,
  provider text NOT NULL,
  provider_sandbox_id text NOT NULL,
  latest_snapshot_id text,
  thread_id text NOT NULL,
  latest_run_id text,
  updated_at integer NOT NULL
);
CREATE TABLE IF NOT EXISTS work_events (
  id integer PRIMARY KEY AUTOINCREMENT,
  thread_id text NOT NULL,
  event_json text NOT NULL
);
CREATE INDEX IF NOT EXISTS work_events_thread ON work_events (thread_id, id);
CREATE TABLE IF NOT EXISTS watches (
  id text PRIMARY KEY NOT NULL,
  thread_id text NOT NULL,
  title text NOT NULL,
  url text NOT NULL,
  json_path text NOT NULL,
  keyword text NOT NULL,
  minutes integer NOT NULL,
  paused integer NOT NULL DEFAULT 0,
  value text NOT NULL,
  error text NOT NULL DEFAULT '',
  failures integer NOT NULL DEFAULT 0,
  checks integer NOT NULL DEFAULT 0,
  checked_at integer NOT NULL,
  next_at integer NOT NULL,
  created_at integer NOT NULL
);
CREATE TABLE IF NOT EXISTS watch_changes (
  id integer PRIMARY KEY AUTOINCREMENT,
  watch_id text NOT NULL,
  thread_id text NOT NULL,
  kind text NOT NULL,
  at integer NOT NULL,
  before_text text NOT NULL,
  after_text text NOT NULL,
  seen integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS watch_changes_watch ON watch_changes (watch_id, id);
CREATE TABLE IF NOT EXISTS disks (
  id text PRIMARY KEY NOT NULL,
  name text NOT NULL,
  token text NOT NULL,
  mounted_on text,
  mountpoint text,
  synced_at integer,
  files integer NOT NULL DEFAULT 0,
  bytes integer NOT NULL DEFAULT 0,
  created_at integer NOT NULL
);
CREATE TABLE IF NOT EXISTS checkpoints (
  id text PRIMARY KEY NOT NULL,
  thread_id text NOT NULL,
  provider text NOT NULL,
  snapshot_id text NOT NULL,
  label text NOT NULL,
  created_at integer NOT NULL
);
`
