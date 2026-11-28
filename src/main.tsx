import { StrictMode, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

type Axis = "rows" | "columns";
type Mark = 0 | 1 | 2;
type Sync = "syncing" | "live" | "offline";
type Seat = { code: string; token: string };
type Room = {
  code: string;
  revision: number;
  connected: boolean;
  completed: boolean;
  solved: boolean;
  board: Mark[];
  seat: Axis;
  clues: Record<Axis, (number[] | null)[]>;
  shared: Record<Axis, number | null>;
};

const markNames = ["Blank", "Lit", "Crossed out"];
const tools = [{ value: 1, label: "Light" }, { value: 2, label: "Cross out" }, { value: 0, label: "Clear" }] as const;
const codePattern = /^[A-HJ-NP-Z2-9]{8}$/;
const inviteCode = (new URL(window.location.href).searchParams.get("room") || "").toUpperCase();

class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly room?: Room) {
    super(message);
  }
}

async function responseData<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok) throw new ApiError(data.error || "The request failed.", response.status, data.room);
  return data as T;
}

function savedSeat(code: string): Seat | null {
  if (!codePattern.test(code)) return null;
  const token = sessionStorage.getItem("signal-grid-" + code);
  return token ? { code, token } : null;
}

function updateUrl(code?: string) {
  const url = new URL(window.location.href);
  if (code) url.searchParams.set("room", code);
  else url.searchParams.delete("room");
  history.replaceState(null, "", url);
}

function clueText(clue: number[] | null) {
  return clue === null ? "?" : clue.length ? clue.join(" · ") : "0";
}

function Board({ room, disabled, onMark }: { room: Room; disabled: boolean; onMark: (index: number) => void }) {
  return (
    <div className="board" aria-label="Shared sixteen-square puzzle">
      <div aria-hidden="true" />
      {room.clues.columns.map((clue, column) => (
        <span className="clue column" key={column} aria-label={"Column " + (column + 1) + ": " + clueText(clue)}>
          {clueText(clue)}
        </span>
      ))}
      {[0, 1, 2, 3].map((row) => (
        <div className="board-row" key={row}>
          <span className="clue row" aria-label={"Row " + (row + 1) + ": " + clueText(room.clues.rows[row])}>
            {clueText(room.clues.rows[row])}
          </span>
          {room.board.slice(row * 4, row * 4 + 4).map((mark, column) => (
            <button
              className={"tile mark-" + mark}
              key={column}
              type="button"
              aria-label={"Row " + (row + 1) + ", column " + (column + 1) + ": " + markNames[mark]}
              disabled={disabled}
              onClick={() => onMark(row * 4 + column)}
            >
              {mark === 2 && <span aria-hidden="true">×</span>}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function App() {
  const [seat, setSeat] = useState<Seat | null>(() => savedSeat(inviteCode));
  const [code, setCode] = useState(codePattern.test(inviteCode) ? inviteCode : "");
  const [room, setRoom] = useState<Room | null>(null);
  const [sync, setSync] = useState<Sync>("syncing");
  const [error, setError] = useState("");
  const [action, setAction] = useState(false);
  const [mode, setMode] = useState<Mark>(1);
  const [copyStatus, setCopyStatus] = useState("");
  const [reconnect, setReconnect] = useState(0);

  function saveRoom(next: Room) {
    setRoom((current) => current?.code === next.code && current.revision > next.revision ? current : next);
  }

  useEffect(() => {
    if (!seat) return;
    const controller = new AbortController();
    let timer: number;
    let etag: string | null = null;

    async function poll() {
      if (!seat) return;
      let retry = true;
      try {
        const headers: Record<string, string> = { Authorization: "Bearer " + seat.token };
        if (etag) headers["If-None-Match"] = etag;
        const response = await fetch("/api/rooms/" + seat.code, {
          headers,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2800)]),
        });
        if (response.status !== 304) {
          const data = await responseData<Room>(response);
          if (controller.signal.aborted) return;
          etag = response.headers.get("ETag");
          saveRoom(data);
        }
        if (!controller.signal.aborted) setSync("live");
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
          sessionStorage.removeItem("signal-grid-" + seat.code);
          setSeat(null);
          setRoom(null);
          setError(failure.message);
          retry = false;
        } else {
          setSync("offline");
        }
      } finally {
        if (retry && !controller.signal.aborted) timer = window.setTimeout(poll, 1100);
      }
    }

    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [seat, reconnect]);

  async function enter(path: string, knownCode?: string) {
    setAction(true);
    setError("");
    setSync("syncing");
    try {
      const existing = knownCode && savedSeat(knownCode);
      if (existing) {
        updateUrl(existing.code);
        setSeat(existing);
        return;
      }
      const response = await fetch(path, { method: "POST", signal: AbortSignal.timeout(4000) });
      const result = await responseData<{ token: string; room: Room }>(response);
      sessionStorage.setItem("signal-grid-" + result.room.code, result.token);
      setRoom(result.room);
      updateUrl(result.room.code);
      setSeat({ code: result.room.code, token: result.token });
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Couldn’t reach Signal Grid. Please try again.");
    } finally {
      setAction(false);
    }
  }

  function join(event: FormEvent) {
    event.preventDefault();
    if (!codePattern.test(code)) {
      setError("Enter the eight-character code from your partner.");
      return;
    }
    void enter("/api/rooms/" + code + "/join", code);
  }

  async function update(path: "moves" | "hints", change: { index: number; mark: Mark } | { line: number }) {
    if (!seat || !room || action) return;
    setAction(true);
    setError("");
    try {
      const response = await fetch("/api/rooms/" + seat.code + "/" + path, {
        method: "POST",
        headers: { Authorization: "Bearer " + seat.token, "Content-Type": "application/json" },
        body: JSON.stringify({ ...change, revision: room.revision }),
        signal: AbortSignal.timeout(3500),
      });
      saveRoom(await responseData<Room>(response));
    } catch (failure) {
      if (failure instanceof ApiError) {
        if (failure.room) saveRoom(failure.room);
        setError(failure.message);
      } else {
        setSync("offline");
        setError("Couldn’t confirm that move. The board will refresh as soon as you reconnect.");
      }
    } finally {
      setAction(false);
    }
  }

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopyStatus("Invite copied");
    } catch {
      setCopyStatus("Copy the room code and send it to your partner.");
    }
  }

  function leave() {
    updateUrl();
    setSeat(null);
    setRoom(null);
    setCode("");
    setError("");
    setCopyStatus("");
    setMode(1);
  }

  return (
    <>
      <header className="header">
        <span className="brand"><span className="brand-icon" aria-hidden="true">▦</span> Signal Grid</span>
        {seat && <button className="quiet" type="button" disabled={action} onClick={leave}>Back to rooms</button>}
      </header>
      <main>
        {!seat ? (
          <section className="lobby">
            <div className="introduce">
              <h1>A puzzle for two.</h1>
              <p>One of you gets the row clues. The other gets the column clues. Work together to light the hidden pattern.</p>
              <button type="button" className="primary" onClick={() => void enter("/api/rooms")} disabled={action}>
                {action ? "Connecting…" : "Create a room"}
              </button>
            </div>
            <form className="join-panel" onSubmit={join}>
              <label htmlFor="room-code">Have an invite?</label>
              <div className="join-controls">
                <input id="room-code" value={code} autoComplete="off" spellCheck={false} autoCapitalize="characters" maxLength={8}
                  placeholder="Room code" onChange={(event) => setCode(event.target.value.toUpperCase())}/>
                <button type="submit" className="secondary" disabled={action}>Join room</button>
              </div>
              {error && <p className="error" role="alert">{error}</p>}
            </form>
          </section>
        ) : !room ? (
          <p className="room-message" role="status">
            {sync === "offline" ? "Connection lost. Trying again…" : "Opening your board…"}
          </p>
        ) : (
          <>
            <section className="room-top">
              <div>
                <h1>Room <span>{room.code}</span></h1>
                <p>{room.connected ? "Two seats filled" : "Waiting for your partner"}</p>
              </div>
              <button type="button" className="secondary" onClick={() => void copyInvite()}>Copy invite</button>
              {copyStatus && <p className="copy-status" role="status">{copyStatus}</p>}
            </section>
            <div className="play-layout">
              <section className="game-panel" aria-labelledby="board-title">
                <div className="panel-top">
                  <h2 id="board-title">Shared board</h2>
                  <span role="status" className={"connection " + sync}>{sync === "live" ? "Synced" : sync === "offline" ? "Offline" : "Syncing"}</span>
                </div>
                {sync === "offline" && (
                  <div className="status-banner">
                    Connection lost. Your last board is still visible.
                    <button type="button" className="quiet" onClick={() => setReconnect((n) => n + 1)}>Retry now</button>
                  </div>
                )}
                <Board room={room} disabled={!room.connected || room.solved || sync !== "live" || action}
                  onMark={(index) => void update("moves", { index, mark: mode })}/>
                {room.solved ? <p className="win" role="status">Solved together!</p> : (
                  <>
                    <div className="tools" aria-label="Tile marking tool">
                      {tools.map((tool) => (
                        <button type="button" className="tool" key={tool.value} aria-pressed={mode === tool.value}
                          onClick={() => setMode(tool.value)}>{tool.label}</button>
                      ))}
                    </div>
                    {room.completed && <p className="message" role="status">Some marks need another look. Check your clues together.</p>}
                  </>
                )}
                {error && <p role="alert" className="error">{error}</p>}
              </section>
              <aside className="clue-panel">
                <h2>You have the {room.seat === "rows" ? "row" : "column"} clues</h2>
                <p>Each number is a run of lit squares. Separate runs need at least one crossed-out square between them.</p>
                {room.shared[room.seat] === null && !room.solved ? (
                  <div className="share-clue">
                    <h3>Share one clue</h3>
                    <div className="hint-buttons">
                      {room.clues[room.seat].map((clue, index) => (
                        <button className="hint" type="button" key={index} disabled={!room.connected || action || sync !== "live"}
                          aria-label={"Share " + room.seat.slice(0, -1) + " " + (index + 1) + " clue"}
                          onClick={() => void update("hints", { line: index })}>
                          <small>{room.seat.slice(0, -1)} {index + 1}</small>
                          <strong>{clueText(clue)}</strong>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : room.shared[room.seat] !== null && (
                  <p className="message">You shared {room.seat.slice(0, -1)} {room.shared[room.seat]! + 1}.</p>
                )}
              </aside>
            </div>
          </>
        )}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
