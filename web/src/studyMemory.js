// Shared by the desktop service, the phone backend and the local preview.
// Memory is deliberately separate from material notes and the pairing protocol.
import { ApiError } from "./ApiError.js";
import { aiText } from "./studyModel.js";

export const memoryKinds = ["preference", "goal", "note"];
export const memoryLimit = 40;
const invalid = () => new ApiError(400, "MEMORY_INVALID", "请检查记忆内容与关联课程。");
const key = value => String(value ?? "").trim();
const norm = value => key(value).normalize("NFKC").toLowerCase().replace(/\s+/g, " ");

function checked(row) {
  if (!row || typeof row.id !== "string" || !/^[a-f0-9-]{32,36}$/i.test(row.id) ||
      !memoryKinds.includes(row.kind) || typeof row.text !== "string" || !row.text.trim() ||
      row.text.length > 400 || typeof row.courseId !== "string" || row.courseId.length > 100 ||
      typeof row.share !== "boolean") throw invalid();
  return { id: row.id, kind: row.kind, text: row.text.trim(), courseId: row.courseId, share: row.share };
}

export function memoryBook(owner, data = { revision: 0, items: [] }) {
  if (!Number.isSafeInteger(data?.revision) || data.revision < 0 ||
      !Array.isArray(data.items) || data.items.length > memoryLimit) throw invalid();
  return { owner, revision: data.revision, items: data.items.map(checked) };
}

function checkVersion(book, version) {
  if (book.owner !== version?.owner || book.revision !== version?.revision) {
    throw new ApiError(409, "MEMORY_CHANGED", "学习记忆或学校账号已变更，请重新载入。");
  }
}

export function changeMemory(book, courses, input) {
  checkVersion(book, input);
  const items = book.items.filter(item => item.id !== input.id);
  if (input.action === "remove") {
    if (items.length === book.items.length) throw invalid();
  } else if (input.action === "save") {
    const item = checked(input);
    if (item.courseId && !courses.some(c => key(c.id) === item.courseId)) throw invalid();
    items.unshift(item);
  } else throw invalid();
  return memoryBook(book.owner, { revision: book.revision + 1, items });
}

// A short code shared by two sections must never pull in either section's notes.
function courseMatches(courses, question) {
  const aliases = new Map();
  const q = norm(question).replace(/([a-z])\s+(?=\d)/g, "$1");
  for (const c of courses) {
    const code = norm(c.code).replace(/([a-z])\s+(?=\d)/g, "$1");
    const name = norm(c.name).replace(/([a-z])\s+(?=\d)/g, "$1");
    const short = code.match(/(?:^|[^a-z0-9])([a-z]{2,}\d{3,}[a-z]?)(?![a-z0-9])/)?.[1];
    for (const value of [name, code, short]) {
      if (!value || value.length < 2 || /^\d+$/.test(value)) continue;
      if (!aliases.has(value)) aliases.set(value, new Set());
      aliases.get(value).add(key(c.id));
    }
  }
  const result = new Set();
  for (const [value, ids] of aliases) {
    if (ids.size !== 1) continue;
    const i = q.indexOf(value);
    if (i < 0 || (/[a-z0-9]/.test(value[0]) && /[a-z0-9]/.test(q[i-1] || "")) ||
        (/[a-z0-9]/.test(value.at(-1)) && /[a-z0-9]/.test(q[i+value.length] || ""))) continue;
    result.add([...ids][0]);
  }
  return result;
}

export function selectMemory(book, courses, request) {
  if (!request.memory || !["study", "page", "all"].includes(request.scope)) return [];
  checkVersion(book, request.memory);
  const matched = courseMatches(courses, request.question);
  const rows = book.items.filter(item => item.share === true && (!item.courseId || matched.has(item.courseId)));
  return rows.sort((a,b) => Number(!!b.courseId) - Number(!!a.courseId)).slice(0, 6).map(item => {
    const course = courses.find(c => key(c.id) === item.courseId);
    return { kind: item.kind, text: aiText(item.text, 400), ...(course ? {course: aiText(course.name, 100)} : {}) };
  });
}

export function memoryCommand(value) {
  return /^(?:请)?记住(?:这条|这点)?[\s，,:：、]*|^remember(?:\s+that)?\b[\s,:]*/i.exec(value.trim())?.[0] || "";
}
