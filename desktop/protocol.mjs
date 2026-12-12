import { createPhoneLink } from "./phone-link.mjs";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { createDesktopBackend } from "../server/desktop-context.mjs";

const gamePaths = new Set(JSON.parse(readFileSync(new URL("./campus-files.json", import.meta.url), "utf8"))
  .map(name => "/campus-game/" + name));

export const site = "polyflow://workspace";
const origin = "https://polyflow.invalid"; // Internal router identity. Never resolved or fetched.
const routes = /^\/api\/(?:desktop\/(?:canvas(?:\/(?:saved|auto))?|outlook|outlook-web(?:\/(?:show|locate))?|ai)|integrations\/(?:status|canvas\/calendar|outlook)|(?:canvas|outlook)\/sync|personal-(?:tasks|schedule)(?:\/[\w-]+)?|materials\/(?:inspect|file|note|quiz|summarize|study|ask|answers)|workspace-state|gradebook(?:\/sync-canvas)?|mail-reader\/(?:state|scan|current|locate|summarize|translate|chat)|translations|ai\/[\w-]+|copilot\/[\w/-]+)$/;

export function isWorkspace(url) {
  try {
    const u = new URL(url);
    return u.protocol === "polyflow:" && u.host === "workspace" && !u.username && !u.password;
  } catch { return false; }
}

// Reuse the private router in-process. No workbench HTTP listener, IPC bridge
// or owner password is exposed to web pages, the network or user configuration.
export async function workspaceProtocol(options) {
  const password = randomBytes(32).toString("hex");
  const handle = await createDesktopBackend({ ...options, password, origin });
  const phone = createPhoneLink(options);
  options.onPhoneReady?.(phone.stop);
  return async request => {
    const url = new URL(request.url);
    const path = url.pathname || "/";
    const from = request.headers.get("origin");
    if (!isWorkspace(url) || (from && from !== site) || request.headers.get("sec-fetch-site") === "cross-site") {
      return new Response(null, { status: 403 });
    }
    if (path === "/api/desktop/phone") {
      if (request.method === "GET") return Response.json(phone.info());
      if (request.method !== "POST") return new Response(null, {status:405});
      try { return Response.json(await phone.control(await request.json())); }
      catch { return Response.json({message:"请确认网络连接，再重新配对。"}, {status:409}); }
    }
    if (request.method !== "GET" && ["/api/desktop/canvas", "/api/desktop/canvas/saved",
        "/api/desktop/outlook-web", "/api/desktop/outlook", "/api/integrations/outlook"].includes(path)) phone.stop();
    if (path.startsWith("/api/") ? !routes.test(path)
      : !gamePaths.has(path) && !/^\/(?:index\.html|manifest\.webmanifest|(?:assets|styles|vendor|src)\/[\w./-]+)?$/.test(path)) {
      return new Response(null, { status: 404 });
    }
    const req = request.body ? Readable.fromWeb(request.body) : Readable.from([]);
    Object.assign(req, {
      method: request.method, url: path + url.search, socket: { remoteAddress: "desktop" },
      headers: { ...Object.fromEntries(request.headers), origin,
        authorization: "Basic " + Buffer.from("polyflow:" + password).toString("base64") }
    });
    const headers = new Headers();
    let status = 200, body;
    const res = Object.assign(new EventEmitter(), {
      setHeader: (key, value) => headers.set(key, value),
      writeHead(code, fields) {
        status = code;
        for (const [key, value] of Object.entries(fields || {})) headers.set(key, value);
      },
      end(content) { body = content; }
    });
    const close = () => { res.destroyed = true; res.emit("close"); };
    request.signal.addEventListener("abort", close, { once: true });
    try { await handle(req, res); }
    finally { request.signal.removeEventListener("abort", close); }
    if (gamePaths.has(path)) {
      if (path.endsWith(".woff2")) headers.set("content-type", "font/woff2");
      if (path.endsWith(".glb")) headers.set("content-type", "model/gltf-binary");
    }
    if (body && headers.get("content-type")?.includes("text/html")) {
      const map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(body.toString())?.[1] || "";
      const hash = createHash("sha256").update(map.replace(/\r\n/g, "\n")).digest("base64");
      // Only the packaged dashboard can open the bundled game. The game cannot embed pages.
      const frame = path === "/" || path === "/index.html" ? site + "/campus-game/index.html" : "'none'";
      // The existing Vue runtime compiles local templates with new Function.
      headers.set("content-security-policy", "default-src 'self'; script-src 'self' 'unsafe-eval' 'sha256-" + hash +
        "'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; font-src 'self' data: blob:; frame-src " + frame + "; object-src 'none'; base-uri 'none'; form-action 'none'");
    }
    return new Response(body, { status, headers });
  };
}
