import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  RoomError, choosePuzzle, editRoom, hintChange, initialState, newRoomCode, newSeatToken,
  requireRoom, roomCodePattern, roomSeat, seatTokenPattern, snapshot, staleEdit, tileChange,
} from "./room-state.mjs";

export { RoomError } from "./room-state.mjs";

const tokenHash = (token) => createHash("sha256").update(token).digest("hex");

export function createRoomStore(filename = ":memory:", selectPuzzle = choosePuzzle) {
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  db.exec(
    "CREATE TABLE IF NOT EXISTS rooms (" +
      "code TEXT PRIMARY KEY, row_token TEXT NOT NULL, column_token TEXT, " +
      "puzzle INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL" +
    ")"
  );
  const read = db.prepare("SELECT * FROM rooms WHERE code = ?");
  const create = db.prepare("INSERT OR IGNORE INTO rooms(code, row_token, puzzle, state) VALUES (?, ?, ?, ?)");
  const join = db.prepare(
    "UPDATE rooms SET column_token = ?, revision = revision + 1 WHERE code = ? AND column_token IS NULL"
  );
  const update = db.prepare(
    "UPDATE rooms SET state = ?, revision = revision + 1 WHERE code = ? AND revision = ?"
  );

  function get(code) {
    return requireRoom(roomCodePattern.test(code) && read.get(code), code);
  }

  function identify(room, token) {
    if (!seatTokenPattern.test(token || "")) throw new RoomError(403, "This room needs a valid seat.");
    return roomSeat(room, tokenHash(token));
  }

  function change(code, token, revision, apply) {
    const room = get(code);
    const seat = identify(room, token);
    const state = editRoom(room, seat, revision, apply);
    if (state === null) return snapshot(room, seat);
    if (update.run(state, code, revision).changes !== 1) throw staleEdit(get(code), seat);
    return snapshot(get(code), seat);
  }

  return {
    createRoom() {
      const token = newSeatToken();
      const hash = tokenHash(token);
      const state = initialState();
      const puzzle = selectPuzzle();
      let code;
      do { code = newRoomCode(); } while (create.run(code, hash, puzzle, state).changes !== 1);
      return { token, room: snapshot(get(code), "rows") };
    },
    joinRoom(code) {
      get(code);
      const token = newSeatToken();
      if (join.run(tokenHash(token), code).changes !== 1) {
        throw new RoomError(409, "This room already has two players.");
      }
      return { token, room: snapshot(get(code), "columns") };
    },
    getRoom(code, token) {
      const room = get(code);
      return snapshot(room, identify(room, token));
    },
    markTile(code, token, body) {
      return change(code, token, body.revision, tileChange(body));
    },
    shareClue(code, token, body) {
      return change(code, token, body.revision, hintChange(body));
    },
    close() { db.close(); },
  };
}
