import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRIEF_MAX_CHARS, UPLOAD_DIR } from './config.ts';
import type { Block, Status } from './chain.ts';
import { db } from './db.ts';

// Client briefs and delivery files. A delivery file is stored before its delivery goes to the chain, and removed if the
// chain refuses the delivery and no block uses the file. Both are client material, and so is the model's answer about
// them: 30 days after their block closes, the brief text, the file and the answer are removed, and the rows keep their
// hashes. A file no block uses gets the same 30 days, starting an hour after it was stored.

/** The largest delivery the server accepts, in bytes. */
export const MAX_DELIVERY_BYTES = 5_242_880;
/** Days a closed block's brief text and delivery file are kept. */
export const RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;
/** A stored file no block uses gets its clock this long after it was stored. A transaction stays valid for 15 minutes. */
const UNUSED_UPLOAD_MS = 60 * 60_000;

let uploadDir = UPLOAD_DIR;

/** Points file storage at another directory. Tests use a temporary one. */
export function useUploadDir(dir: string): void {
  uploadDir = dir;
}

/** A delivery larger than MAX_DELIVERY_BYTES. */
export class TooLarge extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TooLarge';
  }
}

/** A delivery whose SHA-256 is not the hash the payee claimed. */
export class HashMismatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HashMismatch';
  }
}

export function sha256Hex(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Checks a delivery before it goes to the chain: its size, then that its SHA-256 is the claimed one. Returns the hash. */
export function checkDelivery({ bytes, claimedSha256 }: { bytes: Uint8Array; claimedSha256: string }): string {
  if (bytes.byteLength > MAX_DELIVERY_BYTES) throw new TooLarge(`the file is larger than ${MAX_DELIVERY_BYTES} bytes`);
  const actual = sha256Hex(bytes);
  if (actual !== claimedSha256.toLowerCase()) throw new HashMismatch('the file does not match X-Delivery-Sha256');
  return actual;
}

/** Stores a brief's text under its SHA-256. The same text is stored once, and storing it again reopens it. */
export function saveBrief(text: string): { sha256: string } {
  if ([...text].length > BRIEF_MAX_CHARS) throw new Error(`the brief must be at most ${BRIEF_MAX_CHARS} characters`);
  const sha256 = sha256Hex(text);
  db()
    .prepare(
      `INSERT INTO briefs (sha256, text, created_at) VALUES (?, ?, ?)
       ON CONFLICT(sha256) DO UPDATE SET text = excluded.text, closed_at = NULL`,
    )
    .run(sha256, text, new Date().toISOString());
  return { sha256 };
}

/** The brief text for a hash, or null when none is stored or its text has been removed. */
export function briefText(sha256: string): string | null {
  const row = db().prepare('SELECT text FROM briefs WHERE sha256 = ?').get(sha256) as { text: string | null } | undefined;
  return row?.text ?? null;
}

/** Keeps a delivery file before its delivery goes to the chain. Storing the same file again reopens it. */
export function storeDelivery({
  sha256,
  bytes,
  contentType,
  now,
}: {
  sha256: string;
  bytes: Uint8Array;
  contentType: string;
  now: Date;
}): void {
  mkdirSync(uploadDir, { recursive: true });
  writeFileSync(filePath(sha256), bytes);
  db()
    .prepare(
      `INSERT INTO uploads (sha256, content_type, size, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(sha256) DO UPDATE SET closed_at = NULL, created_at = excluded.created_at`,
    )
    .run(sha256, contentType, bytes.byteLength, now.toISOString());
}

/** Removes a delivery's file and its row. Used when the chain refused the delivery and no block uses the file. */
export function removeDelivery(sha256: string): void {
  rmSync(filePath(sha256), { force: true });
  db().prepare('DELETE FROM uploads WHERE sha256 = ?').run(sha256);
}

/** The stored delivery file and its content type, or null when none is stored or its file has been removed. */
export function deliveryFile(sha256: string): { contentType: string; bytes: Uint8Array } | null {
  const row = db().prepare('SELECT content_type FROM uploads WHERE sha256 = ?').get(sha256) as { content_type: string } | undefined;
  if (row === undefined || !existsSync(filePath(sha256))) return null;
  return { contentType: row.content_type, bytes: readFileSync(filePath(sha256)) };
}

/**
 * Starts the 30-day clock for a brief and a delivery file. Pass null for a part an open block still uses. The first
 * close time is kept.
 */
export function markClosed(briefSha256: string | null, deliverySha256: string | null, at: Date): void {
  const stamp = at.toISOString();
  if (briefSha256 !== null) {
    db().prepare('UPDATE briefs SET closed_at = ? WHERE sha256 = ? AND closed_at IS NULL').run(stamp, briefSha256);
  }
  if (deliverySha256 !== null) {
    db().prepare('UPDATE uploads SET closed_at = ? WHERE sha256 = ? AND closed_at IS NULL').run(stamp, deliverySha256);
  }
}

/** The statuses a block ends in. Every refund, whatever its reason, is Refunded. */
const CLOSED: Status[] = ['Released', 'Refunded', 'Split'];

/**
 * Starts the clock for each closed block's brief and delivery, unless an open block still uses the same brief or
 * delivery. A clock starts at the first call that sees the block closed, so it never starts before the chain closed it.
 * A stored file that no block uses starts its clock once it is over an hour old. Its chain call was either refused,
 * which removed the file, or never answered, and then no transaction for it can still execute.
 */
export function startRetentionClocks(blocks: Array<Pick<Block, 'status' | 'briefHash' | 'deliveryHash'>>, now: Date): void {
  const open = blocks.filter((block) => !CLOSED.includes(block.status));
  const openBriefs = new Set(open.map((block) => block.briefHash));
  const openDeliveries = new Set(open.flatMap((block) => (block.deliveryHash === null ? [] : [block.deliveryHash])));
  for (const block of blocks) {
    if (!CLOSED.includes(block.status)) continue;
    const brief = openBriefs.has(block.briefHash) ? null : block.briefHash;
    const delivery = block.deliveryHash === null || openDeliveries.has(block.deliveryHash) ? null : block.deliveryHash;
    markClosed(brief, delivery, now);
  }
  const used = new Set(blocks.flatMap((block) => (block.deliveryHash === null ? [] : [block.deliveryHash])));
  const stale = db()
    .prepare('SELECT sha256 FROM uploads WHERE closed_at IS NULL AND created_at < ?')
    .all(new Date(now.getTime() - UNUSED_UPLOAD_MS).toISOString()) as Array<{ sha256: string }>;
  for (const { sha256 } of stale) {
    if (!used.has(sha256)) markClosed(null, sha256, now);
  }
}

/**
 * Removes the text of briefs, the model answers that quote them, and the files of deliveries, closed more than
 * RETENTION_DAYS before `now`. The rows and their hashes stay. Returns the number of briefs and files removed.
 */
export function purgeExpired(now: Date): number {
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * DAY_MS).toISOString();
  const briefs = db()
    .prepare('UPDATE briefs SET text = NULL WHERE closed_at IS NOT NULL AND closed_at < ? AND text IS NOT NULL')
    .run(cutoff);
  // A model's answer can quote the brief or the delivery, so it goes with them. The judgment row keeps its hashes.
  db()
    .prepare(
      `UPDATE judgments SET raw_output = NULL
       WHERE raw_output IS NOT NULL
         AND delivery_hash IN (SELECT sha256 FROM uploads WHERE closed_at IS NOT NULL AND closed_at < ?)`,
    )
    .run(cutoff);
  const files = db().prepare('SELECT sha256 FROM uploads WHERE closed_at IS NOT NULL AND closed_at < ?').all(cutoff) as Array<{
    sha256: string;
  }>;
  for (const { sha256 } of files) rmSync(filePath(sha256), { force: true });
  return Number(briefs.changes) + files.length;
}

function filePath(sha256: string): string {
  return join(uploadDir, `${sha256}.bin`);
}
