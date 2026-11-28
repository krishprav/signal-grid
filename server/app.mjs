import express from "express";
import { resolve } from "node:path";
import { RoomError } from "./store.mjs";

function seatToken(req) {
  const authorization = req.header("authorization");
  return authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
}

export function createApp(store, webRoot) {
  const app = express();
  app.disable("x-powered-by");
  const api = express.Router();
  api.use(express.json({ limit: "8kb" }));
  api.use((_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });
  api.get("/health", (_req, res) => res.json({ status: "ok" }));
  api.post("/rooms", (_req, res) => res.status(201).json(store.createRoom()));
  api.post("/rooms/:code/join", (req, res) => {
    res.status(201).json(store.joinRoom(req.params.code));
  });
  api.get("/rooms/:code", (req, res) => {
    const room = store.getRoom(req.params.code, seatToken(req));
    const etag = '"' + room.code + "-" + room.seat + "-" + room.revision + '"';
    res.set("ETag", etag);
    if (req.header("if-none-match") === etag) return res.status(304).end();
    res.json(room);
  });
  api.post("/rooms/:code/moves", (req, res) => {
    res.json(store.markTile(req.params.code, seatToken(req), req.body || {}));
  });
  api.post("/rooms/:code/hints", (req, res) => {
    res.json(store.shareClue(req.params.code, seatToken(req), req.body || {}));
  });
  api.use((_req, res) => res.status(404).json({ error: "That endpoint was not found." }));
  app.use("/api", api);
  if (webRoot) app.use(express.static(resolve(webRoot)));
  app.use((error, _req, res, _next) => {
    if (error instanceof RoomError) return res.status(error.status).json({ error: error.message, room: error.room });
    if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Send valid JSON." });
    if (error.type === "entity.too.large") return res.status(413).json({ error: "Request is too large." });
    console.error(error);
    res.status(500).json({ error: "Something went wrong. Try again." });
  });
  return app;
}
