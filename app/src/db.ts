import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DB_FILE } from './config.ts';

// SQLite file for the contract events and receipts that receipts.ts reads, and for the briefs and delivery records that
// the chain keeps only as hashes. Events and receipts rebuild from the chain. The briefs and uploads tables hold the only
// copy of the brief text and the delivery file records. The judgments table holds the only record of each model answer.
// Back the file up before any reset.
// The judge_calls table holds one row per model call, with its tokens and cost. The spend cap sums its last 24 hours.
// The x402_payments table holds one row per paid read payment, keyed by sender and nonce, so each payment settles and serves once.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sync_state (name TEXT PRIMARY KEY, height INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  tx_hash TEXT NOT NULL,
  position INTEGER NOT NULL,
  block_height INTEGER NOT NULL,
  block_time TEXT NOT NULL,
  name TEXT NOT NULL,
  block_id INTEGER,
  data TEXT NOT NULL,
  PRIMARY KEY (tx_hash, position)
);
CREATE INDEX IF NOT EXISTS events_by_block ON events (block_id);
CREATE TABLE IF NOT EXISTS receipts (
  block_id INTEGER PRIMARY KEY,
  payee TEXT NOT NULL,
  amount_micro_ccd TEXT NOT NULL,
  status TEXT NOT NULL,
  path TEXT NOT NULL,
  decision_id TEXT,
  appeal_decision_id TEXT,
  delivery_hash TEXT,
  brief_hash TEXT,
  transaction_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS briefs (
  sha256 TEXT PRIMARY KEY,
  text TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE TABLE IF NOT EXISTS uploads (
  sha256 TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE TABLE IF NOT EXISTS judgments (
  block_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  delivery_hash TEXT NOT NULL,
  policy_version INTEGER NOT NULL,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  decision_id TEXT,
  evidence_hash TEXT,
  model_id TEXT,
  prompt_version TEXT,
  temperature REAL,
  raw_output TEXT,
  from_height INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (block_id, role, delivery_hash, policy_version)
);
CREATE TABLE IF NOT EXISTS judge_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  block_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  delivery_hash TEXT NOT NULL,
  model_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  latency_ms INTEGER NOT NULL,
  prompt_bytes INTEGER NOT NULL,
  prompt_tokens INTEGER,
  answer_tokens INTEGER,
  thought_tokens INTEGER,
  cost_usd REAL NOT NULL,
  cost_source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS judge_calls_by_time ON judge_calls (at);
CREATE TABLE IF NOT EXISTS x402_payments (
  key TEXT PRIMARY KEY,
  block_id INTEGER NOT NULL,
  sender TEXT NOT NULL,
  nonce TEXT NOT NULL,
  amount_micro_ccd TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL,
  tx_hash TEXT,
  reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

let connection: DatabaseSync | undefined;

/** The cache database named by DB_FILE in config.ts. */
export function db(): DatabaseSync {
  connection ??= open(DB_FILE);
  return connection;
}

/** Switches to another database file. Tests pass ':memory:' for a fresh one. */
export function useDatabase(file: string): void {
  connection?.close();
  connection = open(file);
}

function open(file: string): DatabaseSync {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const database = new DatabaseSync(file);
  // The server and the judge share this file, so a busy write waits instead of failing.
  database.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  database.exec(SCHEMA);
  return database;
}
