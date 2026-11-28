# Signal Grid

A cooperative puzzle for two players. One player sees the row clues and the other sees the column clues. Both edit the same board to reveal a hidden pattern.

## Try it

[Open the live demo](https://signal-grid-krishprav.tangyagate32.chatgpt.site). Create a room and share the invite, or open it in a second tab.

With Node.js 24 or newer:

```sh
npm ci
npm run build
npm start
```

Open [Signal Grid](http://localhost:8091), create a room, then open the invite in a second tab and join. Each tab gets its own seat and private clues. Mark a few tiles in both tabs to see the shared board update. Refresh either tab to resume from the same seat.

A clue such as **2 · 1** means a run of two lit tiles, then a gap, then one lit tile. Use **Light**, **Cross out**, and **Clear** to mark the board. Each player can reveal one of their clues to the other. Marking all 16 squares correctly solves the puzzle.

To run the same setup in Docker:

```sh
docker build -t signal-grid .
docker run --rm -p 127.0.0.1:8091:8091 -v signal-grid-data:/app/data signal-grid
```

## What happens when something goes wrong

- **Both players move at once.** Each edit includes the last board revision the client saw. SQLite commits against that revision. A stale edit gets HTTP 409 and the updated board so the player can try the move again.
- **The network drops.** The last board stays visible, editing pauses, and polling resumes automatically. The player can also retry immediately. A server restart preserves the rooms in the SQLite file.
- **An invite reaches a third person.** The first two seats have separate credentials. Once both are taken, further joins are rejected. The invite URL contains only the room code. The browser keeps its seat token in session storage, and the database stores its hash.

## Design

The React and TypeScript interface and the Express API share one origin. Clients poll with a seat-specific ETag, so unchanged boards return HTTP 304 without a JSON body. For a two-player room and a 16-square board this keeps recovery and deployment simple. Push updates or a datastore shared across instances would be reasonable next steps if the app needed more traffic.

The puzzle solution and unshared clues stay on the server. The app has no accounts or public room directory. Session storage preserves a seat in its own tab while it stays open. The local Express server uses a SQLite file. The hosted Worker uses the same room rules with D1 and expires rooms after 24 hours.

## Checks

```sh
npm test
npm run build
```

The tests check puzzle uniqueness, private clues, joins, stale concurrent writes, repeated moves, invalid moves, hint limits, solved boards, HTTP 304 behavior, and persistence across a database restart. GitHub Actions runs the tests and builds the hosted Worker. The hosted tests exercise the same two-seat flow and check room expiration.

A two-tab browser check covered joining a room, seeing the other player's moves, and returning to the same board after a refresh.
