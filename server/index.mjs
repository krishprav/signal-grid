import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createApp } from "./app.mjs";
import { createRoomStore } from "./store.mjs";

const dbPath = resolve(process.env.SIGNAL_GRID_DB || "data/signal-grid.sqlite");
mkdirSync(dirname(dbPath), { recursive: true });
const store = createRoomStore(dbPath);
const port = Number(process.env.PORT || 8091);
const host = process.env.HOST || "127.0.0.1";
const server = createApp(store, "dist").listen(port, host, () => {
  console.log("Signal Grid listening on http://" + host + ":" + port);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close(() => store.close()));
}
