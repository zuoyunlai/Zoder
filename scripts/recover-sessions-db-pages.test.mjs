import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  moveFile,
  parseArgs,
  recoverSessionDb,
  scanPageRecords,
} from "./recover-sessions-db-pages.mjs";

const sessionColumns = [
  "id",
  "name",
  "description",
  "user_set_name",
  "session_type",
  "working_dir",
  "created_at",
  "updated_at",
  "extension_data",
  ...Array.from({ length: 25 }, (_, index) => `extra_${index}`),
];
const messageColumns = [
  "id",
  "message_id",
  "session_id",
  "role",
  "content_json",
  "created_timestamp",
  "timestamp",
  "tokens",
  "metadata_json",
];

function makeFixture({
  includeSecondSession = true,
  rawScanableUsageLedger = false,
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zoder-recover-pages-"));
  const dbPath = path.join(dir, "sessions.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    create table sessions(
      ${sessionColumns
        .map((column, index) =>
          index === 0 ? `${column} text primary key` : `${column} text`,
        )
        .join(", ")}
    );
    create table messages(
      id integer primary key autoincrement,
      message_id text,
      session_id text not null,
      role text not null,
      content_json text not null,
      created_timestamp integer not null,
      timestamp text,
      tokens integer,
      metadata_json text
    );
    create table usage_ledger(
      ${
        rawScanableUsageLedger
          ? "id integer,"
          : "id integer primary key autoincrement,"
      }
      session_id text not null,
      created_timestamp integer not null,
      model text,
      input_tokens integer,
      output_tokens integer,
      total_tokens integer,
      cache_read_tokens integer,
      cache_write_tokens integer,
      cost real,
      cost_source text,
      is_compaction integer default 0
    );
    create table schema_version(
      version integer primary key,
      applied_at text
    );
  `);

  const insertSession = db.prepare(
    `insert into sessions (${sessionColumns.join(", ")})
     values (${sessionColumns.map(() => "?").join(", ")})`,
  );
  const sessionRow = (id, name, workingDir) => {
    const row = sessionColumns.map(() => null);
    row[0] = id;
    row[1] = name;
    row[2] = "";
    row[3] = 0;
    row[4] = "acp";
    row[5] = workingDir;
    row[6] = "2026-12-09 00:00:00";
    row[7] = "2026-12-09 00:00:00";
    row[8] = "{}";
    return row;
  };
  insertSession.run(...sessionRow("20261209_1", "One", "G:\\proj"));
  if (includeSecondSession) {
    insertSession.run(...sessionRow("20261209_2", "Two", "G:\\proj"));
  }

  const insertMessage = db.prepare(
    `insert into messages
      (message_id, session_id, role, content_json, created_timestamp, timestamp)
     values (?, ?, ?, ?, ?, ?)`,
  );
  insertMessage.run(
    "msg_1",
    "20261209_1",
    "user",
    JSON.stringify([{ type: "text", text: "hello" }]),
    100,
    "2026-12-09 00:00:01",
  );
  insertMessage.run(
    "msg_2",
    "20261209_2",
    "user",
    JSON.stringify([
      {
        type: "text",
        text: "<working-directory>G:\\proj</working-directory>",
      },
    ]),
    200,
    "2026-12-09 00:00:02",
  );

  if (rawScanableUsageLedger) {
    // The raw-page scanner keys a ledger row by the integer `id` column, so the
    // fixture has to store one: with `id integer primary key` SQLite keeps the
    // value in the rowid and stores NULL in the record, and the scanner cannot
    // key such a row (reported to the controller as a known limit of `rowKey`).
    // The index gives the test a page that is a valid page number but not a
    // table page, so the root page pointer can be pointed at it.
    db.exec(
      "create index usage_ledger_by_session on usage_ledger(session_id)",
    );
    db.prepare(
      `insert into usage_ledger (id, session_id, created_timestamp, model, total_tokens)
       values (?, ?, ?, ?, ?)`,
    ).run(7, "20261209_1", 100, "test-model", 10);
  } else {
    db.prepare(
      `insert into usage_ledger (session_id, created_timestamp, model, total_tokens)
       values (?, ?, ?, ?)`,
    ).run("20261209_1", 100, "test-model", 10);
  }
  db.prepare("insert into schema_version (version, applied_at) values (?, ?)").run(
    2,
    "2026-12-09 00:00:00",
  );
  db.close();
  return { dir, dbPath };
}

function readPageSize(buffer) {
  return buffer[16] === 0 && buffer[17] === 1
    ? 65536
    : buffer.readUInt16BE(16);
}

test("parses command line flags", () => {
  assert.deepEqual(parseArgs(["--apply", "--no-synthesize", "--db", "x.db"]), {
    dbPath: "x.db",
    apply: true,
    synthesize: false,
    outPath: null,
  });
});

test("recovers readable rows and synthesizes orphan sessions", () => {
  const { dir, dbPath } = makeFixture({ includeSecondSession: false });
  const result = recoverSessionDb({ dbPath, log: () => {} });
  assert.equal(result.counts.sessions, 2);
  assert.equal(result.counts.messages, 2);
  assert.equal(result.counts.usage_ledger, 1);
  // R5b F7 positive control for the provenance trace: on an undamaged
  // database every known table must report the select branch.
  assert.deepEqual(result.sources, {
    sessions: "select",
    messages: "select",
    usage_ledger: "select",
    schema_version: "select",
  });

  const recovered = new DatabaseSync(result.recoveredPath, { readOnly: true });
  const synthesized = recovered
    .prepare('select * from sessions where id = ?')
    .get("20261209_2");
  assert.equal(synthesized.name, "Recovered 20261209_2");
  assert.equal(synthesized.working_dir, "G:\\proj");
  assert.equal(
    recovered.prepare("pragma integrity_check").get().integrity_check,
    "ok",
  );
  recovered.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// R5b F7: the page header cell count is pushed above SQLite's MX_CELL limit so
// SQLite rejects the page deterministically while the raw scanner still reads
// the real cells. The claim of this fixture is the scanner contract: damaged
// bytes still yield a sessions cell, and recovery survives them. The fallback
// branch itself has its own deterministic test below.
test("raw scanner still recovers cells from a damaged sessions page", () => {
  const { dir, dbPath } = makeFixture();
  const buffer = fs.readFileSync(dbPath);
  const pageSize = readPageSize(buffer);
  const usable = pageSize - buffer[20];
  const records = scanPageRecords(buffer, pageSize, usable);
  const sessionsPage = records.find(
    (record) => record.values.length === sessionColumns.length,
  )?.page;
  assert.ok(sessionsPage, "expected a sessions leaf page");

  const pageStart = (sessionsPage - 1) * pageSize;
  // Bumping the header cell count above SQLite's MX_CELL limit ((usableSize-8)/6)
  // makes btreeInitPage reject the page deterministically, while the raw scanner
  // still reads the real cells (it only skips pages claiming >10000 cells).
  // Corrupting a cell pointer instead is allocation-dependent: the out-of-range
  // read can land on bytes that parse as a valid cell, so the query sometimes
  // returns rows instead of raising.
  buffer.writeUInt16BE(5000, pageStart + 3);
  fs.writeFileSync(dbPath, buffer);

  const damaged = fs.readFileSync(dbPath);
  const recoveredRecords = scanPageRecords(damaged, pageSize, usable);
  assert.ok(
    recoveredRecords.some(
      (record) => record.page === sessionsPage && record.values.length === sessionColumns.length,
    ),
    "raw scanner should still read a sessions cell",
  );

  const result = recoverSessionDb({ dbPath, log: () => {} });
  assert.ok(result.counts.sessions >= 1);
  assert.equal(result.counts.messages, 2);
  const recovered = new DatabaseSync(result.recoveredPath, { readOnly: true });
  assert.equal(
    recovered.prepare("pragma integrity_check").get().integrity_check,
    "ok",
  );
  recovered.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// R5b F7 (a): the proof the old test name promised, made deterministic by
// invalidating the page type byte (0x00) of a table the scanner is not asked
// to rebuild. SQLite has to read the root page before it can even open a
// cursor, and no version that reads page types loosely accepts this one --
// 250/250 fresh databases refused the select (the corrupted-page flakiness
// of 2fedf26 came from header fields SQLite checks only opportunistically).
// So `select * from usage_ledger` always throws, the catch always fires, and
// the `sources` trace proves the raw-page branch actually ran for that table
// while the healthy tables still report the select branch.
test("falls back to raw pages for a table that cannot be selected", () => {
  const { dir, dbPath } = makeFixture();
  const buffer = fs.readFileSync(dbPath);
  const pageSize = readPageSize(buffer);
  const probe = new DatabaseSync(dbPath, { readOnly: true });
  const rootPage = probe
    .prepare("select rootpage from sqlite_master where type = 'table' and name = 'usage_ledger'")
    .get().rootpage;
  probe.close();
  assert.ok(rootPage >= 2, "usage_ledger needs a real root page");
  buffer.writeUInt8(0x00, (rootPage - 1) * pageSize);
  fs.writeFileSync(dbPath, buffer);

  const result = recoverSessionDb({ dbPath, log: () => {} });
  assert.equal(result.sources.usage_ledger, "raw-page-scan");
  assert.equal(result.sources.sessions, "select");
  assert.equal(result.sources.messages, "select");
  assert.equal(result.counts.sessions, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * Breaks the root page pointer of `tableName` in sqlite_master so SQLite can no
 * longer select from that table while the table's own leaf page stays readable.
 *
 * The pointer is the integer right before the table's CREATE text in the
 * sqlite_master record, so it is patched in place. The patch is verified by
 * reading the pointer back from the damaged file: a wrong offset would fail
 * loudly here instead of quietly weakening the case.
 */
function breakRootPagePointer(dbPath, buffer, tableName, target) {
  const needle = Buffer.from(`CREATE TABLE ${tableName}`, "latin1");
  const at = buffer.indexOf(needle);
  assert.ok(at > 0, `expected the CREATE text of ${tableName} in the file`);
  buffer[at - 1] = target;
  fs.writeFileSync(dbPath, buffer);
  const check = new DatabaseSync(dbPath, { readOnly: true });
  const pointer = check
    .prepare("select rootpage from sqlite_master where name = ?")
    .get(tableName)?.rootpage;
  check.close();
  assert.equal(
    pointer,
    target,
    `the root page pointer of ${tableName} was not patched`,
  );
}

// R5b F7 (b): the fallback has to be shown to recover the rows, not only to run.
//
// `sources.usage_ledger == "raw-page-scan"` only proves the branch was taken.
// This case damages the root page pointer of usage_ledger -- the only damage
// that makes `select * from usage_ledger` fail deterministically -- and leaves
// the table's leaf page readable, so the scanner can still find the row. A
// broken root page (the case above) hides the rows from the scanner as well,
// which is why the two damage shapes are kept apart.
test("recovers the rows of a table whose root page pointer is broken", () => {
  const { dir, dbPath } = makeFixture({ rawScanableUsageLedger: true });
  const buffer = fs.readFileSync(dbPath);
  const probe = new DatabaseSync(dbPath, { readOnly: true });
  const indexRootpage = probe
    .prepare(
      "select rootpage from sqlite_master where type = 'index' and name = 'usage_ledger_by_session'",
    )
    .get().rootpage;
  probe.close();
  // The index page is a valid page number, so the schema still loads, but
  // SQLite cannot read it as a table.
  breakRootPagePointer(dbPath, buffer, "usage_ledger", indexRootpage);

  const broken = new DatabaseSync(dbPath, { readOnly: true });
  assert.throws(
    () => broken.prepare("select * from usage_ledger").all(),
    /malformed/,
    "the damaged pointer must make the select fail",
  );
  broken.close();

  const result = recoverSessionDb({ dbPath, log: () => {} });
  assert.equal(result.sources.usage_ledger, "raw-page-scan");
  // The row really came back: the count is not zero and the recovered database
  // holds the ledger row the scanner read out of the damaged file.
  assert.equal(result.counts.usage_ledger, 1);
  const recovered = new DatabaseSync(result.recoveredPath, { readOnly: true });
  const row = recovered.prepare("select * from usage_ledger").get();
  assert.equal(row.id, 7);
  assert.equal(row.session_id, "20261209_1");
  assert.equal(row.total_tokens, 10);
  assert.equal(
    recovered.prepare("pragma integrity_check").get().integrity_check,
    "ok",
  );
  recovered.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("apply replaces the active database and keeps the original", () => {
  const { dir, dbPath } = makeFixture();
  const result = recoverSessionDb({ dbPath, apply: true, log: () => {} });
  assert.equal(result.applied, true);
  assert.ok(
    fs.existsSync(path.join(result.backupDir, "replaced", "sessions.db")),
  );
  const active = new DatabaseSync(dbPath, { readOnly: true });
  assert.equal(
    active.prepare("pragma integrity_check").get().integrity_check,
    "ok",
  );
  active.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("falls back to copy and delete when rename crosses devices", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zoder-move-"));
  const source = path.join(dir, "source.db");
  const target = path.join(dir, "target.db");
  fs.writeFileSync(source, "payload");
  const exdev = Object.assign(new Error("cross-device"), { code: "EXDEV" });

  moveFile(source, target, {
    rename: () => {
      throw exdev;
    },
    copy: (from, to) => fs.copyFileSync(from, to),
    remove: (file) => fs.unlinkSync(file),
  });

  assert.equal(fs.readFileSync(target, "utf8"), "payload");
  assert.equal(fs.existsSync(source), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("rethrows non-EXDEV rename errors", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zoder-move-"));
  const source = path.join(dir, "source.db");
  const target = path.join(dir, "target.db");
  fs.writeFileSync(source, "payload");
  const denied = Object.assign(new Error("denied"), { code: "EACCES" });

  assert.throws(
    () =>
      moveFile(source, target, {
        rename: () => {
          throw denied;
        },
        copy: (from, to) => fs.copyFileSync(from, to),
        remove: (file) => fs.unlinkSync(file),
      }),
    /denied/,
  );
  assert.equal(fs.existsSync(source), true);
  assert.equal(fs.existsSync(target), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
