import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createD1RoomStore } from "../hosting/d1-store.mjs";
import { handleRequest } from "../hosting/worker.mjs";

function testD1(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL("../drizzle/0000_rooms.sql", import.meta.url), "utf8"));
  return {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      function bind(...args) {
        return {
          first: async () => statement.get(...args) ?? null,
          run: async () => ({ meta: { changes: Number(statement.run(...args).changes) } }),
        };
      }
      return { ...bind(), bind };
    },
  };
}

test("the hosted Worker serves the demo and synchronizes two private seats", async (t) => {
  const env = { DB: testD1(t) };
  const assets = { "/": { type: "text/html", content: "<h1>Signal Grid</h1>" } };
  async function call(path, options = {}) {
    const { token, data, ...init } = options;
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", "Bearer " + token);
    if (data) headers.set("Content-Type", "application/json");
    return handleRequest(new Request("https://signal-grid.example" + path, {
      ...init, headers, body: data && JSON.stringify(data),
    }), env, assets);
  }
  assert.match(await (await call("/")).text(), /Signal Grid/);
  assert.equal((await call("/api/health")).status, 200);
  const responseA = await call("/api/rooms", { method: "POST" });
  assert.equal(responseA.status, 201);
  const a = await responseA.json();
  assert.deepEqual(a.room.clues.columns, [null, null, null, null]);
  const path = "/api/rooms/" + a.room.code;
  assert.equal((await call(path)).status, 403);
  const responseB = await call(path + "/join", { method: "POST" });
  assert.equal(responseB.status, 201);
  const b = await responseB.json();
  assert.deepEqual(b.room.clues.rows, [null, null, null, null]);
  assert.equal((await call(path + "/join", { method: "POST" })).status, 409);
  const moved = await call(path + "/moves", {
    method: "POST", token: a.token, data: { index: 3, mark: 1, revision: b.room.revision },
  });
  assert.equal(moved.status, 200);
  const stale = await call(path + "/moves", {
    method: "POST", token: b.token, data: { index: 2, mark: 2, revision: b.room.revision },
  });
  assert.equal(stale.status, 409);
  const latest = await call(path, { token: b.token });
  assert.equal((await latest.json()).board[3], 1);
  assert.equal((await call(path, {
    token: b.token, headers: { "If-None-Match": latest.headers.get("ETag") },
  })).status, 304);
  const invalid = await call(path + "/moves", {
    method: "POST", token: a.token, data: { value: "x".repeat(8200) },
  });
  assert.equal(invalid.status, 413);
});

test("public rooms expire and stop accepting new seats after 24 hours", async (t) => {
  let time = 1;
  const store = createD1RoomStore(testD1(t), () => time);
  const { room, token } = await store.createRoom();
  assert.equal((await store.getRoom(room.code, token)).code, room.code);
  time += 24 * 60 * 60 * 1000;
  await assert.rejects(store.getRoom(room.code, token), { status: 404 });
  await assert.rejects(store.joinRoom(room.code), { status: 404 });
});
