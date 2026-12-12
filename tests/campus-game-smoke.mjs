// Run with a matching Electron runtime: electron tests/campus-game-smoke.mjs
// Exercise the production protocol without a saved student profile or any network access.
import { app, BrowserWindow, protocol, session } from "electron";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { site, workspaceProtocol } from "../desktop/protocol.mjs";
import { vault } from "../desktop/vault.mjs";

const root = mkdtempSync(join(tmpdir(), "polyflow-campus-"));
app.setPath("userData", root);
app.enableSandbox();
app.dock?.hide();
protocol.registerSchemesAsPrivileged([{ scheme: "polyflow", privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true
} }]);
const timeout = setTimeout(() => app.exit(2), 70_000);

async function run() {
  await app.whenReady();
  const local = session.fromPartition("campus-smoke");
  const dataRoot = join(root, "test");
  const requests = [], errors = [];
  local.webRequest.onBeforeRequest((details, done) => {
    const allowed = details.url.startsWith(site + "/") || /^(blob|data):/.test(details.url);
    if (!allowed) errors.push("Unexpected external request");
    done({ cancel: !allowed });
  });
  const handle = await workspaceProtocol({
    dataRoot, ...vault(dataRoot, { isEncryptionAvailable: () => false }),
    version: "1.0.0", canvasOrigin: "https://canvas.polyu.edu.hk", graph: {},
    isSignedIn: () => false, credentialsStatus: () => ({}), mail: { isSignedIn: () => false }
  });
  local.protocol.handle("polyflow", async req => {
    const response = await handle(req);
    const path = new URL(req.url).pathname;
    if (path.startsWith("/campus-game/")) {
      requests.push(path);
      if (!response.ok) errors.push(path + " returned " + response.status);
    }
    return response;
  });
  const window = new BrowserWindow({ width: 1100, height: 790, show: false, webPreferences: {
    session: local, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false
  } });
  const wc = window.webContents;
  wc.on("console-message", details => {
    if (details.level === "error") console.error(details.message);
  });
  const evaluate = code => wc.executeJavaScript(code, true);
  const until = async expression => {
    for (let attempt = 0; attempt < 160; attempt++) {
      if (await evaluate(expression)) return;
      await wait(120);
    }
    throw Error("Timeout: " + expression + " " + errors.join(", "));
  };
  await window.loadURL(site + "/");
  await until("document.querySelector('.desktop-options .link:not(:disabled)') !== null");
  await evaluate("document.querySelector('.desktop-options .link').click()");
  await until("!!document.querySelector('.campus-launch')");
  assert.equal(requests.length, 0);
  await evaluate("window.beforeGame = location.href; document.querySelector('.campus-launch').click()");
  console.log("Opened local campus");
  const frame = "document.querySelector('dialog.campus-game iframe')?.contentDocument";
  await until(frame + "?.querySelector('#welcome')?.dataset.state === 'ready'");
  console.log("Campus ready");
  await evaluate(frame + ".getElementById('enter').click()");
  await until(frame + ".getElementById('welcome').hidden");
  await evaluate(frame + ".getElementById('lawn').click()");
  await until(frame + ".getElementById('game').dataset.section === 'lawn'");
  await until(frame + ".getElementById('game').querySelector('canvas')?.width > 0");
  await until(frame + ".querySelector('.campus-walk-start')?.textContent.trim() === '点击开始'");
  await evaluate(frame + ".querySelector('.campus-walk-start').click()");
  await until("!!" + frame + ".querySelector('.campus-drone-ui.is-walking')");
  for (let i = 0; i < 100 && !requests.includes("/campus-game/assets/pets/campus-pets.json"); i++) await wait(100);
  assert.ok(requests.includes("/campus-game/assets/pets/campus-pets.json"), requests.join(" "));
  await evaluate("document.querySelector('dialog.campus-game header button').click()");
  await until("!document.querySelector('dialog.campus-game iframe')");
  assert.equal(await evaluate("window.beforeGame === location.href && !!document.querySelector('.campus-launch')"), true);
  assert.deepEqual(errors, []);
  console.log("PASS offline desktop campus, lawn, return and unchanged workspace", new Set(requests).size, "game files");
  window.destroy();
}

run().then(() => { clearTimeout(timeout); app.exit(0); }, error => { console.error(error); app.exit(1); });
