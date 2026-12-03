import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decryptCredential, encryptCredential } from "./credential-crypto.mjs";
import { syncCanvasCalendar } from "./cloud-canvas.mjs";
import { createCanvasOAuth } from "./canvas-oauth.mjs";
import { createGraphMail } from "./graph-mail.mjs";
import { ApiError } from "./http.mjs";
import { readBrowser } from "./browser-client.mjs";
import { snapshotPayload } from "./publish-snapshot.mjs";

const refreshInterval = 5 * 60_000;

function browserCourseSnapshot(result, previous, localDetails = false) {
  const data = snapshotPayload("canvas", result);
  // The desktop adapter has already normalized these to plain text. Keep
  // assignment instructions locally without changing remote snapshot fields.
  if (localDetails) {
    data.materials.forEach((item, index) => {
      item.moduleId = result.materials[index].moduleId;
      item.locked = Boolean(result.materials[index].locked);
    });
    data.assignments.forEach((assignment, index) => {
      const details = result.assignments[index];
      assignment.description = details.description.slice(0, 20000);
      assignment.requirements = details.requirements.slice(0, 12);
    });
  }
  const roster = new Set(data.courses.map(course => course.id));
  function unavailable(ids = []) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== "string" || !/^[1-9]\d{0,19}$/.test(id) || !roster.has(id))) {
      throw new TypeError("Invalid unavailable course IDs");
    }
    return new Set(ids);
  }
  const missing = unavailable(result.unavailableCourseIds);
  const missingMaterials = unavailable(result.unavailableMaterialCourseIds);
  if (missing.size && missing.size === roster.size && !data.assignments.length && !data.materials.length) {
    throw new ApiError(409, "BROWSER_CANVAS_INCOMPLETE", `本次未能读取这 ${missing.size} 门课程的作业列表。`);
  }
  const warnings = [];
  if (missing.size) {
    const observed = new Set(data.assignments.map(item => item.id));
    const retained = (previous?.assignments || []).filter(item => missing.has(item.courseId) && !observed.has(item.id));
    data.assignments = data.assignments.concat(retained);
    data.counts.assignments = data.assignments.length;
    warnings.push(`有 ${missing.size} 门课程的作业列表未能完整读取。` +
      (retained.length ? `其中 ${retained.length} 项作业沿用之前的同步记录。` : ""));
  }
  const affected = new Set([...missing, ...missingMaterials]);
  for (const item of data.materials) affected.delete(item.courseId);
  const retained = (previous?.materials || []).filter(item => affected.has(item.courseId));
  data.materials = data.materials.concat(retained);
  data.counts.materials = data.materials.length;
  if (missingMaterials.size) warnings.push(`有 ${missingMaterials.size} 门课程的资料未能完整读取。`);
  if (retained.length) warnings.push(`${retained.length} 份资料沿用之前的同步记录。`);
  if (warnings.length) data.warning = warnings.join("");
  return data;
}

export function createPrivateSources({ desktop, directory, origin, canvasBaseUrl, getKey, canvasToken, fetchCanvasToken, browserSocket, schoolLogin = null }) {
  const graph = createGraphMail({ directory, origin, getKey, desktop: desktop?.graph, env: desktop ? {} : process.env });
  const school = createCanvasOAuth({ directory, origin, canvasBaseUrl, getKey, env: desktop ? {} : process.env });
  const feedFile = join(directory, "canvas-calendar-connection.json");
  const browserCanvasFile = join(directory, "browser-canvas.json");
  const browserMailEnabled = Boolean(desktop?.mail || browserSocket);
  const browserMailFile = join(directory, "browser-outlook.json");
  const cacheFile = (source) => join(directory, "direct-" + source + ".json");
  const pending = new Map();
  const tokenId = canvasToken && createHash("sha256").update(canvasBaseUrl + "\n" + canvasToken).digest("hex");

  async function read(file) {
    try { return JSON.parse(await readFile(file, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }

  async function write(file, data) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = file + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, JSON.stringify(data), { mode: 0o600, flag: "wx" });
      await rename(temporary, file);
    } finally { await rm(temporary, { force: true }); }
  }

  // Serialize a refresh with account replacement/disconnect for that provider.
  function serial(source, action) {
    const before = pending.get(source) || Promise.resolve();
    const work = before.catch(() => {}).then(action);
    pending.set(source, work);
    return work.finally(() => { if (pending.get(source) === work) pending.delete(source); });
  }

  async function canvasConnections() {
    const hasPythonLogin = Boolean(schoolLogin && await schoolLogin.hasCredentials());
    const [grant, rawBrowser, feed] = await Promise.all([
      school.status(), (desktop || browserSocket || hasPythonLogin) ? read(browserCanvasFile) : null, read(feedFile)
    ]);
    const browser = rawBrowser || (hasPythonLogin ? { id: randomUUID(), checkedAt: "1970-01-01T00:00:00.000Z", data: null } : null);
    return { grant, browser, feed };
  }

  function canvasSource({ grant, browser, feed }) {
    if (grant.connectionId) return { kind: "oauth", id: grant.connectionId };
    if (browser?.data && !browser.hideCached) return { kind: "browser", id: browser.id };
    if (feed) return { kind: "calendar", id: feed.id };
    return tokenId ? { kind: "token", id: tokenId } : null;
  }

  async function readBrowserCanvas(record, force, autoScope) {
    if (!force && record.data && Date.now() - Date.parse(record.checkedAt) < refreshInterval) return record;
    let { data, id, sourceAccountKey, hideCached } = record;
    let error = null;
    try {
      const usePython = Boolean(schoolLogin && await schoolLogin.hasCredentials());
      const result = await serial("browser", () =>
        desktop ? desktop.syncCanvas() : usePython ? schoolLogin.syncCanvas() : readBrowser(browserSocket, "/canvas/courses")
      );
      const account = typeof result.sourceAccountKey === "string" && /^[a-f0-9]{64}$/.test(result.sourceAccountKey)
        ? result.sourceAccountKey : null;
      if (autoScope && account !== autoScope) {
        await desktop.disconnectCanvas();
        throw new ApiError(409, "CANVAS_ACCOUNT_CHANGED", "同步时学校账号发生变化，已停止自动登录。请手动登录。");
      }
      const changedAccount = Boolean(account && sourceAccountKey && account !== sourceAccountKey);
      if (changedAccount) hideCached = true;
      data = browserCourseSnapshot(result, account && account === sourceAccountKey ? record.data : null, Boolean(desktop));
      if (changedAccount) id = randomUUID();
      sourceAccountKey = account;
      hideCached = false;
    } catch (cause) {
      error = cause instanceof ApiError ? { status: cause.status, code: cause.code, message: cause.message }
        : { status: 502, code: "CANVAS_BROWSER_READ_FAILED", message: "服务器暂时无法读取完整的 Canvas 课程和作业。" };
    }
    const updated = { id, checkedAt: new Date().toISOString(), data, error, sourceAccountKey, hideCached };
    await write(browserCanvasFile, updated);
    return updated;
  }

  async function readCalendar(feed, force) {
    let cached = feed.data;
    if (!cached) {
      // Older deployments kept calendar data in the cache shared with Canvas OAuth.
      const legacy = await read(cacheFile("canvas"));
      if (legacy?.id === feed.id) {
        cached = legacy.data;
        await write(feedFile, { ...feed, data: cached });
        await rm(cacheFile("canvas"), { force: true });
      }
    }
    if (!force && cached && Date.now() - Date.parse(cached.fetchedAt) < refreshInterval) return cached;
    let data;
    try {
      const credential = decryptCredential(feed.encrypted, await getKey());
      data = await syncCanvasCalendar(credential.url, canvasBaseUrl);
    } catch (error) {
      if (!cached) throw error;
      const reason = error instanceof ApiError ? error.message : "学校日历暂时无法读取。";
      return { ...cached, warning: ["日历显示上次成功订阅的内容。" + reason, cached.warning].filter(Boolean).join(" ") };
    }
    await write(feedFile, { ...feed, data });
    return data;
  }

  async function refresh(source, force = false, scheduled = false) {
    return serial(source, async () => {
      const links = source === "canvas" ? await canvasConnections() : null;
      if (links && !links.grant.connectionId) {
        const [browser, calendar] = await Promise.all([
          links.browser && readBrowserCanvas(links.browser, force || scheduled),
          links.feed && readCalendar(links.feed, force).then(data => ({ data }), error => ({ error }))
        ]);
        links.browser = browser;
        if (browser?.data && !browser.hideCached) {
          const events = calendar?.data?.events || [];
          const warning = [
            browser.error && "课程和作业显示上次成功同步的内容。" + browser.error.message,
            browser.data.warning,
            calendar?.error ? "日历活动暂时无法读取。" : calendar?.data?.warning
          ].filter(Boolean).join(" ");
          return { ...browser.data, events, counts: { ...browser.data.counts, events: events.length },
            ...(warning && { warning }), ...(browser.error && { warningCode: browser.error.code }) };
        }
        if (calendar?.error) throw calendar.error;
        if (calendar?.data) return calendar.data;
      }
      const connection = links ? canvasSource(links) : await graph.status();
      const id = source === "canvas" ? connection?.id : connection.connectionId;
      if (!id) {
        if (source !== "outlook" || !browserMailEnabled) return null;
        const saved = await read(browserMailFile);
        if (!saved) return null;
        // Web mail on desktop is read only on demand, never by the timer.
        if (desktop?.mail) return force ? readBrowserMail(saved.id) : saved.data;
        if (!force && Date.now() - Date.parse(saved.data.fetchedAt) < refreshInterval) return saved.data;
        try { return await readBrowserMail(saved.id); }
        catch (error) {
          return { ...saved.data, warnings: [error instanceof ApiError ? error.message : "暂时无法更新，正在显示上次读取的重点邮件。"] };
        }
      }
      const record = await read(cacheFile(source));
      const cached = record?.id === id ? record.data : null;
      if (!force && cached && Date.now() - Date.parse(cached.fetchedAt) < refreshInterval) return cached;
      let data;
      try {
        if (source === "outlook") data = await graph.sync();
        else if (connection.kind === "oauth") data = await school.sync((token) => fetchCanvasToken(cached, token));
        else data = await fetchCanvasToken(cached, canvasToken);
      } catch (error) {
        if (!cached) throw error;
        const reason = error instanceof ApiError ? error.message : "服务器暂时无法更新，请稍后重试。";
        const notice = "当前显示上次成功同步的内容。" + reason;
        return source === "canvas" ? { ...cached, warning: notice } : { ...cached, warnings: [notice] };
      }
      await write(cacheFile(source), { id, data });
      return data;
    });
  }

  const timer = setInterval(() => Promise.allSettled(
    ["canvas", "outlook"].filter((source) => !pending.has(source)).map((source) => refresh(source, false, true))
  ), refreshInterval);
  timer.unref();

  async function readBrowserMail(id) {
    const result = desktop?.mail ? await desktop.mail.request("/outlook/flagged")
      : await serial("browser", () => readBrowser(browserSocket, "/outlook/flagged"));
    const data = snapshotPayload("outlook", result);
    if (desktop?.mail) {
      const byId = new Map(result.mails.map(mail => [mail.id, mail]));
      for (const mail of data.mails) {
        const row = byId.get(mail.id);
        mail.sourceKey = row.sourceKey;
        mail.sourceOrigin = row.sourceOrigin;
      }
      data.warnings = result.warnings;
    }
    await write(browserMailFile, { id, data });
    return data;
  }

  // Ask PolyFlow reads only the snapshot belonging to the selected connection.
  // Use the same serialization as disconnect/account replacement without triggering sync.
  async function cached(source, loadDevice) {
    if (!["canvas", "outlook"].includes(source)) throw new TypeError("Invalid snapshot source");
    return serial(source, async () => {
      async function matching(id) {
        if (!id) return null;
        const record = await read(cacheFile(source));
        return record?.id === id ? record.data : null;
      }
      if (source === "outlook") {
        const grant = await graph.status();
        if (grant.connectionId) return matching(grant.connectionId);
        if (grant.needsLogin) return null;
        const browser = browserMailEnabled && await read(browserMailFile);
        return browser ? (browser.hideCached ? null : browser.data) : loadDevice();
      }
      const links = await canvasConnections();
      const active = canvasSource(links);
      if (links.grant.needsLogin && !links.grant.connectionId) return null;
      if (!active) return links.browser?.hideCached ? null : loadDevice();
      if (active.kind === "oauth" || active.kind === "token") return matching(active.id);
      const calendar = links.feed && (links.feed.data || await matching(links.feed.id));
      if (active.kind === "calendar") return calendar;
      return { ...links.browser.data, events: calendar?.events || [],
        ...(desktop && { materialScope: links.browser.sourceAccountKey }) };
    });
  }

  return {
    cached,
    async status() {
      const [links, outlook] = await Promise.all([canvasConnections(), graph.status()]);
      const canvas = canvasSource(links);
      const browserMailId = browserMailEnabled && !outlook.connected ? (await read(browserMailFile))?.id : null;
      return { canvas: canvas?.kind, canvasConnectionId: ["oauth", "calendar", "browser"].includes(canvas?.kind) ? canvas.id : null,
        canvasAuth: links.grant, calendarConnected: Boolean(links.feed), browserCanvasConnected: Boolean(links.browser),
        browserCanvasError: links.browser?.error, outlook, browserMailId };
    },
    refresh,
    setAutoLogin: enabled => serial("canvas", async () => {
      const previous = await read(browserCanvasFile);
      await desktop.setAutoLogin(enabled, previous?.hideCached ? null : previous?.sourceAccountKey);
    }),
    importBrowserCanvas: (automatic = false) => serial("canvas", async () => {
      if ((await school.status()).connectionId) throw new ApiError(409, "CANVAS_SOURCE_ACTIVE", "请先在设置中断开 Canvas 学校授权，再切换课程来源。");
      const previous = await read(browserCanvasFile);
      const expected = previous?.sourceAccountKey;
      if (automatic) {
        if (!previous?.data || previous.hideCached || !expected || !desktop?.armAutoAttempt) {
          throw new ApiError(409, "CANVAS_AUTO_LOGIN_UNAVAILABLE", "请先手动登录理大 Canvas 并保存账号密码。");
        }
        if (desktop.isSignedIn() && previous.error?.code !== "CANVAS_BROWSER_LOGIN_REQUIRED") return;
        await desktop.armAutoAttempt(expected);
      }
      let account, corrected = false;
      try {
        account = desktop && await desktop.loginCanvas({
          autoScope: automatic ? expected : null, onCorrection: () => { corrected = true; }
        });
        if (automatic && account !== expected) throw new ApiError(409, "CANVAS_ACCOUNT_CHANGED", "学校账号已更改，请手动登录。");
      } finally {
        if (automatic) desktop.endAutoAttempt();
      }
      // A failed sync after account replacement must not expose the former snapshot.
      if (previous && account && account !== previous.sourceAccountKey) previous.hideCached = true;
      const updated = await readBrowserCanvas(previous || { id: randomUUID(), data: null }, true, automatic ? expected : null);
      if (updated.error) throw new ApiError(updated.error.status, updated.error.code, updated.error.message);
      if (!corrected) await desktop?.resumeAuto?.(account);
    }),
    disconnectBrowserCanvas: () => serial("canvas", async () => {
      if (desktop) {
        await desktop.forgetCredentials?.();
        await desktop.disconnectCanvas();
      }
      await rm(browserCanvasFile, { force: true });
    }),
    connectDesktopMail: () => serial("outlook", async () => {
      if ((await graph.status()).connected) throw new ApiError(409, "GRAPH_SOURCE_ACTIVE", "请先断开 Microsoft 授权，再切换邮件来源。");
      if (desktop.mail.isSignedIn() && await read(browserMailFile)) return;
      await desktop.mail.connect();
      // No mailbox inspection here. Start with an empty priority view so
      // switching accounts never resurrects another user's priority cache.
      const data = { mails: [], events: [], counts: { mails: 0, unread: 0, events: 0 } };
      await write(browserMailFile, { id: randomUUID(), data });
    }),
    locateDesktopMail: id => serial("outlook", async () => {
      const row = (await read(browserMailFile))?.data.mails.find(mail => mail.id === id);
      if (!row) throw new ApiError(404, "MAIL_NOT_FOUND", "没有找到这封邮件，请重新读取重点邮件。");
      return desktop.mail.request("/outlook/locate", { mail: { sourceKey: row.sourceKey,
        sourceOrigin: row.sourceOrigin, sourceURL: row.link, title: row.subject, preview: row.preview } });
    }),
    connectDesktopGraph: () => serial("outlook", async () => {
      if (desktop?.mail && await read(browserMailFile)) throw new ApiError(409, "WEB_SOURCE_ACTIVE", "请先断开 Outlook 网页版，再切换邮件来源。");
      await graph.connectDesktop();
      await rm(cacheFile("outlook"), { force: true });
    }),
    connectCalendar(url) {
      return serial("canvas", async () => {
        if ((await school.status()).connectionId) throw new ApiError(409, "CANVAS_SOURCE_ACTIVE", "请先在设置中断开 Canvas 学校登录，再更换日历订阅。");
        if (typeof url !== "string" || url.length > 4000) throw new ApiError(400, "INVALID_FEED", "请填写学校 Canvas 的个人日历订阅地址。");
        const data = await syncCanvasCalendar(url, canvasBaseUrl);
        const id = randomUUID();
        const previous = await read(feedFile);
        await write(feedFile, { id, encrypted: encryptCredential({ url }, await getKey()), data });
        if (previous && (await read(cacheFile("canvas")))?.id === previous.id) await rm(cacheFile("canvas"), { force: true });
      });
    },
    disconnectCalendar() {
      return serial("canvas", async () => {
        const feed = await read(feedFile);
        if (feed) {
          await rm(feedFile, { force: true });
          if ((await read(cacheFile("canvas")))?.id === feed.id) await rm(cacheFile("canvas"), { force: true });
        }
      });
    },
    beginCanvas: (res) => school.begin(res),
    completeCanvas: (req, res, url) => serial("canvas", () => school.complete(req, res, url)),
    disconnectCanvas() {
      return serial("canvas", async () => {
        const grant = await school.status();
        await school.disconnect();
        if (grant.connectionId) await rm(cacheFile("canvas"), { force: true });
      });
    },
    beginGraph: (res) => graph.begin(res),
    completeGraph: (req, res, url) => serial("outlook", async () => {
      await graph.complete(req, res, url);
      await rm(browserMailFile, { force: true });
    }),
    importBrowserMail: () => serial("outlook", async () => {
      if ((await graph.status()).connected) throw new ApiError(409, "GRAPH_SOURCE_ACTIVE", "请先断开 Microsoft 授权，再切换邮件来源。");
      return readBrowserMail(randomUUID());
    }),
    disconnectBrowserMail: () => serial("outlook", async () => {
      if (desktop?.mail) await desktop.mail.disconnect();
      await rm(browserMailFile, { force: true });
    }),
    disconnectGraph() {
      return serial("outlook", async () => {
        await graph.disconnect();
        await rm(cacheFile("outlook"), { force: true });
      });
    }
  };
}
