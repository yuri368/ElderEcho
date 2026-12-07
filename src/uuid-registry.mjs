import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ElderEchoError } from './errors.mjs';
import { validUuid } from './text.mjs';

const normalize = value => validUuid(value) ? value.toLowerCase() : null;
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function databaseIdentity(file) {
  const stat = fs.statSync(file, { bigint: true });
  if (!stat.isFile()) throw new Error('UUID 黑名单路径不是文件');
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs].join(':');
}

function validateSchema(db) {
  const objects = db.prepare("SELECT type, name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all();
  const columns = db.prepare('PRAGMA table_info(uuid_blacklist)').all();
  if (objects.length !== 1 || objects[0].type !== 'table' || objects[0].name !== 'uuid_blacklist' ||
      columns.length !== 1 || columns[0].name !== 'uuid' || columns[0].type.toUpperCase() !== 'TEXT' ||
      columns[0].notnull !== 1 || columns[0].pk !== 1) {
    throw new Error('UUID 黑名单结构不符合单表单字段规范');
  }
}

// Import values, never copy or modify an old SQLite database or its journals.
export async function readRegistryValues(file) {
  let db;
  try {
    let stat;
    try { stat = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('旧 UUID 黑名单不是普通文件');
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    validateSchema(db);
    return db.prepare('SELECT uuid FROM uuid_blacklist').all().map(row => normalize(row.uuid)).filter(Boolean);
  } catch (error) {
    throw new ElderEchoError('REGISTRY_UNAVAILABLE', '旧 UUID 黑名单无法读取，已停止新 UUID 签发', { cause: error.message });
  } finally { db?.close(); }
}

/** Permanent UUID set only. Source scanning and sync scheduling belong to the caller. */
export class UuidRegistry {
  constructor(dataDir, { generate = crypto.randomUUID, beforeOpen = () => {} } = {}) {
    this.file = path.join(dataDir, 'uuid-blacklist.sqlite');
    this.generate = generate;
    this.beforeOpen = beforeOpen;
    this.syncedValues = null;
    this.syncedGeneration = null;
  }

  async #withDatabase(operation) {
    let db;
    try {
      this.beforeOpen();
      const { DatabaseSync } = await import('node:sqlite');
      try {
        if (fs.lstatSync(this.file).isSymbolicLink()) throw new Error('UUID 数据库文件不能是链接');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      db = new DatabaseSync(this.file);
      db.exec('CREATE TABLE IF NOT EXISTS uuid_blacklist (uuid TEXT PRIMARY KEY NOT NULL)');
      validateSchema(db);
      return operation(db);
    } catch (error) {
      this.syncedGeneration = null;
      if (error instanceof ElderEchoError && error.code === 'REGISTRY_UNAVAILABLE') throw error;
      throw new ElderEchoError('REGISTRY_UNAVAILABLE', 'UUID 黑名单不可用，已停止新 UUID 签发',
        { cause: error.message });
    } finally {
      if (db) {
        try { db.close(); }
        catch (error) {
          this.syncedGeneration = null;
          throw new ElderEchoError('REGISTRY_UNAVAILABLE', 'UUID 黑名单连接未能正常关闭', { cause: error.message });
        }
      }
    }
  }

  async sync(values, { force = false } = {}) {
    return this.#withDatabase(db => {
      // Only UUID values enter the database. Missing and malformed scan values are skipped.
      const normalized = [...new Set(Array.from(values, normalize).filter(Boolean))].sort();
      const key = JSON.stringify(normalized);
      const before = databaseIdentity(this.file);
      let added = 0;
      const synced = force || before !== this.syncedGeneration || key !== this.syncedValues;
      if (synced) {
        db.exec('BEGIN IMMEDIATE');
        try {
          const insert = db.prepare('INSERT OR IGNORE INTO uuid_blacklist (uuid) VALUES (?)');
          for (const uuid of normalized) added += Number(insert.run(uuid).changes);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      }
      const count = Number(db.prepare('SELECT count(*) AS count FROM uuid_blacklist').get().count);
      const dbGeneration = databaseIdentity(this.file);
      this.syncedValues = key;
      this.syncedGeneration = dbGeneration;
      return { synced, added, count, dbGeneration };
    });
  }

  async issue() {
    return this.#withDatabase(db => {
      const before = databaseIdentity(this.file);
      const insert = db.prepare('INSERT INTO uuid_blacklist (uuid) VALUES (?)');
      for (;;) {
        const uuid = normalize(this.generate());
        if (!uuid || !uuidV4.test(uuid)) throw new Error('UUID 生成器未返回标准 UUIDv4');
        try {
          insert.run(uuid);
          // An insertion owned by this registry does not require repeating an unchanged scan sync.
          if (this.syncedGeneration === before) this.syncedGeneration = databaseIdentity(this.file);
          // SQLite autocommit has registered the UUID before it is returned.
          return uuid;
        } catch (error) {
          // Only this table's primary-key collision permits another candidate.
          if (error.code !== 'ERR_SQLITE_ERROR' || error.errcode !== 1555) throw error;
        }
      }
    });
  }

  async contains(value) {
    return this.#withDatabase(db => {
      const uuid = normalize(value);
      return uuid !== null && Boolean(db.prepare('SELECT 1 FROM uuid_blacklist WHERE uuid = ?').get(uuid));
    });
  }

  async count() {
    return this.#withDatabase(db => Number(db.prepare('SELECT count(*) AS count FROM uuid_blacklist').get().count));
  }
}
