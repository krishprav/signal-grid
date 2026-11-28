import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../server/app.mjs";
import { puzzles, runs, SIZE } from "../server/puzzles.mjs";
import { createRoomStore } from "../server/store.mjs";

async function fixture(t) {
  const store = createRoomStore(":memory:", () => 0);
  const server = await new Promise((resolve) => {
    const http = createApp(store).listen(0, "127.0.0.1", () => resolve(http));
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });
  async function send(path, { method = "GET", token, body, headers = {} } = {}) {
    if (token) headers.Authorization = "Bearer " + token;
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch(origin + "/api" + path, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, data: response.status === 304 ? null : await response.json(), etag: response.headers.get("etag") };
  }
  async function create() {
    const result = await send("/rooms", { method: "POST" });
    assert.equal(result.status, 201);
    return result.data;
  }
  async function pair() {
    const a = await create();
    const base = "/rooms/" + a.room.code;
    const result = await send(base + "/join", { method: "POST" });
    assert.equal(result.status, 201);
    return { a, b: result.data, base };
  }
  return { send, create, pair };
}

test("every published puzzle has exactly one solution", () => {
  const combinations = Array.from({ length: 2 ** SIZE }, (_, value) => (
    Array.from({ length: SIZE }, (_, place) => (value >> place) & 1)
  ));
  for (const puzzle of puzzles) {
    const rowOptions = puzzle.rows.map((clue) => combinations.filter((row) => String(runs(row)) === String(clue)));
    const solutions = [];
    function search(rows) {
      if (rows.length < SIZE) {
        rowOptions[rows.length].forEach((row) => search([...rows, row]));
        return;
      }
      if (puzzle.columns.every((clue, column) => String(runs(rows.map((row) => row[column]))) === String(clue))) {
        solutions.push(rows.flat());
      }
    }
    search([]);
    assert.deepEqual(solutions, [puzzle.solution]);
  }
});

test("room creation keeps column clues private and waits for the second player", async (t) => {
  const { send, create } = await fixture(t);
  const { token, room } = await create();
  const base = "/rooms/" + room.code;
  assert.equal(room.connected, false);
  assert.equal(room.seat, "rows");
  assert.deepEqual(room.clues.rows, puzzles[0].rows);
  assert.deepEqual(room.clues.columns, [null, null, null, null]);
  assert.equal("solution" in room, false);
  const blocked = await send(base + "/moves", { method: "POST", token, body: { index: 0, mark: 1, revision: 0 } });
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /Wait/);
});

test("second seat gets the other clues and a third player is rejected", async (t) => {
  const { send, pair } = await fixture(t);
  const { a, b, base } = await pair();
  assert.equal(b.room.connected, true);
  assert.equal(b.room.seat, "columns");
  assert.deepEqual(b.room.clues.columns, puzzles[0].columns);
  assert.deepEqual(b.room.clues.rows, [null, null, null, null]);
  assert.notEqual(a.token, b.token);
  const denied = await send(base + "/join", { method: "POST" });
  assert.equal(denied.status, 409);
  const rowPlayer = await send(base, { token: a.token });
  assert.equal(rowPlayer.data.connected, true);
  assert.equal(rowPlayer.data.revision, b.room.revision);
});

test("only valid seat tokens can read a room and ETags do not expose the other seat", async (t) => {
  const { send, pair } = await fixture(t);
  const { a, b, base } = await pair();
  const aRoom = await send(base, { token: a.token });
  assert.equal(aRoom.status, 200);
  const repeated = await send(base, { token: a.token, headers: { "If-None-Match": aRoom.etag } });
  assert.equal(repeated.status, 304);
  const bRoom = await send(base, { token: b.token, headers: { "If-None-Match": aRoom.etag } });
  assert.equal(bRoom.status, 200);
  assert.notEqual(aRoom.etag, bRoom.etag);
  assert.equal((await send(base)).status, 403);
  assert.equal((await send(base, { token: "x".repeat(43) })).status, 403);
  assert.equal((await send("/rooms/invalid")).status, 400);
});

test("simultaneous edits produce one commit and one conflict with the current board", async (t) => {
  const { send, pair } = await fixture(t);
  const { a, b, base } = await pair();
  const revision = b.room.revision;
  const results = await Promise.all([
    send(base + "/moves", { method: "POST", token: a.token, body: { index: 0, mark: 1, revision } }),
    send(base + "/moves", { method: "POST", token: b.token, body: { index: 1, mark: 2, revision } }),
  ]);
  const success = results.find((result) => result.status === 200);
  const rejected = results.find((result) => result.status === 409);
  assert.ok(success && rejected);
  assert.equal(success.data.revision, revision + 1);
  assert.deepEqual(rejected.data.room.board, success.data.board);
  assert.equal(rejected.data.room.board.filter(Boolean).length, 1);
  const partner = await send(base, { token: b.token });
  assert.deepEqual(partner.data.board, success.data.board);
});

test("retrying an already-set mark does not advance the board revision", async (t) => {
  const { send, pair } = await fixture(t);
  const { b, base } = await pair();
  const first = await send(base + "/moves", { method: "POST", token: b.token, body: { index: 2, mark: 1, revision: b.room.revision } });
  const repeated = await send(base + "/moves", { method: "POST", token: b.token, body: { index: 2, mark: 1, revision: first.data.revision } });
  assert.equal(repeated.data.revision, first.data.revision);
  const badIndex = await send(base + "/moves", { method: "POST", token: b.token, body: { index: 16, mark: 1, revision: first.data.revision } });
  assert.equal(badIndex.status, 400);
});

test("a seat can expose one selected clue without revealing the rest", async (t) => {
  const { send, pair } = await fixture(t);
  const { a, b, base } = await pair();
  const reveal = await send(base + "/hints", { method: "POST", token: a.token, body: { line: 3, revision: b.room.revision } });
  assert.equal(reveal.status, 200);
  const view = await send(base, { token: b.token });
  assert.deepEqual(view.data.clues.rows, [null, null, null, puzzles[0].rows[3]]);
  const second = await send(base + "/hints", { method: "POST", token: a.token, body: { line: 1, revision: view.data.revision } });
  assert.equal(second.status, 409);
});

test("incorrect complete boards stay editable, and solved games lock", async (t) => {
  const { send, pair } = await fixture(t);
  const { b, base } = await pair();
  let room = b.room;
  for (const [index, correct] of puzzles[0].solution.entries()) {
    const response = await send(base + "/moves", {
      method: "POST", token: b.token, body: { index, mark: index === 0 || correct ? 1 : 2, revision: room.revision },
    });
    assert.equal(response.status, 200);
    room = response.data;
  }
  assert.equal(room.completed, true);
  assert.equal(room.solved, false);
  const fixed = await send(base + "/moves", { method: "POST", token: b.token, body: { index: 0, mark: 2, revision: room.revision } });
  assert.equal(fixed.data.solved, true);
  const locked = await send(base + "/moves", { method: "POST", token: b.token, body: { index: 0, mark: 1, revision: fixed.data.revision } });
  assert.equal(locked.status, 409);
});

test("room, seats, and board survive reopening the SQLite database", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "signal-grid-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "room.sqlite");
  const original = createRoomStore(db, () => 0);
  const { token, room } = original.createRoom();
  const partner = original.joinRoom(room.code);
  const saved = original.markTile(room.code, token, { index: 5, mark: 1, revision: partner.room.revision });
  original.close();
  const reopened = createRoomStore(db);
  try {
    assert.deepEqual(reopened.getRoom(room.code, token), saved);
    assert.equal(reopened.getRoom(room.code, partner.token).seat, "columns");
  } finally {
    reopened.close();
  }
});
