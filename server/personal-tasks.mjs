import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ApiError, readJson, sendJson } from "./http.mjs";
import { serializeWrite, writePrivateJson } from "./private-json.mjs";

const defaults = { priority: "normal", course: "", note: "" };
import { updateList } from "../web/src/tasksModel.js";
export async function snapshot(file) {
  try {
    const data = JSON.parse(await readFile(file, "utf8"));
    if (!Number.isSafeInteger(data.revision) || !Array.isArray(data.tasks)) throw new Error("Invalid task list");
    data.tasks = data.tasks.map(task => ({ ...defaults, ...task }));
    return data;
  } catch (error) {
    if (error.code === "ENOENT") return { revision: 0, tasks: [] };
    throw error;
  }
}

export async function handlePersonalTasks(request, response, dataRoot) {
  const path = request.url.split("?")[0];
  const match = /^\/api\/personal-tasks(?:\/([a-f0-9]{32}))?$/.exec(path);
  if (!match) throw new ApiError(404, "NOT_FOUND", "待办地址不存在。");
  let id = match[1];
  const file = join(dataRoot, "personal-tasks.json");
  if (!id && request.method === "GET") {
    sendJson(response, 200, await snapshot(file));
    return;
  }
  if (!id && request.method === "POST") id = randomUUID().replaceAll("-", "");
  else if (!id || !["PUT", "PATCH", "DELETE"].includes(request.method)) {
    throw new ApiError(405, "METHOD_NOT_ALLOWED", "不支持这个待办操作。");
  }
  const body = request.method === "DELETE" ? null : await readJson(request);
  const data = await serializeWrite(file, async () => {
    const data = await snapshot(file);
    if (updateList(data.tasks, id, request.method, body)) {
      data.revision++;
      await writePrivateJson(file, data);
    }
    return data;
  });
  sendJson(response, 200, data);
}
