import { ApiError } from "./ApiError.js";
const defaults = { priority: "normal", course: "", note: "" };
const draftFields = ["title", "date", ...Object.keys(defaults)];


function validDate(date) {
  if (date === "") return true;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date && !date.startsWith("0000");
}

function taskFields(body, creating) {
  const allowed = creating ? draftFields : [...draftFields, "done"];
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length ||
      Object.keys(body).some(field => !allowed.includes(field))) {
    throw new ApiError(400, "INVALID_TASK", "待办格式无效。");
  }
  const fields = { ...body };
  if (creating || "title" in fields) {
    const title = typeof fields.title === "string" ? fields.title.trim() : "";
    if (!title || title.length > 240) throw new ApiError(400, "INVALID_TASK", "请输入 1 至 240 个字符的待办名称。");
    fields.title = title;
  }
  if ("date" in fields && !validDate(fields.date)) throw new ApiError(400, "INVALID_TASK", "请输入有效日期。");
  if ("done" in fields && typeof fields.done !== "boolean") throw new ApiError(400, "INVALID_TASK", "完成状态必须为布尔值。");
  if ("priority" in fields && !["high", "normal", "low"].includes(fields.priority)) {
    throw new ApiError(400, "INVALID_TASK", "优先级无效。");
  }
  for (const [field, max] of [["course", 80], ["note", 280]]) {
    if (field in fields && (typeof fields[field] !== "string" || [...fields[field]].length > max)) {
      throw new ApiError(400, "INVALID_TASK", "课程或备注的类型或长度无效。");
    }
  }
  return fields;
}

export function updateList(tasks, id, method, body) {
  const index = tasks.findIndex((task) => task.id === id);
  const task = tasks[index];
  if (method === "DELETE") {
    if (!task) return false;
    tasks.splice(index, 1);
    return true;
  }
  // Older clients use PUT with a client-generated ID to create and PUT {done} to toggle.
  const toggle = method === "PUT" && Object.hasOwn(body ?? {}, "done") && !Object.hasOwn(body, "title");
  if (method === "PATCH" || toggle) {
    const changes = taskFields(body, false);
    if (!task) throw new ApiError(404, "TASK_NOT_FOUND", "这条待办已删除。");
    if (Object.entries(changes).every(([field, value]) => task[field] === value)) return false;
    Object.assign(task, changes);
    return true;
  }
  const draft = taskFields(method === "PUT" && body?.date === null ? { ...body, date: "" } : body, true);
  draft.date ??= "";
  if (task) {
    // A retry from an older client does not know about metadata added on another device.
    if (Object.entries(draft).every(([field, value]) => task[field] === value)) return false;
    throw new ApiError(409, "TASK_EXISTS", "该待办编号已使用，请重新添加。");
  }
  tasks.push({ id, ...defaults, ...draft, done: false, createdAt: Date.now() });
  return true;
}

