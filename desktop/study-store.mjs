import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { serializeWrite, writePrivateJson } from "../server/private-json.mjs";
import { cleanFields, fieldKey, materialLocked, studyEligible } from "../web/src/studyModel.js";

const validHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validId = value => typeof value === "string" && /^canvas-material-[1-9]\d{0,19}-[1-9]\d{0,19}$/.test(value);
export { materialLocked };

export function materialCacheHash(id, source = "") {
  return createHash("sha256").update(`${id}\n${source}`).digest("hex");
}

export function studyVersion(bytes) {
  return createHash("sha512").update(bytes).digest("hex").slice(0, 64);
}

async function json(path) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

// All writers run in one process. Keep only revision numbers in memory so
// repeated LAN polls don't read every note and chat history.
const revisions = new Map();

export function studyStore(dir) {
  const keyOf = record => materialCacheHash(record.cacheScope, record.id);
  const cache = record => resolve(dir, "material-cache", materialCacheHash(keyOf(record), record.source));
  const fileOf = record => resolve(dir, "material-study", keyOf(record) + ".json");
  const notes = () => json(resolve(dir, "material-notes.json"));

  async function versionOf(record, stored) {
    if (!stored) stored = await json(cache(record) + ".json");
    if (!stored) return "";
    if (validHash(stored.version)) return stored.version;
    if (!stored.hasBinary) return studyVersion(stored.text || "");
    try { return studyVersion(await readFile(cache(record) + ".bin")); }
    catch (error) { if (error.code === "ENOENT") return ""; throw error; }
  }

  async function legacy(record, readNotes) {
    const fields = {};
    const put = (name, value) => {
      // An unusable legacy quiz should not prevent recovery of valid notes.
      try { Object.assign(fields, cleanFields({ [name]: value })); } catch {}
    };
    const note = (await readNotes())?.[keyOf(record)]?.text;
    if (note) put("note", note);
    const stored = await json(cache(record) + ".json");
    if (!stored || !(stored.summary || stored.quiz || stored.summaries || stored.quizzes)) return fields;
    const version = await versionOf(record, stored);
    if (!version) return fields;
    for (const lang of ["zh", "en"]) {
      const summary = stored.summaries?.[lang] || (!stored.summaries && lang === "zh" && stored.summary);
      const quiz = stored.quizzes?.[lang] || (!stored.quizzes && lang === "zh" && stored.quiz);
      if (summary) put(fieldKey(version, lang, "summary"), summary);
      if (Array.isArray(quiz) && quiz.length) {
        put(fieldKey(version, lang, "quiz"), { quiz, answers: quiz.map(() => null) });
      }
    }
    return fields;
  }

  function access(record, { field, update, beforeWrite, readNotes = notes } = {}) {
    if (!validHash(record.cacheScope) || materialLocked(record)) throw Error("DENIED");
    const file = fileOf(record);
    return serializeWrite(file, async () => {
      const saved = await json(file);
      let revision = 0, fields = {};
      if (saved !== undefined) {
        if (!Number.isSafeInteger(saved?.revision) || saved.revision < 1) throw Error("DENIED");
        revision = saved.revision;
        fields = cleanFields(saved.fields);
      } else if (!revisions.has(file)) {
        fields = await legacy(record, readNotes);
        if (Object.keys(fields).length) revision = 1;
      }
      if (update) {
        const value = update(fields[field], revision);
        if (!isDeepStrictEqual(fields[field], value)) {
          if (!Object.hasOwn(fields, field) && Object.keys(fields).length >= 25) throw Error("LIMIT");
          fields = cleanFields({ ...fields, [field]: value });
          revision++;
        }
      }
      if (revision !== (saved?.revision ?? 0)) {
        if (beforeWrite) await beforeWrite();
        await writePrivateJson(file, { revision, fields });
      }
      revisions.set(file, revision);
      return { revision, fields };
    });
  }

  async function sync(m, scope, active) {
    if (!validHash(scope)) throw Error("ACCOUNT");
    async function snapshot() {
      const owner = await json(resolve(dir, "browser-canvas.json"));
      if (owner?.sourceAccountKey !== scope || owner.hideCached) throw Error("ACCOUNT");
      if (!active()) throw Error("DENIED");
      return (owner.data?.materials || []).filter(studyEligible);
    }
    async function eligible(id) {
      const record = (await snapshot()).find(item => item.id === id);
      if (!record) throw Error("DENIED");
      return { ...record, cacheScope: scope };
    }
    if (m.op === "check") {
      if (m.id == null) await snapshot();
      else await eligible(m.id);
      return null;
    }
    if (m.op === "list") {
      const records = await snapshot();
      let oldNotes;
      for (const item of records) {
        const record = { ...item, cacheScope: scope };
        if (!revisions.has(fileOf(record))) {
          if (!active()) throw Error("DENIED");
          await access(record, { readNotes: () => oldNotes ??= notes(), beforeWrite: () => eligible(item.id) });
        }
      }
      const current = await snapshot();
      return { revisions: Object.fromEntries(current.map(item =>
        [item.id, revisions.get(fileOf({ ...item, cacheScope: scope })) ?? 0])) };
    }
    if (!validId(m.id) || !["get", "put"].includes(m.op)) throw Error("DENIED");
    const record = await eligible(m.id);
    const beforeWrite = () => eligible(m.id);
    if (m.op === "get") {
      const result = await access(record, { beforeWrite });
      await eligible(m.id);
      return result;
    }
    const { field, value } = m;
    if (typeof field !== "string" || !Number.isSafeInteger(m.revision) || m.revision < 0) throw Error("DENIED");
    try { cleanFields({ [field]: value }); } catch { throw Error("DENIED"); }
    const result = await access(record, { field, beforeWrite, update: (_previous, revision) => {
      if (revision !== m.revision) throw Error("CONFLICT");
      return value;
    } });
    return { revision: result.revision };
  }
  return { sync, versionOf, read: record => access(record),
    edit: (record, field, update) => access(record, { field, update }) };
}
