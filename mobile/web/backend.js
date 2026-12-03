// Bundled next to the shared web/src directory. The native login screen owns
// its own school session. This module only receives parsed Canvas responses.
import { createPhoneAI } from "./ai.js";
import { createMaterials } from "./materials.js";
import { ApiError } from "../src/ApiError.js";
import { readCanvasData, reconcileCanvasSync } from "../src/canvasData.js";
import { fetchGrades, validatePayload, mergeCanvasCourses } from "../src/canvasGrades.js";
import { blankReader, readBackup } from "../src/mailReader.js";

const origin = "https://canvas.polyu.edu.hk";
const tenant = "https://canvas-polyu.instructure.com";
const outlook = "https://outlook.office.com";
const numericId = value => /^[1-9]\d{0,19}$/.test(String(value)) &&
  (typeof value === "string" || Number.isSafeInteger(value));
const login = () => new ApiError(401, "CANVAS_BROWSER_LOGIN_REQUIRED", "请在手机上重新登录理大 Canvas。");
const unavailable = () => new ApiError(503, "CANVAS_UNAVAILABLE", "暂时连不上 Canvas。请检查网络后重试。");
const mismatch = () => new ApiError(409, "CANVAS_ACCOUNT_CHANGED", "学校账号与此工作台不一致。请用原账号登录。");
const validCanvas = url => !url.username && !url.password && [origin, tenant].includes(url.origin);
const gradeDefault = { scale: "polyu43", courses: [], revision: 0 };

export function createMobileBackend({ native, read, write, study }) {
  const ai = createPhoneAI({native,read,write});
  const materials = createMaterials({native,read,write,study,checkedLoad,page,complete:ai.complete});
  let needsLogin = false;
  // Order logout, refresh and grade writes so a slow read cannot restore a
  // cleared account or overwrite a concurrent manual grade edit.
  let active = Promise.resolve();
  function serial(fn) {
    const result = active.then(fn);
    active = result.catch(() => {});
    return result;
  }

  async function page(path) {
    try {
      const result = JSON.parse(await native("canvas", path));
      if (result.json == null || Array.isArray(result.json.errors)) throw unavailable();
      return result;
    } catch (e) {
      if (e.message === "LOGIN_REQUIRED") throw login();
      if (["DENIED", "NOT_FOUND"].includes(e.message)) {
        throw new ApiError(e.message === "DENIED" ? 403 : 404, e.message,
          e.message === "DENIED" ? "学校暂未开放这项课程内容。" : "Canvas 找不到这份资料。请同步课程后重试。");
      }
      throw unavailable();
    }
  }
  async function canvasList(path) {
    const root = new URL(path, origin);
    const rows = [], seen = new Set();
    while (path) {
      if (seen.has(path) || seen.size >= 30) throw unavailable();
      seen.add(path);
      const { json, link } = await page(path);
      if (!Array.isArray(json) || rows.length + json.length > 3000) throw unavailable();
      rows.push(...json);
      const next = /<([^>]+)>\s*;\s*rel\s*=\s*"?next\b/i.exec(link || "");
      if (!next) break;
      const url = new URL(next[1], root);
      if (!validCanvas(url) || url.pathname !== root.pathname) throw unavailable();
      path = url.pathname + url.search;
    }
    return rows;
  }

  async function ownerHash(id) {
    const value = origin + "/" + id;
    if (!crypto.subtle) return native("digest", value);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
  }
  async function verify(expected) {
    const { json } = await page("/api/v1/users/self");
    if (!numericId(json?.id)) throw login();
    const id = String(json.id);
    const paired = await read("paired-owner", "");
    if ((expected && expected !== id) || (paired && paired !== await ownerHash(id))) {
      needsLogin = true;
      await native("logout").catch(() => {});
      throw mismatch();
    }
    return id;
  }
  async function checkedLoad(fn) {
    try {
      const previous = await read("canvas-owner", "");
      const id = await verify(previous);
      if (!previous) await write("canvas-owner", id);
      const result = await fn();
      await verify(id);
      needsLogin = false;
      return result;
    } catch (error) {
      if (error.status === 401) needsLogin = true;
      throw error;
    }
  }
  async function refresh() {
    const old = await read("canvas", null);
    const next = await checkedLoad(() => readCanvasData({ baseUrl: origin }, {
      canvasList, desktop: true, phone: true, canvasFetch: async path => (await page(path)).json
    }));
    reconcileCanvasSync(next, old);
    await write("canvas", next);
    return next;
  }
  async function status() {
    const cache = await read("canvas", null);
    const mail = await read("outlook", null);
    return {
      app: { name: "PolyFlow", institution: "PolyU", personalTasksSync: true, workspaceStateSync: false },
      canvas: { configured: !!cache, source: cache ? "browser" : null, baseUrl: origin, cachedAt: cache?.fetchedAt,
        connectionId: await read("canvas-owner", ""), browserNeedsLogin: needsLogin },
      outlook: { configured: !!mail, source: mail ? "phone" : null, webEnabled: false, graphEnabled: false },
      deepseek: await ai.status()
    };
  }
  async function open(url) {
    const target = new URL(url);
    if (validCanvas(target) && /^\/courses\/[1-9]\d*(?:\/modules|\/(?:assignments|modules\/items)\/[1-9]\d*)?\/?$/.test(target.pathname)) {
      await native("open", origin + target.pathname);
    } else if (target.origin === outlook && !target.username && !target.password && target.pathname.startsWith("/mail/")) {
      await native("open", target.href);
    } else throw new ApiError(400, "LINK_UNSUPPORTED", "请在学校的网页查看此链接。");
    return {};
  }
  async function gradeSave(body, sync) {
    const current = await read("gradebook", gradeDefault);
    let remote;
    if (sync) {
      remote = await checkedLoad(() => fetchGrades(canvasList));
      body = { ...current, courses: mergeCanvasCourses(current.courses, remote.courses) };
    }
    if (current.revision !== body.revision) throw new ApiError(409, "GRADEBOOK_CONFLICT", "算分表已更新。");
    const next = { ...validatePayload(body, true), revision: current.revision + 1 };
    await write("gradebook", next);
    return { ...next, gradedItemsCount: remote?.gradedItemsCount };
  }
  async function reader(body) {
    let local = await read("phone-reader", null);
    if (!local) {
      const shared = await read("mail-reader", null);
      local = { ...(shared ? readBackup(shared) : blankReader()), revision: shared ? 1 : 0 };
      if (shared) await write("phone-reader", local);
    }
    if (!body) return local;
    if (local.revision !== body.revision) throw new ApiError(409, "MAIL_READER_CONFLICT", "邮件资料已更新。");
    const next = { ...readBackup(body), revision: local.revision + 1 };
    await write("phone-reader", next);
    return next;
  }
  async function route(url, method, body) {
    const path = url.pathname;
    if (path.startsWith("/api/materials/")) return materials(url,method,body);
    if (path.startsWith("/api/ai/") || path.startsWith("/api/copilot/") || path.startsWith("/api/mobile/ai") ||
        /^\/api\/mail-reader\/(chat|summarize|translate)$/.test(path)) return ai.request(path,method,body);
    switch (method + " " + path) {
      case "GET /api/integrations/status": return status();
      case "POST /api/mobile/open": return open(body.url);
      case "POST /api/mobile/canvas":
        return serial(async () => {
          if (!body?.alreadySignedIn) {
            try { await native("login"); }
            catch (error) {
              if (error.message === "CANCELLED") throw new ApiError(400, "CANCELLED", "已取消学校登录。");
              if (error.message === "LOGIN_REQUIRED") throw login();
              throw new ApiError(503, "LOGIN_UNAVAILABLE", "打不开学校登录页，请检查网络后重试。");
            }
          }
          await refresh();
          return {};
        });
      case "DELETE /api/mobile/canvas":
        return serial(async () => {
          await native("logout");
          await write("canvas", null);
          needsLogin = false;
          // Keep the owner binding for saved grades, task and mail data.
          return {};
        });
      case "GET /api/canvas/sync": {
        const cache = await read("canvas", null);
        if (!cache) throw login();
        if (!url.searchParams.has("refresh")) return cache;
        return serial(async () => {
          if (!await read("canvas", null)) throw login();
          try { return await refresh(); }
          catch (e) {
            if (!(e instanceof ApiError)) throw e;
            return { ...cache, warning: e.message + " 当前显示上次同步的课程。", warningCode: needsLogin ? login().code : e.code };
          }
        });
      }
      case "GET /api/outlook/sync": return read("outlook", { mails: [], events: [] });
      case "GET /api/mail-reader/state": return serial(() => reader());
      case "PUT /api/mail-reader/state": return serial(() => reader(body));
      case "GET /api/mobile/mail-copy": {
        const copy = await read("mail-reader", null);
        if (!copy) throw new ApiError(404, "NO_COPY", "请先连接电脑并同步邮件。");
        return readBackup(copy);
      }
      case "GET /api/gradebook": return read("gradebook", gradeDefault);
      case "PUT /api/gradebook": return serial(() => gradeSave(body, false));
      case "POST /api/gradebook/sync-canvas": return serial(() => gradeSave(null, true));
      case "GET /api/translations": return {items:{}};
      default: throw new ApiError(404, "UNSUPPORTED", "此功能请在电脑上的 PolyFlow 使用。");
    }
  }

  return async (path, method = "GET", body) => {
    try {
      return await route(new URL(path, "https://local.invalid"), method, body);
    } catch (error) {
      const e = error instanceof ApiError ? error
        : new ApiError(503, "PHONE_UNAVAILABLE", "操作未完成，请检查手机网络和存储空间后重试。");
      return new Response(JSON.stringify({ code: e.code, message: e.message }), {
        status: e.status, headers: { "content-type": "application/json" }
      });
    }
  };
}
