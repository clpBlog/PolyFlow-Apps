import { randomBytes } from "node:crypto";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { ApiError } from "../server/http.mjs";
import { serializeWrite, writePrivateJson } from "../server/private-json.mjs";

// Never fall back to a plaintext file if the OS credential store is unavailable.
export function vault(directory, storage) {
  function requireStorage() {
    if (!storage.isEncryptionAvailable()) throw new ApiError(503, "KEYSTORE", "无法使用系统加密存储，请解锁当前电脑账户的钥匙串后重试。");
  }
  async function read(path) {
    let record;
    try { record = JSON.parse(await readFile(path, "utf8")); }
    catch (err) { if (err.code === "ENOENT") return ""; throw err; }
    requireStorage();
    return storage.decryptString(Buffer.from(record.encrypted, "base64"));
  }
  async function save(path, value) {
    requireStorage();
    await writePrivateJson(path, { encrypted: storage.encryptString(value).toString("base64") });
  }
  const keyPath = join(directory, "workspace-key.json");
  const aiPath = join(directory, "ai-key.json");
  return {
    getKey: () => serializeWrite(keyPath, async () => {
      let value = await read(keyPath);
      if (!value) {
        value = randomBytes(32).toString("base64");
        await save(keyPath, value);
      }
      return Buffer.from(value, "base64");
    }),
    hasAiKey: () => stat(aiPath).then(file => file.isFile(), () => false),
    readAiKey: () => read(aiPath),
    saveAiKey: value => serializeWrite(aiPath, () => value ? save(aiPath, value) : rm(aiPath, { force: true }))
  };
}

// Status reads never invoke system encryption. Only foreground requests may
// unlock the saved key, once per process, and a failed unlock is retryable.
export async function aiSession(keys) {
  let key = keys.aiKey || "";
  let locked = !key && Boolean(await keys.hasAiKey?.());
  let unlocking, edits = 0, generation = 0;
  const changed = () => new ApiError(409, "AI_KEY_CHANGED", "DeepSeek 密钥正在更改，请稍后重试。");
  return {
    get configured() { return Boolean(key) || locked; },
    get locked() { return locked; },
    async forRequest(task) {
      if (edits) throw changed();
      if (!locked) return key;
      if (task === "workspace-translations") {
        throw new ApiError(423, "AI_LOCKED", "请先使用 AI 或测试 DeepSeek 连接，再更新译文。");
      }
      if (!unlocking) {
        const before = generation;
        unlocking = (async () => {
          let saved;
          try { saved = await keys.readAiKey(); }
          catch { /* Do not expose file paths or system diagnostics. */ }
          if (before !== generation) throw changed();
          if (typeof saved !== "string" || !/^[A-Za-z0-9._-]{12,512}$/.test(saved)) {
            throw new ApiError(503, "KEYSTORE", "无法解锁 DeepSeek 密钥。请解锁系统钥匙串后重试，或在连接与设置中重新填写密钥。");
          }
          key = saved;
          locked = false;
          return key;
        })().finally(() => { unlocking = null; });
      }
      return unlocking;
    },
    async set(value) {
      generation++;
      edits++;
      try {
        await keys.saveAiKey(value);
        key = value;
        locked = false;
      } finally { edits--; }
    }
  };
}
