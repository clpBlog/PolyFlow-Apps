import { ApiError } from "./ApiError.js";

// Match the private gradebook's limits and Canvas IDs, including string IDs.
const canvasId = value => /^[1-9]\d{0,19}$/.test(String(value)) ? String(value) : null;
const title = (value, limit = 200) => typeof value === "string" ? [...value.trim()].slice(0, limit).join("") : "";
const round = (value, digits) => Number(value.toFixed(digits));
const score = (value, max, digits) => Number.isFinite(value) && value >= 0 && value <= max ? round(value, digits) : null;

function parseGroup(group, seen) {
  const items = [];
  for (const a of Array.isArray(group?.assignments) ? group.assignments : []) {
    const id = canvasId(a?.id);
    const name = title(a?.name);
    if (!id || !name || seen.has(id) || a.published === false || a.omit_from_final_grade === true) continue;
    const pts = Math.max(0, Number(a.points_possible) || 0);
    if (pts > 10000 || (pts <= 1 && /class[-_\s]*attendance/i.test(name))) continue;
    seen.add(id);
    const maxScore = pts > 0 ? Math.max(0.01, round(pts, 2)) : 100;
    const earned = score(a.submission?.score, Math.min(maxScore * 1.5, 10000), 3);
    const workflow = String(a.submission?.workflow_state || "").toLowerCase();
    const status = earned !== null || workflow === "graded" ? "graded"
      : ["submitted", "pending_review"].includes(workflow) ? "submitted" : "unsubmitted";
    items.push({ id: "ca-" + id, title: name, pts, weight: 0, score: earned, maxScore, status });
  }
  return { items, weight: Math.min(100, Math.max(0, Number(group?.group_weight) || 0)) };
}

// Use point shares where available. Keep the rounding remainder on the last
// positive item, as the Python connector does, without exceeding the group.
function allocate(items, percent) {
  const points = items.reduce((total, item) => total + item.pts, 0);
  const eligible = points ? items.filter(item => item.pts > 0) : items;
  let remaining = Math.round(percent * 10);
  for (const [index, item] of eligible.entries()) {
    const share = points ? item.pts / points : 1 / eligible.length;
    const units = index === eligible.length - 1 ? remaining : Math.min(remaining, Math.round(share * percent * 10));
    item.weight = units / 10;
    remaining -= units;
  }
}

export async function fetchGrades(list) {
  const rows = await list("/api/v1/courses?enrollment_state=active&include[]=total_scores&per_page=50");
  if (!Array.isArray(rows)) throw new ApiError(502, "GRADES_FETCH_FAILED", "暂时无法从 Canvas 读取课程成绩列表。");
  const courses = [];
  const seen = new Set();
  let gradedItemsCount = 0;
  for (const course of rows) {
    const courseKey = canvasId(course?.id);
    const name = title(course?.name);
    if (!courseKey || !name || seen.has(courseKey)) continue;
    seen.add(courseKey);
    let rowsForCourse;
    try {
      rowsForCourse = await list(`/api/v1/courses/${courseKey}/assignment_groups?include[]=assignments&include[]=submission&per_page=100`);
    } catch (error) {
      // Some courses expose totals only. Expired login and network errors
      // must reach the caller before any changes are made to saved grades.
      if (![403, 404].includes(error.status)) throw error;
      rowsForCourse = [];
    }
    const seenItems = new Set();
    const groups = rowsForCourse.map(group => parseGroup(group, seenItems)).filter(group => group.items.length);
    const flat = groups.flatMap(group => group.items).slice(0, 60);
    if (course.apply_assignment_group_weights && groups.some(group => group.weight > 0)) {
      for (const group of groups) allocate(group.items, group.weight);
    } else {
      allocate(flat, 100);
    }
    const items = flat.map(({ pts, ...item }) => item);
    gradedItemsCount += items.filter(item => item.score !== null).length;
    courses.push({ courseKey, name, code: title(course.course_code, 60),
      canvasCurrentScore: score(course.enrollments?.[0]?.computed_current_score, 200, 2), items });
    if (courses.length === 80) break;
  }
  return { courses, gradedItemsCount };
}

const itemId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), n => n.toString(16).padStart(2, "0")).join("");
const scales = new Set(["polyu43", "std40"]);
const validTargets = new Set(["A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D"]);
const validStatuses = new Set(["", "graded", "submitted", "unsubmitted"]);

export function isNonCreditTitle(name = "", code = "") {
  const combined = `${name} ${code}`;
  return /academic integrity|it security|online tutorial|extracurricular|orientation|\bclc\b|understanding china|uchksar|polyu1002|认识中国|香港特别行政区|学术诚信|课外课程|安全在线培训/i.test(combined);
}

function invalid(message = "成绩算分数据格式无效。") {
  throw new ApiError(400, "INVALID_GRADEBOOK", message);
}

function cleanText(value, max, allowEmpty = true) {
  if (typeof value !== "string") invalid();
  const trimmed = value.trim();
  if ((!allowEmpty && !trimmed) || [...trimmed].length > max) invalid();
  return trimmed;
}

function cleanNumber(value, min, max, allowNull = false) {
  if (allowNull && (value === null || value === "" || value === undefined)) return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) invalid();
  return Math.round(num * 1000) / 1000;
}

function validateItem(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid();
  const id = cleanText(raw.id, 120, false);
  const title = cleanText(raw.title, 200, false);
  const weight = cleanNumber(raw.weight ?? 0, 0, 100, false);
  const score = cleanNumber(raw.score, 0, 10000, true);
  const maxScore = cleanNumber(raw.maxScore ?? 100, 0.01, 10000, false);
  if (score !== null && score > maxScore * 1.5) invalid("单项得分超出合理满分范围。");
  const rawStatus = typeof raw.status === "string" ? raw.status.trim() : "";
  const status = validStatuses.has(rawStatus) ? rawStatus : "";
  return status ? { id, title, weight, score, maxScore, status } : { id, title, weight, score, maxScore };
}

function validateCoursePlan(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid();
  const courseKey = cleanText(raw.courseKey, 160, false);
  const name = cleanText(raw.name, 200, false);
  const code = cleanText(raw.code || "", 60, true);
  const credits = cleanNumber(raw.credits ?? 3, 0, 20, false);
  const includeGpa = raw.includeGpa !== false;
  const targetGrade = validTargets.has(raw.targetGrade) ? raw.targetGrade : "A";
  const canvasCurrentScore = cleanNumber(raw.canvasCurrentScore, 0, 200, true);
  if (!Array.isArray(raw.items) || raw.items.length > 60) invalid("每门课最多添加 60 个评分项。");
  const seen = new Set();
  const items = raw.items.map(item => {
    const clean = validateItem(item);
    if (seen.has(clean.id)) invalid("评分项编号重复。");
    seen.add(clean.id);
    return clean;
  });
  return {
    courseKey,
    name,
    code,
    credits,
    includeGpa,
    targetGrade,
    ...(canvasCurrentScore !== null ? { canvasCurrentScore } : {}),
    items
  };
}

export function validatePayload(body, requireRevision = false) {
  if (!body || typeof body !== "object" || Array.isArray(body)) invalid();
  if (requireRevision && (!Number.isSafeInteger(body.revision) || body.revision < 0)) {
    invalid("保存算分表时需要提供当前版本号。");
  }
  const scale = scales.has(body.scale) ? body.scale : "polyu43";
  if (!Array.isArray(body.courses) || body.courses.length > 80) invalid();
  const keys = new Set();
  const courses = body.courses.map(course => {
    const clean = validateCoursePlan(course);
    if (keys.has(clean.courseKey)) invalid("课程算分项重复。");
    keys.add(clean.courseKey);
    return clean;
  });
  return { scale, courses };
}

function isUntouchedPlaceholder(items) {
  return (
    Array.isArray(items) &&
    items.length === 2 &&
    items.every(it => it.score === null && /平时作业|期末考试|期末考核/.test(it.title || ""))
  );
}

export function mergeCanvasCourses(existingCourses, remoteCourses) {
  const merged = existingCourses.map(c => ({ ...c, items: c.items.map(it => ({ ...it })) }));
  const byKey = new Map(merged.map(c => [c.courseKey, c]));

  for (const remote of remoteCourses) {
    const key = String(remote.courseKey || "").trim();
    if (!key) continue;
    const nonCredit = isNonCreditTitle(remote.name, remote.code);
    let target = byKey.get(key);
    if (!target && remote.code) {
      target = merged.find(c => c.code && c.code === remote.code);
    }

    const incomingItems = Array.isArray(remote.items) ? remote.items : [];
    const defaultFallback = [
      { id: itemId(), title: "平时作业 / 小组项目", weight: 50, score: null, maxScore: 100 },
      { id: itemId(), title: "期末考试 / 期末报告", weight: 50, score: null, maxScore: 100 }
    ];

    if (!target) {
      const created = validateCoursePlan({
        courseKey: key,
        name: remote.name || key,
        code: remote.code || "",
        credits: nonCredit ? 0 : 3,
        includeGpa: !nonCredit,
        targetGrade: "A",
        canvasCurrentScore: remote.canvasCurrentScore ?? null,
        items: incomingItems.length ? incomingItems : defaultFallback
      });
      merged.push(created);
      byKey.set(created.courseKey, created);
      continue;
    }

    if (remote.code && !target.code) target.code = remote.code;
    if (remote.canvasCurrentScore !== null && remote.canvasCurrentScore !== undefined) {
      target.canvasCurrentScore = remote.canvasCurrentScore;
    }

    const placeholder = isUntouchedPlaceholder(target.items);
    if (placeholder && nonCredit) {
      target.credits = 0;
      target.includeGpa = false;
    }

    if (!incomingItems.length) continue;

    if (placeholder) {
      target.items = incomingItems.map(validateItem);
    } else {
      const existingById = new Map(target.items.map(it => [it.id, it]));
      const existingByTitle = new Map(target.items.map(it => [it.title.trim().toLowerCase(), it]));
      for (const inc of incomingItems) {
        const match = existingById.get(inc.id) || existingByTitle.get(inc.title.trim().toLowerCase());
        if (match) {
          match.id = inc.id;
          if (inc.score !== null && inc.score !== undefined) {
            match.score = inc.score;
          }
          if (inc.maxScore > 0) match.maxScore = inc.maxScore;
          if (inc.status) match.status = inc.status;
        } else if (target.items.length < 60) {
          target.items.push(validateItem({ ...inc, weight: 0 }));
        }
      }
    }
  }

  return merged.slice(0, 80);
}

