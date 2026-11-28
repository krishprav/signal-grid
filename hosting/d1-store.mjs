import {
  RoomError, choosePuzzle, editRoom, hintChange, initialState, newRoomCode, newSeatToken,
  requireRoom, roomCodePattern, roomSeat, seatTokenPattern, snapshot, staleEdit, tileChange,
} from "../server/room-state.mjs";

const ROOM_LIFETIME_MS = 24 * 60 * 60 * 1000;

async function tokenHash(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function createD1RoomStore(database, now = Date.now) {
  async function get(code) {
    const room = roomCodePattern.test(code) &&
      await database.prepare("SELECT * FROM rooms WHERE code = ? AND expires_at > ?").bind(code, now()).first();
    return requireRoom(room, code);
  }

  async function identify(room, token) {
    if (!seatTokenPattern.test(token || "")) throw new RoomError(403, "This room needs a valid seat.");
    return roomSeat(room, await tokenHash(token));
  }

  async function change(code, token, revision, apply) {
    const room = await get(code);
    const seat = await identify(room, token);
    const state = editRoom(room, seat, revision, apply);
    if (state === null) return snapshot(room, seat);
    const result = await database.prepare(
      "UPDATE rooms SET state = ?, revision = revision + 1 WHERE code = ? AND revision = ? AND expires_at > ?"
    ).bind(state, code, revision, now()).run();
    if (result.meta.changes !== 1) throw staleEdit(await get(code), seat);
    return snapshot(await get(code), seat);
  }

  return {
    async createRoom() {
      const createdAt = now();
      const token = newSeatToken();
      const hash = await tokenHash(token);
      const state = initialState();
      const puzzle = choosePuzzle();
      await database.prepare(
        "DELETE FROM rooms WHERE code IN (SELECT code FROM rooms WHERE expires_at <= ? LIMIT 20)"
      ).bind(createdAt).run();
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const code = newRoomCode();
        const result = await database.prepare(
          "INSERT OR IGNORE INTO rooms (code, row_token, puzzle, state, expires_at) VALUES (?, ?, ?, ?, ?)"
        ).bind(code, hash, puzzle, state, createdAt + ROOM_LIFETIME_MS).run();
        if (result.meta.changes === 1) return { token, room: snapshot(await get(code), "rows") };
      }
      throw new RoomError(503, "Couldn’t create a room. Try again.");
    },
    async joinRoom(code) {
      await get(code);
      const token = newSeatToken();
      const result = await database.prepare(
        "UPDATE rooms SET column_token = ?, revision = revision + 1 WHERE code = ? AND column_token IS NULL AND expires_at > ?"
      ).bind(await tokenHash(token), code, now()).run();
      const room = await get(code);
      if (result.meta.changes !== 1) throw new RoomError(409, "This room already has two players.");
      return { token, room: snapshot(room, "columns") };
    },
    async getRoom(code, token) {
      const room = await get(code);
      return snapshot(room, await identify(room, token));
    },
    markTile(code, token, body) {
      return change(code, token, body.revision, tileChange(body));
    },
    shareClue(code, token, body) {
      return change(code, token, body.revision, hintChange(body));
    },
  };
}
