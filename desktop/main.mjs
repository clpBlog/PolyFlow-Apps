import { ApiError } from "../server/http.mjs";
import { approvalDialog } from "./phone-approval.mjs";
import { app, BrowserWindow, dialog, protocol, safeStorage, session, shell } from "electron";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { canvasConnector } from "./canvas.mjs";
import { createLoginView, installLoginBar } from "./login-view.mjs";
import { createMaterialParser } from "./parser.mjs";
import { fetchGrades } from "./grades.mjs";
import { isWorkspace, site, workspaceProtocol } from "./protocol.mjs";
import { canvasMemory } from "./canvas-memory.mjs";
import { createOutlookWindow } from "./outlook-window.mjs";
import { createOutlookReader } from "./outlook-reader.mjs";
import { vault } from "./vault.mjs";

// Optional public Microsoft Entra desktop application ID. Never ship a secret.
const outlookClientId = "";
const icon = fileURLToPath(new URL("../web/assets/icon-512.png", import.meta.url));
const isolated = { nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false };
let main;
app.setName("PolyFlow");
app.enableSandbox();
protocol.registerSchemesAsPrivileged([{ scheme: "polyflow", privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true
} }]);

function restrict(ses) {
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
}
function openLink(url) {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" && !u.username && !u.password && !u.port) {
      shell.openExternal(u.href).catch(() => {});
    }
  } catch { /* Invalid link */ }
}
async function start() {
  const local = session.fromPartition("persist:workspace");
  const school = session.fromPartition("school"); // Memory-only, private to this run.
  const reader = session.fromPartition("reader");
  restrict(reader);
  restrict(local);
  restrict(school);
  school.on("will-download", event => event.preventDefault());
  const dataRoot = join(app.getPath("userData"), "workspace");
  const keys = vault(dataRoot, safeStorage);
  const toolbar = session.fromPartition("login-bar");
  const card = session.fromPartition("login-card");
  restrict(toolbar);
  restrict(card);
  installLoginBar(toolbar, card);
  const outlook = session.fromPartition("outlook");
  restrict(outlook);
  restrict(session.fromPartition("outlook-bar"));
  outlook.on("will-download", event => event.preventDefault());
  const mail = createOutlookWindow({ getMain: () => main, session: outlook, isolated });
  const memory = canvasMemory(app.getPath("userData"), safeStorage);
  const canvas = canvasConnector({
    school, createView: options => createLoginView(main, school, toolbar, card, isolated, memory, options)
  });
  // Only the workspace partition serves the workbench and its APIs.
  local.protocol.handle("polyflow", await workspaceProtocol({
    dataRoot, version: app.getVersion(), ...keys, ...canvas, fetchGrades,
    approvePhone: approvalDialog(dialog, () => main, memory, keys),
    onPhoneReady: stop => app.once("before-quit",stop),
    studyChanged: id => { if (main && !main.isDestroyed()) main.webContents.send("study-changed", id); },
    plannerChanged: () => { if (main && !main.isDestroyed()) main.webContents.send("planner-changed"); },
    credentialsStatus: memory.status, forgetCredentials: memory.forget,
    async setAutoLogin(enabled, scope) {
      if (enabled) {
        const result = await dialog.showMessageBox(main, {
          type: "question", title: "Canvas", message: "允许 PolyFlow 自动登录理大 Canvas？",
          detail: "重启或登录过期时，PolyFlow 会在 adfs.polyu.edu.hk 使用这台电脑已保存的账号密码。需要二次验证时会显示学校页面。请只在自己的电脑开启。\n\nAllow automatic Canvas sign-in on this computer?",
          buttons: ["取消 / Cancel", "开启 / Enable"], defaultId: 0, cancelId: 0, noLink: true
        });
        if (result.response !== 1) throw new ApiError(409, "LOGIN_CANCELLED", "已取消开启自动登录。");
      }
      await memory.setAutoLogin(enabled, scope);
    },
    armAutoAttempt: memory.armAutoAttempt, resumeAuto: memory.resumeAuto,
    endAutoAttempt: memory.endAutoAttempt,
    mail: { request: createOutlookReader(mail), connect: mail.connect, isSignedIn: mail.isSignedIn,
      show: mail.show, disconnect: mail.disconnect },
    parseMaterial: createMaterialParser(reader, isolated),
    graph: { clientId: outlookClientId, openExternal: url => shell.openExternal(url) }
  }));
  main = new BrowserWindow({
    title: "PolyFlow", icon, width: 1280, height: 850, minWidth: 650, minHeight: 510,
    autoHideMenuBar: true, webPreferences: { ...isolated, session: local, devTools: false, preload: fileURLToPath(new URL("./slot-layout.cjs", import.meta.url)) }
  });
  main.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: "deny" };
  });
  main.webContents.on("will-navigate", event => {
    if (!isWorkspace(event.url)) { event.preventDefault(); openLink(event.url); }
  });
  await main.loadURL(site + "/");
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (main && !main.isDestroyed()) {
      if (main.isMinimized()) main.restore();
      main.focus();
    }
  });
  app.on("window-all-closed", () => app.quit());
  app.whenReady().then(start).catch(() => {
    dialog.showErrorBox("PolyFlow", "无法打开本机工作台。请确认应用已完整解压，当前电脑账户有足够的磁盘空间和写入权限。");
    app.quit();
  });
}
