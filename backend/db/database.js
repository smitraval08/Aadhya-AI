import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import initSqlJs from "sql.js";
import { config } from "../config/env.js";

let db = null;

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    return rows;
  } finally {
    stmt.free();
  }
}

function queryOne(sql, params = []) {
  const rows = queryAll(sql, params);
  return rows[0] || null;
}

function persistToDisk() {
  if (!db) return;
  const dir = path.dirname(config.dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const binary = db.export();
  const tempPath = `${config.dbPath}.tmp`;
  fs.writeFileSync(tempPath, Buffer.from(binary));
  fs.renameSync(tempPath, config.dbPath);
}

export async function initDatabase() {
  if (db) return;

  const SQL = await initSqlJs();
  const dir = path.dirname(config.dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (fs.existsSync(config.dbPath)) {
    const fileBuffer = fs.readFileSync(config.dbPath);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run("PRAGMA foreign_keys = ON;");

  db.run(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT 'New Chat',
      summary TEXT NOT NULL DEFAULT '',
      summarized_until_seq INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'model')),
      content TEXT NOT NULL,
      attachment_name TEXT,
      attachment_mime TEXT,
      attachment_size INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );
  `);

  db.run(`
    CREATE INDEX IF NOT EXISTS idx_messages_conv_seq
      ON messages(conversation_id, seq);
  `);

  persistToDisk();
}

function formatConversation(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    summary: row.summary || "",
    summarizedUntilSeq: Number(row.summarized_until_seq || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messageCount: row.message_count !== undefined ? Number(row.message_count) : undefined,
    lastMessage: row.last_message || undefined
  };
}

function formatMessage(row) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    seq: Number(row.seq),
    role: row.role,
    content: row.content,
    attachment: row.attachment_name
      ? {
          name: row.attachment_name,
          mimeType: row.attachment_mime,
          size: Number(row.attachment_size || 0)
        }
      : null,
    createdAt: row.created_at
  };
}

export function listConversations() {
  const rows = queryAll(`
    SELECT
      c.id,
      c.title,
      c.summary,
      c.summarized_until_seq,
      c.created_at,
      c.updated_at,
      COUNT(m.id) AS message_count,
      (
        SELECT content
        FROM messages m2
        WHERE m2.conversation_id = c.id
        ORDER BY m2.seq DESC
        LIMIT 1
      ) AS last_message
    FROM conversations c
    LEFT JOIN messages m ON m.conversation_id = c.id
    GROUP BY c.id
    ORDER BY c.updated_at DESC, c.rowid DESC;
  `);

  return rows.map(formatConversation);
}

export function createConversation(title = "New Chat") {
  const cleanTitle = (title || "New Chat").trim().slice(0, 80) || "New Chat";
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.run(
    `INSERT INTO conversations (id, title, summary, summarized_until_seq, created_at, updated_at)
     VALUES (?, ?, '', 0, ?, ?);`,
    [id, cleanTitle, now, now]
  );

  persistToDisk();
  return getConversation(id);
}

export function getConversation(id) {
  const row = queryOne(
    `SELECT c.*,
       (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
     FROM conversations c
     WHERE c.id = ?;`,
    [id]
  );
  return formatConversation(row);
}

export function getMessages(conversationId) {
  const rows = queryAll(
    `SELECT * FROM messages
     WHERE conversation_id = ?
     ORDER BY seq ASC;`,
    [conversationId]
  );
  return rows.map(formatMessage);
}

export function getConversationWithMessages(id) {
  const conversation = getConversation(id);
  if (!conversation) return null;
  const messages = getMessages(id);
  return { conversation, messages };
}

export function renameConversation(id, title) {
  const cleanTitle = String(title || "").trim().slice(0, 80);
  if (!cleanTitle) return null;

  const existing = getConversation(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  db.run(
    `UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?;`,
    [cleanTitle, now, id]
  );

  persistToDisk();
  return getConversation(id);
}

export function deleteConversation(id) {
  const existing = getConversation(id);
  if (!existing) return false;

  db.run("BEGIN TRANSACTION;");
  try {
    db.run(`DELETE FROM messages WHERE conversation_id = ?;`, [id]);
    db.run(`DELETE FROM conversations WHERE id = ?;`, [id]);
    db.run("COMMIT;");
  } catch (err) {
    db.run("ROLLBACK;");
    throw err;
  }

  persistToDisk();
  return true;
}

export function clearConversation(id) {
  const existing = getConversation(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  db.run("BEGIN TRANSACTION;");
  try {
    db.run(`DELETE FROM messages WHERE conversation_id = ?;`, [id]);
    db.run(
      `UPDATE conversations
       SET summary = '', summarized_until_seq = 0, updated_at = ?
       WHERE id = ?;`,
      [now, id]
    );
    db.run("COMMIT;");
  } catch (err) {
    db.run("ROLLBACK;");
    throw err;
  }

  persistToDisk();
  return getConversation(id);
}

export function addMessage({
  conversationId,
  role,
  content,
  attachment = null
}) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  const seqRow = queryOne(
    `SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq
     FROM messages
     WHERE conversation_id = ?;`,
    [conversationId]
  );
  const seq = Number(seqRow?.next_seq || 1);

  db.run("BEGIN TRANSACTION;");
  try {
    db.run(
      `INSERT INTO messages (
        id, conversation_id, seq, role, content,
        attachment_name, attachment_mime, attachment_size, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        id,
        conversationId,
        seq,
        role,
        content,
        attachment?.name || null,
        attachment?.mimeType || null,
        attachment?.size ?? null,
        now
      ]
    );

    db.run(
      `UPDATE conversations SET updated_at = ? WHERE id = ?;`,
      [now, conversationId]
    );
    db.run("COMMIT;");
  } catch (err) {
    db.run("ROLLBACK;");
    throw err;
  }

  persistToDisk();

  return formatMessage(
    queryOne(`SELECT * FROM messages WHERE id = ?;`, [id])
  );
}

export function deleteLastModelMessage(conversationId) {
  const lastMsg = queryOne(
    `SELECT * FROM messages
     WHERE conversation_id = ?
     ORDER BY seq DESC
     LIMIT 1;`,
    [conversationId]
  );

  if (!lastMsg || lastMsg.role !== "model") {
    return false;
  }

  db.run(`DELETE FROM messages WHERE id = ?;`, [lastMsg.id]);
  persistToDisk();
  return true;
}

export function updateConversationSummary(conversationId, summary, summarizedUntilSeq) {
  db.run(
    `UPDATE conversations
     SET summary = ?, summarized_until_seq = ?
     WHERE id = ?;`,
    [summary, summarizedUntilSeq, conversationId]
  );
  persistToDisk();
}

export function autoTitleConversation(conversationId, rawText, attachmentName) {
  const conv = getConversation(conversationId);
  if (!conv || conv.title !== "New Chat") return conv;

  const source = (rawText || "").trim() || (attachmentName ? `File: ${attachmentName}` : "New Chat");
  const singleLine = source.replace(/\s+/g, " ").trim();
  const title =
    singleLine.length > 48
      ? `${singleLine.slice(0, 45).trimEnd()}...`
      : singleLine;

  return renameConversation(conversationId, title);
}

export function closeDatabase() {
  if (!db) return;
  try {
    persistToDisk();
    db.close();
  } finally {
    db = null;
  }
}
