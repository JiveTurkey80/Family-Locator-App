import * as SQLite from 'expo-sqlite';
import type {
  OwnTracksEncryptedPayload,
  QueuedLocationRecord,
} from '../types/location';

const DB_NAME = 'family_locator.db';
const MAX_QUEUE_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_QUEUE_ROWS = 2000;

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

async function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync(DB_NAME);
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS location_queue (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tst INTEGER NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_location_queue_tst
          ON location_queue (tst ASC, id ASC);
      `);
      return db;
    })();
  }
  return dbPromise;
}

export async function pruneLocationQueue(): Promise<number> {
  const db = await getDb();
  const cutoffMs = Date.now() - MAX_QUEUE_AGE_MS;
  const ageRes = await db.runAsync(
    `DELETE FROM location_queue WHERE created_at < ?`,
    [cutoffMs]
  );

  let capDeleted = 0;
  const countRow = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM location_queue`
  );
  const total = countRow?.count ?? 0;
  if (total > MAX_QUEUE_ROWS) {
    const excess = total - MAX_QUEUE_ROWS;
    const capRes = await db.runAsync(
      `DELETE FROM location_queue
       WHERE id IN (
         SELECT id FROM location_queue
         ORDER BY tst ASC, id ASC
         LIMIT ?
       )`,
      [excess]
    );
    capDeleted = capRes.changes;
  }

  return ageRes.changes + capDeleted;
}

export async function enqueueEncryptedLocation(
  tst: number,
  payload: OwnTracksEncryptedPayload
): Promise<number> {
  const db = await getDb();
  const result = await db.runAsync(
    `INSERT INTO location_queue (tst, payload_json, created_at, attempts)
     VALUES (?, ?, ?, 0)`,
    [tst, JSON.stringify(payload), Date.now()]
  );
  await pruneLocationQueue();
  return result.lastInsertRowId;
}

export async function getQueuedLocations(
  limit = 50
): Promise<QueuedLocationRecord[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<{
    id: number;
    tst: number;
    payload_json: string;
    created_at: number;
    attempts: number;
  }>(
    `SELECT id, tst, payload_json, created_at, attempts
     FROM location_queue
     ORDER BY tst ASC, id ASC
     LIMIT ?`,
    [limit]
  );

  return rows.map((row) => ({
    id: row.id,
    tst: row.tst,
    payloadJson: row.payload_json,
    createdAt: row.created_at,
    attempts: row.attempts,
  }));
}

export async function deleteQueuedLocation(id: number): Promise<void> {
  const db = await getDb();
  await db.runAsync(`DELETE FROM location_queue WHERE id = ?`, [id]);
}

export async function deleteQueuedLocations(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDb();
  const placeholders = ids.map(() => '?').join(', ');
  await db.runAsync(
    `DELETE FROM location_queue WHERE id IN (${placeholders})`,
    ids
  );
}

export async function incrementQueuedAttempts(id: number): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE location_queue SET attempts = attempts + 1 WHERE id = ?`,
    [id]
  );
}

export async function incrementQueuedAttemptsBatch(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDb();
  const placeholders = ids.map(() => '?').join(', ');
  await db.runAsync(
    `UPDATE location_queue SET attempts = attempts + 1 WHERE id IN (${placeholders})`,
    ids
  );
}

export async function getQueuedCount(): Promise<number> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM location_queue`
  );
  return row?.count ?? 0;
}

export async function clearLocationQueue(): Promise<void> {
  const db = await getDb();
  await db.runAsync(`DELETE FROM location_queue`);
}
