export { validScheduleDate, validClockRange } from "../web/src/scheduleModel.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ApiError, readJson, sendJson } from "./http.mjs";
import { serializeWrite, writePrivateJson } from "./private-json.mjs";

const defaults = { course: "", note: "" };
import { updateList } from "../web/src/scheduleModel.js";
const scheduleFile = directory => join(directory, "personal-schedule.json");
const newId = () => randomUUID().replaceAll("-", "");

export async function snapshot(file) {
  try {
    const data = JSON.parse(await readFile(file, "utf8"));
    if (!Number.isSafeInteger(data.revision) || !Array.isArray(data.items)) throw new Error("Invalid schedule list");
    data.items = data.items.map(item => ({ ...defaults, ...item }));
    return data;
  } catch (error) {
    if (error.code === "ENOENT") return { revision: 0, items: [] };
    throw error;
  }
}

function checkedRevision(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ApiError(400, "INVALID_SCHEDULE", "日程版本无效，请刷新后重试。");
  }
  return value;
}

function saveChanges(file, revision, id, method, body) {
  return serializeWrite(file, async () => {
    const current = await snapshot(file);
    if (revision !== undefined && revision !== current.revision) {
      throw new ApiError(409, "SCHEDULE_CONFLICT", "个人日程有更新，请查看最新日程后重试。");
    }
    if (updateList(current.items, id, method, body)) {
      current.revision++;
      await writePrivateJson(file, current);
    }
    return current;
  });
}

// Keep the phone's view independent of future desktop-only fields.
function phoneItem(item) {
  const { id, title, date, start, end, course, note, done, createdAt } = item;
  if ([id, title, date, start, end, course, note].some(value => typeof value !== "string")) {
    throw new Error("Invalid schedule item");
  }
  return { id, title, date, start, end, course, note, done: done === true,
    createdAt: Number.isSafeInteger(createdAt) ? createdAt : 0 };
}

export async function phoneSchedule(directory, op, { revision, id, body } = {}) {
  const file = scheduleFile(directory);
  let data;
  if (op === "list") {
    data = await snapshot(file);
  } else {
    if (!["create", "update", "delete"].includes(op)) {
      throw new ApiError(400, "INVALID_SCHEDULE", "不支持这个日程操作。");
    }
    if (op === "create" && id === undefined) id = newId();
    if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) {
      throw new ApiError(400, "INVALID_SCHEDULE", "日程编号无效。");
    }
    const method = { create: "POST", update: "PATCH", delete: "DELETE" }[op];
    data = await saveChanges(file, checkedRevision(revision), id, method, body);
  }
  return { revision: data.revision, items: data.items.map(phoneItem) };
}

export async function handlePersonalSchedule(request, response, dataRoot) {
  const path = request.url.split("?")[0];
  const match = /^\/api\/personal-schedule(?:\/([a-f0-9]{32}))?$/.exec(path);
  if (!match) throw new ApiError(404, "NOT_FOUND", "日程地址不存在。");
  let id = match[1];
  const file = scheduleFile(dataRoot);
  if (!id && request.method === "GET") {
    sendJson(response, 200, await snapshot(file));
    return;
  }
  if (!id && request.method === "POST") id = newId();
  else if (!id || !["PUT", "PATCH", "DELETE"].includes(request.method)) {
    throw new ApiError(405, "METHOD_NOT_ALLOWED", "不支持这个日程操作。");
  }
  const body = request.method === "DELETE" ? null : await readJson(request);
  const tag = request.headers?.["if-match"];
  const matchRevision = tag === undefined ? undefined : checkedRevision(
    typeof tag === "string" && /^(?:"\d+"|\d+)$/.test(tag) ? Number(tag.replaceAll('"', "")) : NaN
  );
  const data = await saveChanges(file, matchRevision, id, request.method, body);
  sendJson(response, 200, data);
}
