#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const MAGIC = Buffer.from("SQLite format 3\0", "latin1");
const HEADER_SIZE = 100;
const KNOWN_TABLES = new Set([
  "sessions",
  "messages",
  "usage_ledger",
  "schema_version",
]);
const SESSION_TYPES = new Set(["user", "acp", "subagent"]);
const MESSAGE_ROLES = new Set(["user", "assistant", "system", "tool"]);

export function defaultDbPath() {
  const local = process.env.LOCALAPPDATA;
  if (!local) {
    throw new Error("LOCALAPPDATA is not set; pass --db <path>");
  }
  const root = path.join(local, "Zoder", "goose-home");
  const current = path.join(
    root,
    "Block",
    "goose",
    "data",
    "sessions",
    "sessions.db",
  );
  const legacy = path.join(
    local,
    "RustCode",
    "goose-home",
    "Block",
    "goose",
    "data",
    "sessions",
    "sessions.db",
  );
  return fs.existsSync(current) || !fs.existsSync(legacy) ? current : legacy;
}

export function parseArgs(argv) {
  const options = { dbPath: null, apply: false, synthesize: true, outPath: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") {
      options.apply = true;
    } else if (arg === "--no-synthesize") {
      options.synthesize = false;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--db") {
      options.dbPath = argv[++index] ?? null;
    } else if (arg.startsWith("--db=")) {
      options.dbPath = arg.slice("--db=".length);
    } else if (arg === "--out") {
      options.outPath = argv[++index] ?? null;
    } else if (arg.startsWith("--out=")) {
      options.outPath = arg.slice("--out=".length);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

function quote(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

export function moveFile(
  source,
  target,
  operations = {
    rename: (from, to) => fs.renameSync(from, to),
    copy: (from, to) => fs.copyFileSync(from, to),
    remove: (file) => fs.unlinkSync(file),
  },
) {
  try {
    operations.rename(source, target);
  } catch (error) {
    if (error?.code !== "EXDEV") throw error;
    operations.copy(source, target);
    operations.remove(source);
  }
}

function stamp() {
  const date = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return [
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`,
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`,
    String(date.getMilliseconds()).padStart(3, "0"),
  ].join("-");
}

function varint(buffer, position, end) {
  let value = 0;
  for (let index = 0; index < 9; index += 1) {
    if (position >= end) throw new Error("truncated varint");
    const byte = buffer[position];
    position += 1;
    if (index === 8) return [(value << 8) | byte, position];
    value = (value << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) return [value, position];
  }
  throw new Error("varint is too long");
}

function serialSize(serialType) {
  if ([0, 8, 9, 10, 11].includes(serialType)) return 0;
  if (serialType === 1) return 1;
  if (serialType === 2) return 2;
  if (serialType === 3) return 3;
  if (serialType === 4) return 4;
  if (serialType === 5) return 6;
  if (serialType === 6 || serialType === 7) return 8;
  return serialType % 2 === 0
    ? (serialType - 12) / 2
    : (serialType - 13) / 2;
}

export function decodeRecord(payload) {
  const [headerLength, start] = varint(payload, 0, payload.length);
  const serialTypes = [];
  let position = start;
  while (position < headerLength) {
    const [serialType, next] = varint(payload, position, payload.length);
    serialTypes.push(serialType);
    position = next;
  }

  const values = [];
  position = headerLength;
  for (const serialType of serialTypes) {
    const size = serialSize(serialType);
    const raw = payload.subarray(position, position + size);
    position += size;
    if (serialType === 0) values.push(null);
    else if (serialType === 1) values.push(raw.readUIntBE(0, 1));
    else if (serialType === 2) values.push(raw.readUIntBE(0, 2));
    else if (serialType === 3) values.push(raw.readUIntBE(0, 3));
    else if (serialType === 4) values.push(raw.readUIntBE(0, 4));
    else if (serialType === 5) values.push(raw.readUIntBE(0, 5));
    else if (serialType === 6) values.push(raw.readUIntBE(0, 6));
    else if (serialType === 7) values.push(raw.readDoubleBE(0));
    else if (serialType === 8) values.push(0);
    else if (serialType === 9) values.push(1);
    else if (serialType >= 12) {
      values.push(
        serialType % 2 === 0
          ? Buffer.from(raw)
          : raw.toString("utf8"),
      );
    } else {
      values.push(null);
    }
  }
  return values;
}

function readCell(buffer, pageStart, cellPosition, pageSize, usable, pageCount) {
  const end = pageStart + pageSize;
  const [payloadLength, payloadStart] = varint(buffer, cellPosition, end);
  const [rowid, position] = varint(buffer, payloadStart, end);
  const maxLocal = usable - 35;
  const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23;
  let local;
  if (payloadLength <= maxLocal) {
    local = payloadLength;
  } else {
    local = minLocal + ((payloadLength - minLocal) % (usable - 4));
    if (local > maxLocal) local = minLocal;
  }

  const chunks = [buffer.subarray(position, position + local)];
  let length = local;
  if (length < payloadLength && position + local + 4 <= end) {
    let nextPage = buffer.readUInt32BE(position + local);
    const seen = new Set();
    while (nextPage > 0 && length < payloadLength) {
      if (
        seen.has(nextPage) ||
        nextPage < 1 ||
        nextPage > pageCount
      ) {
        break;
      }
      seen.add(nextPage);
      const overflowStart = (nextPage - 1) * pageSize;
      nextPage = buffer.readUInt32BE(overflowStart);
      const chunk = buffer.subarray(overflowStart + 4, overflowStart + pageSize);
      const remaining = payloadLength - length;
      chunks.push(chunk.subarray(0, remaining));
      length += Math.min(chunk.length, remaining);
    }
  }

  return { rowid, payload: Buffer.concat(chunks).subarray(0, payloadLength) };
}

export function scanPageRecords(buffer, pageSize, usable) {
  if (buffer.length < HEADER_SIZE || !buffer.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("not a SQLite database");
  }
  const pageCount = Math.floor(buffer.length / pageSize);
  const records = [];
  for (let pageNumber = 2; pageNumber <= pageCount; pageNumber += 1) {
    const pageStart = (pageNumber - 1) * pageSize;
    if (buffer[pageStart] !== 0x0d) continue;
    const cellCount = buffer.readUInt16BE(pageStart + 3);
    if (cellCount > 10000) continue;
    for (let index = 0; index < cellCount; index += 1) {
      const pointerPosition = pageStart + 8 + index * 2;
      if (pointerPosition + 2 > pageStart + pageSize) continue;
      const pointer = buffer.readUInt16BE(pointerPosition);
      if (pointer < 8 || pointer >= pageSize) continue;
      try {
        const cell = readCell(
          buffer,
          pageStart,
          pageStart + pointer,
          pageSize,
          usable,
          pageCount,
        );
        records.push({
          page: pageNumber,
          rowid: cell.rowid,
          values: decodeRecord(cell.payload),
        });
      } catch {
        // A corrupt cell does not stop the scan; the next cell may still parse.
      }
    }
  }
  return records;
}

function isJson(value) {
  if (typeof value !== "string") return false;
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

function rowKey(table, values, rowid) {
  const index = (column) => table.columns.indexOf(column);
  if (table.name === "sessions") {
    const id = values[index("id")];
    const sessionType = values[index("session_type")];
    return typeof id === "string" &&
      /^\d{8}_\d+$/.test(id) &&
      SESSION_TYPES.has(sessionType)
      ? id
      : null;
  }
  if (table.name === "messages") {
    const sessionId = values[index("session_id")];
    const role = values[index("role")];
    const content = values[index("content_json")];
    if (
      typeof sessionId !== "string" ||
      !MESSAGE_ROLES.has(role) ||
      !isJson(content)
    ) {
      return null;
    }
    const messageId = values[index("message_id")];
    return typeof messageId === "string" && messageId
      ? messageId
      : `${sessionId}:${rowid}`;
  }
  if (table.name === "usage_ledger") {
    return Number.isInteger(values[index("id")]) ? values[index("id")] : null;
  }
  if (table.name === "schema_version") {
    return Number.isInteger(values[index("version")])
      ? values[index("version")]
      : null;
  }
  return null;
}

function rowScore(table, values) {
  const index = (column) => table.columns.indexOf(column);
  if (table.name === "sessions") {
    return (
      (values[index("name")] ? 1 : 0) +
      (values[index("working_dir")] ? 1 : 0) +
      (values[index("extension_data")] ? 1 : 0)
    );
  }
  if (table.name === "messages") {
    const content = values[index("content_json")];
    return typeof content === "string" ? content.length : 0;
  }
  return 0;
}

function extractWorkingDirectory(messages, messageTable, fallback) {
  const index = messageTable.columns.indexOf("content_json");
  for (const values of messages) {
    const content = values[index];
    if (typeof content !== "string") continue;
    try {
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) {
        for (const part of parsed) {
          if (!part || typeof part.text !== "string") continue;
          const match = part.text.match(
            /<working-directory>([^<]+)<\/working-directory>/,
          );
          if (match) return match[1];
        }
      }
    } catch {
      // Fall back to the raw JSON text below.
    }
    const match = content.match(
      /<working-directory>([^<]+)<\/working-directory>/,
    );
    if (match) return match[1];
  }
  return fallback;
}

function utcTimestamp(seconds) {
  return new Date(seconds * 1000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);
}

function synthesizeSessions({ sessions, messages, sessionTable, messageTable }) {
  if (sessions.length === 0 && messages.length === 0) return sessions;
  const sessionIndex = sessionTable.columns.indexOf("id");
  const known = new Set(sessions.map((row) => row[sessionIndex]));
  const messageSessionIndex = messageTable.columns.indexOf("session_id");
  const messageTimestampIndex = messageTable.columns.indexOf("created_timestamp");
  const fallbackDir =
    sessions
      .map((row) => row[sessionTable.columns.indexOf("working_dir")])
      .find((value) => typeof value === "string" && value.length > 0) ?? "";
  const template = sessions[0] ?? null;

  const missing = new Map();
  for (const values of messages) {
    const id = values[messageSessionIndex];
    if (typeof id !== "string" || known.has(id)) continue;
    if (!missing.has(id)) missing.set(id, []);
    missing.get(id).push(values);
  }

  for (const [id, related] of missing) {
    const timestamps = related
      .map((values) => values[messageTimestampIndex])
      .filter((value) => Number.isFinite(value));
    const created = timestamps.length > 0 ? Math.min(...timestamps) : 0;
    const updated = timestamps.length > 0 ? Math.max(...timestamps) : 0;
    const workingDir =
      extractWorkingDirectory(related, messageTable, fallbackDir) || fallbackDir;
    const row = template ? [...template] : sessionTable.columns.map(() => null);
    const set = (column, value) => {
      const index = sessionTable.columns.indexOf(column);
      if (index >= 0) row[index] = value;
    };
    set("id", id);
    set("name", `Recovered ${id}`);
    set("description", "");
    set("user_set_name", 0);
    set("session_type", "acp");
    set("working_dir", workingDir);
    set("created_at", created ? utcTimestamp(created) : null);
    set("updated_at", updated ? utcTimestamp(updated) : null);
    set("extension_data", template ? row[sessionTable.columns.indexOf("extension_data")] : "{}");
    set("goose_mode", "auto");
    set("workspace_trusted", 1);
    set("workspace_trust_root", workingDir.toLowerCase());
    for (const column of [
      "total_tokens",
      "input_tokens",
      "output_tokens",
      "cache_read_tokens",
      "cache_write_tokens",
      "accumulated_total_tokens",
      "accumulated_input_tokens",
      "accumulated_output_tokens",
      "accumulated_cache_read_tokens",
      "accumulated_cache_write_tokens",
      "accumulated_cost",
    ]) {
      set(column, null);
    }
    sessions.push(row);
    known.add(id);
  }
  return sessions;
}

function insertRows(database, table, rows) {
  if (rows.length === 0) return 0;
  const columns = table.columns.map(quote).join(", ");
  const placeholders = table.columns.map(() => "?").join(", ");
  const statement = database.prepare(
    `insert into ${quote(table.name)} (${columns}) values (${placeholders})`,
  );
  let inserted = 0;
  for (const row of rows) {
    if (row.length !== table.columns.length) continue;
    statement.run(...row);
    inserted += 1;
  }
  return inserted;
}

export function recoverSessionDb({
  dbPath = defaultDbPath(),
  apply = false,
  synthesize = true,
  outPath = null,
  log = () => {},
} = {}) {
  if (!fs.existsSync(dbPath)) {
    throw new Error(`database not found: ${dbPath}`);
  }
  if (outPath && path.resolve(outPath) === path.resolve(dbPath)) {
    throw new Error("--out must not point at the active database");
  }

  const backupDir = path.join(
    path.dirname(dbPath),
    `recovery-pages-${stamp()}`,
  );
  const originalDir = path.join(backupDir, "original");
  fs.mkdirSync(originalDir, { recursive: true });
  for (const suffix of ["", "-wal", "-shm"]) {
    const source = `${dbPath}${suffix}`;
    if (fs.existsSync(source)) {
      fs.copyFileSync(source, path.join(originalDir, path.basename(source)));
    }
  }
  log(`backup: ${backupDir}`);

  const snapshotDb = path.join(originalDir, "sessions.db");
  let source = null;
  try {
    const snapshot = new DatabaseSync(snapshotDb);
    try {
      snapshot.prepare("pragma wal_checkpoint(truncate)").get();
    } catch {
      // The WAL may be unrecoverable; keep scanning the main file.
    }
    snapshot.close();
  } catch {
    // Opening the snapshot read-write is best effort.
  }

  try {
    source = new DatabaseSync(snapshotDb, { readOnly: true });
    const master = source
      .prepare("select type, name, sql from sqlite_master where sql is not null")
      .all();
    const tables = master
      .filter((item) => item.type === "table" && item.name !== "sqlite_sequence")
      .map((item) => ({
        name: item.name,
        sql: item.sql,
        columns: source
          .prepare(`pragma table_info(${quote(item.name)})`)
          .all()
          .map((column) => column.name),
      }));

    const readable = new Map();
    for (const table of tables) {
      try {
        const rows = source
          .prepare(`select * from ${quote(table.name)}`)
          .all()
          .map((row) => table.columns.map((column) => row[column]));
        readable.set(table.name, rows);
      } catch {
        readable.set(table.name, null);
      }
    }

    const buffer = fs.readFileSync(snapshotDb);
    const pageSize =
      buffer[16] === 0 && buffer[17] === 1
        ? 65536
        : buffer.readUInt16BE(16);
    const usable = pageSize - buffer[20];
    const scanned = scanPageRecords(buffer, pageSize, usable);
    const byColumnCount = new Map();
    for (const table of tables) {
      if (!KNOWN_TABLES.has(table.name)) continue;
      const list = byColumnCount.get(table.columns.length) ?? [];
      list.push(table);
      byColumnCount.set(table.columns.length, list);
    }

    const scannedRows = new Map(
      tables.map((table) => [table.name, new Map()]),
    );
    for (const record of scanned) {
      const candidates = byColumnCount.get(record.values.length) ?? [];
      if (candidates.length !== 1) continue;
      const table = candidates[0];
      const key = rowKey(table, record.values, record.rowid);
      if (key === null) continue;
      const rows = scannedRows.get(table.name);
      const previous = rows.get(key);
      if (
        previous === undefined ||
        rowScore(table, record.values) > rowScore(table, previous.values)
      ) {
        rows.set(key, record);
      }
    }

    const chosen = new Map();
    // R5b F7: the two branches below were indistinguishable from the outside,
    // so a test could not claim the raw-scan fallback actually ran. `sources`
    // records which side won for each table and is part of the return value.
    const sources = new Map();
    for (const table of tables) {
      const rows = readable.get(table.name);
      if (rows !== null) {
        chosen.set(table.name, rows);
        sources.set(table.name, "select");
      } else {
        chosen.set(
          table.name,
          [...(scannedRows.get(table.name)?.values() ?? [])].map(
            (record) => record.values,
          ),
        );
        sources.set(table.name, "raw-page-scan");
      }
    }

    const sessionTable = tables.find((table) => table.name === "sessions");
    const messageTable = tables.find((table) => table.name === "messages");
    if (synthesize && sessionTable && messageTable) {
      const sessions = chosen.get("sessions") ?? [];
      const before = sessions.length;
      synthesizeSessions({
        sessions,
        messages: chosen.get("messages") ?? [],
        sessionTable,
        messageTable,
      });
      if (sessions.length > before) {
        log(
          `synthesized ${sessions.length - before} session(s) from surviving messages`,
        );
      }
      chosen.set("sessions", sessions);
    }

    const recoveredPath =
      outPath ?? path.join(backupDir, "recovered.db");
    const recovered = new DatabaseSync(recoveredPath);
    recovered.exec("pragma foreign_keys=off");
    for (const table of tables) recovered.exec(table.sql);
    for (const table of tables) {
      insertRows(recovered, table, chosen.get(table.name) ?? []);
    }
    for (const item of master) {
      if (
        item.type === "index" &&
        item.sql &&
        !item.name.startsWith("sqlite_autoindex")
      ) {
        try {
          recovered.exec(item.sql);
        } catch {
          // A missing/corrupt index does not invalidate the recovered rows.
        }
      }
    }
    for (const table of ["messages", "usage_ledger"]) {
      const hasSequence = recovered
        .prepare(
          "select 1 as present from sqlite_master where name = 'sqlite_sequence'",
        )
        .get();
      const hasTable = tables.some((item) => item.name === table);
      if (hasSequence && hasTable) {
        recovered
          .prepare(
            `insert or replace into sqlite_sequence (name, seq)
             values (?, (select coalesce(max(id), 0) from ${quote(table)}))`,
          )
          .run(table);
      }
    }

    const integrity = recovered.prepare("pragma integrity_check").get();
    if (integrity.integrity_check !== "ok") {
      recovered.close();
      throw new Error(`recovered database failed integrity_check: ${JSON.stringify(integrity)}`);
    }
    const foreignKeys = recovered.prepare("pragma foreign_key_check").all();
    if (foreignKeys.length > 0) {
      log(`warning: foreign_key_check reported ${foreignKeys.length} row(s)`);
    }
    const counts = {};
    for (const table of tables) {
      counts[table.name] = recovered
        .prepare(`select count(*) as count from ${quote(table.name)}`)
        .get().count;
    }
    recovered.close();

    if (apply) {
      const replacedDir = path.join(backupDir, "replaced");
      fs.mkdirSync(replacedDir, { recursive: true });
      const moved = [];
      try {
        for (const suffix of ["", "-wal", "-shm"]) {
          const active = `${dbPath}${suffix}`;
          if (!fs.existsSync(active)) continue;
          const target = path.join(replacedDir, path.basename(active));
          moveFile(active, target);
          moved.push([active, target]);
        }
        fs.copyFileSync(recoveredPath, dbPath);
      } catch (error) {
        for (const [active, target] of moved) {
          try {
            moveFile(target, active);
          } catch {
            // Leave the backup in place if restoring also fails.
          }
        }
        throw error;
      }
      log(`applied: ${dbPath}`);
    } else {
      log(`recovered: ${recoveredPath}`);
      log("dry run only; pass --apply to replace the active database");
    }

    return {
      backupDir,
      recoveredPath,
      applied: apply,
      counts,
      sources: Object.fromEntries(sources),
    };
  } finally {
    source?.close();
  }
}

function printHelp() {
  console.log(`usage: node scripts/recover-sessions-db-pages.mjs [options]

  --db <path>       sessions.db path (default: %LOCALAPPDATA%\\Zoder\\goose-home\\...)
  --out <path>      recovered database path (default: <backup>/recovered.db)
  --apply           replace the active database after a successful recovery
  --no-synthesize   do not create session rows from orphaned messages
  --help            show this message

Close Zoder before using --apply. The original database, WAL and SHM are
copied to recovery-pages-<timestamp>/original before anything is read.`);
}

export function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    printHelp();
    return 0;
  }
  const result = recoverSessionDb({
    dbPath: options.dbPath ?? defaultDbPath(),
    apply: options.apply,
    synthesize: options.synthesize,
    outPath: options.outPath,
    log: (message) => console.log(message),
  });
  console.log(`counts: ${JSON.stringify(result.counts)}`);
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
