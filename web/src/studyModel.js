// Only the student's study records cross the pairing channel. A note belongs
// to the module item. AI results and quiz answers also belong to one file
// revision and interface language.
const fieldPattern = /^[a-f0-9]{64}\.(zh|en)\.(summary|quiz|chat)$/;
export const materialLocked = m => Boolean(m.locked || m.locked_for_user || m.state === "locked" ||
  m.published === false || m.content_details?.locked_for_user || m.mastery_path?.locked);
// Older course lists may predate the lock flag. Refresh both lists before sharing.
export const studyEligible = row => row?.locked === false && !materialLocked(row) &&
  typeof row.id === "string" && /^canvas-material-[1-9]\d{0,19}-[1-9]\d{0,19}$/.test(row.id);

const requireValue = ok => { if (!ok) throw Error("DENIED"); };
const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
function shape(value, names) {
  requireValue(object(value) && Object.keys(value).length === names.length && names.every(k=>Object.hasOwn(value,k)));
}
function text(value, max) {
  requireValue(typeof value === "string" && value.length <= max);
  return value;
}
function list(value, max, convert) {
  requireValue(Array.isArray(value) && value.length <= max);
  return Array.from(value, convert);
}
const short = s=>text(s,2000);

export function fieldKey(version, lang, kind) {
  const key = [version,lang,kind].join(".");
  requireValue(fieldPattern.test(key));
  return key;
}

export function cleanFields(fields) {
  requireValue(object(fields));
  const keys = Object.keys(fields);
  if (keys.length > 25) throw Error("LIMIT");
  const out = {};
  for (const key of keys) {
    const v = fields[key];
    if (key === "note") { out[key] = text(v,12000); continue; }
    const kind = fieldPattern.exec(key)?.[2];
    requireValue(kind);
    if (kind === "summary") {
      shape(v, ["overview","keyPoints","examTips"]);
      out[key] = {overview:short(v.overview),keyPoints:list(v.keyPoints,8,short),examTips:list(v.examTips,6,short)};
    } else if (kind === "chat") {
      out[key] = list(v,8,row=>{
        shape(row,["question","answer"]);
        return {question:text(row.question,1500),answer:text(row.answer,8000)};
      });
    } else {
      shape(v,["quiz","answers"]);
      const quiz = list(v.quiz,6,q=>{
        shape(q, ["question","options","answerIndex","explanation"]);
        const options = list(q.options,6,short);
        requireValue(options.length >= 2 && Number.isInteger(q.answerIndex) && q.answerIndex>=0 && q.answerIndex<options.length);
        return {question:short(q.question),options,answerIndex:q.answerIndex,explanation:short(q.explanation)};
      });
      requireValue(quiz.length > 0 && v.answers?.length === quiz.length);
      const answers = list(v.answers,6,(i,n)=>{
        requireValue(i===null || (Number.isInteger(i) && i>=0 && i<quiz[n].options.length));
        return i;
      });
      out[key] = {quiz,answers};
    }
  }
  if (JSON.stringify(out).length > 1024*1024) throw Error("LIMIT");
  return out;
}
export function studyView(fields, version, lang) {
  const prefix = version + "." + lang + ".";
  const q = fields[prefix+"quiz"];
  return {version:version||"",note:fields.note||"",summary:fields[prefix+"summary"]||null,
    quiz:q?.quiz||null,answers:q?.answers||[],chat:fields[prefix+"chat"]||[]};
}

export function aiText(value, limit = 160) {
  if (typeof value !== "string") return "";
  return value.replace(/\b(?:[a-z][\w+.-]*:\/\/|www\.)[^\s<>]+/ig, "[link]")
    .replace(/\b(?:sk-[\w-]{8,}|Bearer\s+[\w./=-]+|(?:session|token|password|(?:api[-_]?)?key)\s*[:=]\s*[^\s&]+)/ig, "[private]")
    .trim().slice(0, limit);
}
