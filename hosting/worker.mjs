import { RoomError } from "../server/room-state.mjs";
import { createD1RoomStore } from "./d1-store.mjs";

const API_HEADERS = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const ROOM_PATH = /^\/api\/rooms\/([^/]+)(?:\/(join|moves|hints))?$/;

function json(data, status = 200, extra = {}) {
  return Response.json(data, { status, headers: { ...API_HEADERS, ...extra } });
}

async function readJson(request) {
  if (!request.body) throw new RoomError(400, "Send valid JSON.");
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 8 * 1024) {
        await reader.cancel().catch(() => {});
        throw new RoomError(413, "Request is too large.");
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const parsed = JSON.parse(text + decoder.decode());
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new RoomError(400, "Send a JSON object.");
  }
}

function auth(request) {
  const authorization = request.headers.get("authorization");
  return authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
}

async function api(request, path, database) {
  const method = request.method;
  const store = createD1RoomStore(database);
  if (path === "/api/health" && method === "GET") {
    await database.prepare("SELECT 1 FROM rooms LIMIT 1").first();
    return json({ status: "ok" });
  }
  if (path === "/api/rooms" && method === "POST") return json(await store.createRoom(), 201);
  const match = ROOM_PATH.exec(path);
  if (match) {
    const [, code, action] = match;
    if (!action && method === "GET") {
      const room = await store.getRoom(code, auth(request));
      const etag = '"' + room.code + "-" + room.seat + "-" + room.revision + '"';
      if (request.headers.get("if-none-match") === etag) {
        return new Response(null, { status: 304, headers: { ...API_HEADERS, ETag: etag } });
      }
      return json(room, 200, { ETag: etag });
    }
    if (method === "POST") {
      if (action === "join") return json(await store.joinRoom(code), 201);
      if (action === "moves") return json(await store.markTile(code, auth(request), await readJson(request)));
      if (action === "hints") return json(await store.shareClue(code, auth(request), await readJson(request)));
    }
  }
  return json({ error: "That endpoint was not found." }, 404);
}

export async function handleRequest(request, env, assets) {
  const path = new URL(request.url).pathname;
  if (path.startsWith("/api/")) {
    try {
      return await api(request, path, env.DB);
    } catch (error) {
      if (error instanceof RoomError) return json({ error: error.message, room: error.room }, error.status);
      console.error("Signal Grid request failed:", error.message);
      return json({ error: "Something went wrong. Try again." }, 500);
    }
  }

  if ((request.method === "GET" || request.method === "HEAD") && Object.hasOwn(assets, path)) {
    const { content, type } = assets[path];
    return new Response(request.method === "HEAD" ? null : content, { headers: {
      "Content-Type": type,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": path === "/" ? "no-cache" : "public, max-age=31536000, immutable",
    } });
  }
  return new Response("Page not found", { status: 404 });
}
