import { build } from "esbuild";
import { readFile, readdir } from "node:fs/promises";
import { extname } from "node:path";
import { createRequire } from 'module';

var require = createRequire(import.meta.url);
var module = { exports: {} };

const types = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const assets = {
  "/": { content: await readFile("dist/index.html", "utf8"), type: "text/html; charset=utf-8" },
};
for (const file of await readdir("dist/assets")) {
  const type = types[extname(file)];
  if (!type) throw new Error("Unsupported bundled asset: " + file);
  assets["/assets/" + file] = { content: await readFile("dist/assets/" + file, "utf8"), type };
}

await build({
  stdin: {
    contents: 'import { handleRequest } from "./hosting/worker.mjs";\n' +
      "const assets = " + JSON.stringify(assets) + ";\n" +
      "export default { fetch(request, env) { return handleRequest(request, env, assets); } };",
    resolveDir: process.cwd(),
    sourcefile: "site-entry.mjs",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  outfile: "dist/server/index.js",
});
