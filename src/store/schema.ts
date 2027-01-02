/** 对话、运行记录、审批、机器登记、存档，全部在一个 SQLite 文件里。 */
import { DISKS_SQL } from '../disks/disk-table.server'
import { CHAT_SQL } from './chat-schema'

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS threads (
  id text PRIMARY KEY NOT NULL,
  title text NOT NULL,
  provider text NOT NULL,
  approval text NOT NULL,
  pair_id text,
  computer integer NOT NULL DEFAULT 0,
  mount text,
  created_at integer NOT NULL,
  updated_at integer NOT NULL
);
${CHAT_SQL}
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
${DISKS_SQL}
CREATE TABLE IF NOT EXISTS checkpoints (
  id text PRIMARY KEY NOT NULL,
  thread_id text NOT NULL,
  provider text NOT NULL,
  snapshot_id text NOT NULL,
  label text NOT NULL,
  created_at integer NOT NULL
);
`
