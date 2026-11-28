import { createHash, randomBytes, randomInt } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { puzzles, SIZE } from "./puzzles.mjs";

const roomAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const roomCodePattern = /^[A-HJ-NP-Z2-9]{8}$/;
const seatTokenPattern = /^[\w-]{43}$/;
const cleanBoard = () => Array(SIZE ** 2).fill(0);
const credential = () => randomBytes(32).toString("base64url");
const tokenHash = (token) => createHash("sha256").update(token).digest("hex");

export class RoomError extends Error {
  constructor(status, message, room) {
    super(message);
    this.status = status;
    this.room = room;
  }
}

function codeForRoom() {
  return [...Array(8)].map(() => roomAlphabet[randomInt(roomAlphabet.length)]).join("");
}

export function snapshot(room, seat) {
  const puzzle = puzzles[room.puzzle];
  const { board, shared } = JSON.parse(room.state);
  const ownAxis = seat === "rows" ? "rows" : "columns";
  const otherAxis = ownAxis === "rows" ? "columns" : "rows";
  return {
    code: room.code,
    revision: room.revision,
    connected: Boolean(room.column_token),
    completed: board.every((value) => value !== 0),
    solved: board.every((value, index) => value === (puzzle.solution[index] ? 1 : 2)),
    board,
    seat,
    clues: {
      [ownAxis]: puzzle[ownAxis],
      [otherAxis]: puzzle[otherAxis].map((clue, index) => shared[otherAxis] === index ? clue : null),
    },
    shared,
  };
}

export function createRoomStore(filename = ":memory:", choosePuzzle = () => randomInt(puzzles.length)) {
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

  function requireRoom(code) {
    if (!roomCodePattern.test(code)) throw new RoomError(400, "Enter a valid eight-character room code.");
    const room = read.get(code);
    if (!room) throw new RoomError(404, "That room could not be found. Check the invite code.");
    return room;
  }

  function identify(room, token) {
    if (!seatTokenPattern.test(token || "")) throw new RoomError(403, "This room needs a valid seat.");
    const hash = tokenHash(token);
    if (hash === room.row_token) return "rows";
    if (hash === room.column_token) return "columns";
    throw new RoomError(403, "This room needs a valid seat.");
  }

  function change(code, token, revision, apply) {
    const room = requireRoom(code);
    const seat = identify(room, token);
    if (!Number.isInteger(revision) || revision < 0) throw new RoomError(400, "A board revision is required.");
    if (revision !== room.revision) {
      throw new RoomError(409, "Your partner updated the board. Check it and try again.", snapshot(room, seat));
    }
    if (!room.column_token) throw new RoomError(409, "Wait for your partner to join.", snapshot(room, seat));
    if (snapshot(room, seat).solved) throw new RoomError(409, "This puzzle is already solved.", snapshot(room, seat));
    const state = JSON.parse(room.state);
    if (!apply(state, seat)) return snapshot(room, seat);
    if (update.run(JSON.stringify(state), code, revision).changes !== 1) {
      throw new RoomError(409, "Your partner updated the board. Check it and try again.", snapshot(requireRoom(code), seat));
    }
    return snapshot(requireRoom(code), seat);
  }

  return {
    createRoom() {
      const token = credential();
      const state = JSON.stringify({ board: cleanBoard(), shared: { rows: null, columns: null } });
      const puzzle = choosePuzzle();
      let code;
      do { code = codeForRoom(); } while (create.run(code, tokenHash(token), puzzle, state).changes !== 1);
      return { token, room: snapshot(requireRoom(code), "rows") };
    },
    joinRoom(code) {
      requireRoom(code);
      const token = credential();
      if (join.run(tokenHash(token), code).changes !== 1) {
        throw new RoomError(409, "This room already has two players.");
      }
      return { token, room: snapshot(requireRoom(code), "columns") };
    },
    getRoom(code, token) {
      const room = requireRoom(code);
      return snapshot(room, identify(room, token));
    },
    markTile(code, token, body) {
      const { index, mark, revision } = body;
      if (!Number.isInteger(index) || index < 0 || index >= SIZE ** 2 || ![0, 1, 2].includes(mark)) {
        throw new RoomError(400, "Choose a square on the board and a valid mark.");
      }
      return change(code, token, revision, (state) => {
        if (state.board[index] === mark) return false;
        state.board[index] = mark;
        return true;
      });
    },
    shareClue(code, token, body) {
      const { line, revision } = body;
      if (!Number.isInteger(line) || line < 0 || line >= SIZE) {
        throw new RoomError(400, "Choose one of your four clues.");
      }
      return change(code, token, revision, (state, seat) => {
        if (state.shared[seat] === line) return false;
        if (state.shared[seat] !== null) throw new RoomError(409, "You already shared one clue.");
        state.shared[seat] = line;
        return true;
      });
    },
    close() { db.close(); },
  };
}
