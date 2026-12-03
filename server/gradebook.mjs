import { validatePayload, mergeCanvasCourses } from "../web/src/canvasGrades.js";
export { isNonCreditTitle } from "../web/src/canvasGrades.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ApiError, readJson, sendJson } from "./http.mjs";
import { serializeWrite, writePrivateJson } from "./private-json.mjs";

export function createGradebook({ directory, schoolLogin = null }) {
  const file = join(directory, "gradebook.json");

  async function readState() {
    let raw;
    try {
      raw = await readFile(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return { revision: 0, scale: "polyu43", courses: [] };
      throw error;
    }
    const parsed = JSON.parse(raw);
    if (!Number.isSafeInteger(parsed?.revision) || parsed.revision < 1) {
      throw new Error("Invalid stored gradebook revision");
    }
    const clean = validatePayload(parsed, false);
    return { revision: parsed.revision, ...clean, updatedAt: parsed.updatedAt || null };
  }

  async function saveState(input) {
    const clean = validatePayload(input, true);
    return serializeWrite(file, async () => {
      const current = await readState();
      if (input.revision !== current.revision) {
        throw new ApiError(409, "GRADEBOOK_CONFLICT", "另一台设备刚刚更新了成绩算分表，已载入最新数据。");
      }
      const next = {
        revision: current.revision + 1,
        scale: clean.scale,
        courses: clean.courses,
        updatedAt: new Date().toISOString()
      };
      await writePrivateJson(file, next);
      return next;
    });
  }

  async function syncFromCanvas() {
    if (!schoolLogin) {
      throw new ApiError(409, "SCHOOL_LOGIN_UNCONFIGURED", "尚未启用 Python 学校账号自动登录模块。");
    }
    const remote = await schoolLogin.fetchGrades();
    return serializeWrite(file, async () => {
      const current = await readState();
      const mergedCourses = mergeCanvasCourses(current.courses, remote.courses);
      const clean = validatePayload({ scale: current.scale, courses: mergedCourses }, false);
      const next = {
        revision: current.revision + 1,
        scale: clean.scale,
        courses: clean.courses,
        updatedAt: new Date().toISOString()
      };
      await writePrivateJson(file, next);
      return {
        ...next,
        syncedCourseCount: remote.courses.length,
        gradedItemsCount: remote.gradedItemsCount
      };
    });
  }

  async function handle(req, res, path) {
    if (path === "/api/gradebook/sync-canvas" && req.method === "POST") {
      await readJson(req, 4096).catch(() => ({}));
      sendJson(res, 200, await syncFromCanvas());
      return true;
    }
    if (path !== "/api/gradebook") return false;
    if (req.method === "GET") {
      sendJson(res, 200, await readState());
      return true;
    }
    if (req.method === "PUT") {
      const body = await readJson(req, 2 * 1024 * 1024);
      sendJson(res, 200, await saveState(body));
      return true;
    }
    throw new ApiError(405, "METHOD_NOT_ALLOWED", "不支持此成绩算分操作。");
  }

  return { handle, readState, syncFromCanvas };
}
