import { puzzles, SIZE } from "./puzzles.mjs";

const roomAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const roomCodePattern = /^[A-HJ-NP-Z2-9]{8}$/;
export const seatTokenPattern = /^[\w-]{43}$/;

export class RoomError extends Error {
  constructor(status, message, room) {
    super(message);
    this.status = status;
    this.room = room;
  }
}

export function initialState() {
  return JSON.stringify({
    board: Array(SIZE ** 2).fill(0),
    shared: { rows: null, columns: null },
  });
}

export function newRoomCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => roomAlphabet[byte & 31]).join("");
}

export function newSeatToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function choosePuzzle() {
  let byte;
  do { byte = crypto.getRandomValues(new Uint8Array(1))[0]; }
  while (byte >= 256 - (256 % puzzles.length));
  return byte % puzzles.length;
}

export function requireRoom(found, code) {
  if (!roomCodePattern.test(code)) throw new RoomError(400, "Enter a valid eight-character room code.");
  if (!found) throw new RoomError(404, "That room could not be found or has expired. Check the invite code.");
  return found;
}

export function roomSeat(room, hash) {
  if (hash === room.row_token) return "rows";
  if (hash === room.column_token) return "columns";
  throw new RoomError(403, "This room needs a valid seat.");
}

export function snapshot(room, seat) {
  const puzzle = puzzles[room.puzzle];
  const { board, shared } = JSON.parse(room.state);
  const other = seat === "rows" ? "columns" : "rows";
  return {
    code: room.code,
    revision: room.revision,
    connected: Boolean(room.column_token),
    completed: board.every((value) => value !== 0),
    solved: board.every((value, index) => value === (puzzle.solution[index] ? 1 : 2)),
    board,
    seat,
    clues: {
      [seat]: puzzle[seat],
      [other]: puzzle[other].map((clue, index) => shared[other] === index ? clue : null),
    },
    shared,
  };
}

export function staleEdit(room, seat) {
  return new RoomError(409, "Your partner updated the board. Check it and try again.", snapshot(room, seat));
}

export function editRoom(room, seat, revision, apply) {
  if (!Number.isInteger(revision) || revision < 0) throw new RoomError(400, "A board revision is required.");
  if (revision !== room.revision) throw staleEdit(room, seat);
  const view = snapshot(room, seat);
  if (!room.column_token) throw new RoomError(409, "Wait for your partner to join.", view);
  if (view.solved) throw new RoomError(409, "This puzzle is already solved.", view);
  const state = JSON.parse(room.state);
  return apply(state, seat) ? JSON.stringify(state) : null;
}

export function tileChange({ index, mark }) {
  if (!Number.isInteger(index) || index < 0 || index >= SIZE ** 2 || ![0, 1, 2].includes(mark)) {
    throw new RoomError(400, "Choose a square on the board and a valid mark.");
  }
  return (state) => {
    if (state.board[index] === mark) return false;
    state.board[index] = mark;
    return true;
  };
}

export function hintChange({ line }) {
  if (!Number.isInteger(line) || line < 0 || line >= SIZE) {
    throw new RoomError(400, "Choose one of your four clues.");
  }
  return (state, seat) => {
    if (state.shared[seat] === line) return false;
    if (state.shared[seat] !== null) throw new RoomError(409, "You already shared one clue.");
    state.shared[seat] = line;
    return true;
  };
}
