import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { serializeWrite, writePrivateJson } from "../server/private-json.mjs";
import { ApiError } from "../server/http.mjs";

const unavailable = "无法读取保存的账号密码。可手动输入并登录，或点「忘记账号密码」。";
const invalid = "登录时修改了学校账号或密码，本次没有保存。";
const validScope = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const autoOff = () => new ApiError(409, "CANVAS_AUTO_LOGIN_OFF", "未开启此账号的自动登录。");
const paused = () => new ApiError(409, "CANVAS_AUTO_LOGIN_PAUSED", "自动登录已暂停，请先手动登录并同步。");
const notReady = () => new ApiError(409, "CANVAS_AUTO_LOGIN_UNAVAILABLE", "请先登录理大 Canvas，同步课程并保存账号密码。");
function pair(value) {
  const { netid, password } = value || {};
  if (typeof netid !== "string" || !netid.trim() || netid.length > 160 ||
      typeof password !== "string" || !password || password.length > 1024) throw new Error("Invalid sign-in");
  return { netid: netid.trim(), password };
}

// Main process only. Preferences and status never expose credentials.
export function canvasMemory(directory, storage) {
  const path = join(directory, "polyu-signin.json");
  let error = "", generation = 0;
  let attempt = null, epoch = 0;
  function endAutoAttempt() {
    epoch++;
    attempt = null;
  }
  async function withStorage(action) {
    // A locked credential store can leave an OS prompt pending. Don't
    // hold the sign-in card or the course sync indefinitely.
    let timer;
    try {
      return await Promise.race([
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Storage timeout")), 15_000); }),
        (async () => {
          if (!await storage.isAsyncEncryptionAvailable() ||
              (process.platform === "linux" && storage.getSelectedStorageBackend?.() === "basic_text")) {
            throw new Error("Encryption unavailable");
          }
          return action();
        })()
      ]);
    } finally { clearTimeout(timer); }
  }
  async function read() {
    let raw;
    try { raw = await readFile(path, "utf8"); }
    catch (e) { if (e.code === "ENOENT") return null; throw e; }
    const record = JSON.parse(raw);
    const auto = record?.autoLogin;
    // Older files and malformed preferences never opt the user in.
    const pref = validScope(record?.account) ? { account: record.account } : {};
    if (pref.account && typeof auto?.paused === "boolean") pref.autoLogin = auto;
    if (record?.mode === "plaintext") return { mode: "plaintext", ...pair(record), ...pref };
    // Releases through 1.0.7 stored only the encrypted field.
    if (typeof record?.encrypted === "string" && record.encrypted) {
      return { mode: "encrypted", encrypted: record.encrypted, ...pref };
    }
    throw new Error("Invalid sign-in record");
  }
  async function decode(record) {
    if (record.mode === "plaintext") return { ...pair(record), mode: "plaintext" };
    const { result } = await withStorage(() => storage.decryptStringAsync(Buffer.from(record.encrypted, "base64")));
    return { ...pair(JSON.parse(result)), mode: "encrypted" };
  }

  // Serialize preference changes with credential saves and deletion. Invalidate
  // pending reads immediately so revocation also wins during an OS prompt.
  async function changePreference(action) {
    try {
      return await serializeWrite(path, async () => action(await read()));
    } catch (reason) {
      if (reason instanceof ApiError) throw reason;
      throw new ApiError(503, "KEYSTORE", "无法更新自动登录设置，请检查本机凭据和文件权限。");
    }
  }
  async function disable(record) {
    if (!record?.autoLogin) return;
    // Keep the approved account binding until the credentials are replaced.
    delete record.autoLogin;
    await writePrivateJson(path, record);
  }
  async function forget() {
    generation++;
    endAutoAttempt();
    try {
      await serializeWrite(path, () => rm(path, { force: true }));
      error = "";
    } catch {
      error = "未能删除已保存的账号密码，请检查本机文件权限后重试。";
      throw new ApiError(503, "KEYSTORE", error);
    }
  }
  return {
    forget,
    endAutoAttempt,
    async status() {
      try {
        const record = await read();
        return { credentialsSaved: !!record, credentialsMode: record?.mode || "", credentialsError: error,
          autoLoginEnabled: !!record?.autoLogin, autoLoginPaused: !!record?.autoLogin?.paused };
      } catch {
        return { credentialsSaved: true, credentialsMode: "", credentialsError: error || unavailable,
          autoLoginEnabled: false, autoLoginPaused: false };
      }
    },
    async setAutoLogin(enabled, scope) {
      if (enabled === false) {
        endAutoAttempt();
        return changePreference(disable);
      }
      if (enabled !== true || !validScope(scope)) throw notReady();
      const id = epoch;
      return changePreference(async record => {
        if (!record || (record.account && record.account !== scope)) throw notReady();
        if (record.autoLogin?.paused) throw paused();
        await decode(record);
        if (id !== epoch) throw autoOff();
        if (!record.autoLogin) await writePrivateJson(path, { ...record, account: scope, autoLogin: { paused: false } });
        error = "";
      });
    },
    async armAutoAttempt(scope) {
      const id = epoch;
      return changePreference(async record => {
        if (id !== epoch || !record?.autoLogin || record.account !== scope) throw autoOff();
        if (record.autoLogin.paused) throw paused();
        const token = randomUUID();
        // A crash or cancelled attempt stays paused, even on next launch.
        await writePrivateJson(path, { ...record, autoLogin: { paused: true, token } });
        if (id !== epoch) throw autoOff();
        attempt = token;
      });
    },
    async recallAuto(scope) {
      const token = attempt, id = epoch;
      if (!token) throw autoOff();
      attempt = null;
      try {
        const record = await read();
        const matches = saved => saved?.autoLogin?.paused && saved.account === scope && saved.autoLogin.token === token;
        if (!matches(record)) throw autoOff();
        const value = await decode(record);
        if (!matches(await read()) || id !== epoch) throw autoOff();
        error = "";
        return value;
      } catch (reason) {
        if (reason instanceof ApiError) throw reason;
        throw new ApiError(503, "KEYSTORE", unavailable);
      }
    },
    async resumeAuto(scope) {
      endAutoAttempt();
      await changePreference(async record => {
        if (!record?.autoLogin) return;
        if (record.account !== scope) return disable(record);
        if (record.autoLogin.paused) await writePrivateJson(path, { ...record, autoLogin: { paused: false } });
      }).catch(reason => { error = reason.message; });
    },
    async recall() {
      const id = generation;
      try {
        const record = await read();
        if (!record) return null;
        const value = await decode(record);
        if (id !== generation) return null;
        error = "";
        return value;
      } catch {
        error = unavailable;
        throw new ApiError(503, "KEYSTORE", error);
      }
    },
    async prepare(value, mode = "encrypted") {
      const id = generation;
      const fields = pair(value);
      if (mode === "plaintext") return { id, record: { mode, ...fields } };
      if (mode !== "encrypted") throw new Error("Invalid storage mode");
      try {
        const encrypted = await withStorage(() => storage.encryptStringAsync(JSON.stringify(fields)));
        return { id, record: { encrypted: encrypted.toString("base64") } };
      } catch {
        // Never downgrade to plaintext or abort sign-in when encryption fails.
        return { id, unavailable: true };
      }
    },
    async commit(pending) {
      if (pending === "discard") {
        endAutoAttempt();
        error = invalid;
        await changePreference(disable).catch(reason => { error = reason.message; });
        return;
      }
      if (pending === "forget") { await forget().catch(() => {}); return; }
      if (!pending) { error = ""; return; }
      if (pending.id !== generation) return;
      endAutoAttempt();
      try {
        await serializeWrite(path, async () => {
          if (pending.id !== generation) return;
          if (pending.unavailable) {
            // If the user turned off plaintext storage, do not leave the
            // plaintext copy behind after a successful sign-in.
            const old = await read();
            if (old?.mode === "plaintext") await rm(path, { force: true });
            else await disable(old);
            error = "已登录，课程可正常同步。这台电脑暂时不能加密，本次账号密码未保存。";
          } else {
            await writePrivateJson(path, pending.record);
            error = "";
          }
        });
      } catch { error = "已登录，但未能更新本机保存的账号密码。请检查文件权限。"; }
    }
  };
}
