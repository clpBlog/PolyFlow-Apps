import assert from "node:assert/strict";
import test from "node:test";
import { vueFixture } from "./vue-fixture.mjs";

const settled = () => new Promise(resolve => setImmediate(resolve));
const endpoint = "./api/desktop/canvas/auto";

async function fixture(t, dataset = {}) {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement: { dataset: { deployment: "private", desktop: "true", inlineLogin: "true", ...dataset } },
    createElement: () => ({})
  });
  globalThis.location = { hash: "#home" };
  globalThis.localStorage = { getItem: key => key === "polyflow-desktop-ready" ? "true" : null, setItem() {} };
  const { load, vue } = await vueFixture(t);
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const store = await load("store.js");
  const { default: App } = await load("App.js");
  const { default: Connections } = await load("components/DesktopConnections.js");
  const server = {
    configured: true, source: "browser", credentialsSaved: true, browserNeedsLogin: true,
    autoLoginEnabled: true, autoLoginPaused: false
  };
  const requests = [], flags = {};
  const attempts = () => requests.filter(r => r.path === endpoint && r.method === "POST");
  t.mock.method(globalThis, "fetch", async (path, { method, body }) => {
    requests.push({ path, method, body });
    if (path === "./api/integrations/status") return Response.json({ canvas: server });
    if (path.startsWith("./api/materials/inspect")) {
      if (server.browserNeedsLogin || flags.blockedMaterial) {
        return Response.json({ code: "CANVAS_BROWSER_LOGIN_REQUIRED", message: "登录过期" }, { status: 401 });
      }
      return Response.json({ id: "file1", note: "Saved note", blocks: ["Readable"] });
    }
    if (path.startsWith("./api/canvas/sync")) {
      return Response.json({
        courses: [{ id: server.browserNeedsLogin ? "cached" : "refreshed" }],
        warningCode: server.browserNeedsLogin ? "CANVAS_BROWSER_LOGIN_REQUIRED" : null
      });
    }
    if (path === endpoint && method === "PUT") {
      if (flags.cancelConsent) return Response.json({ code: "CANCELLED", message: "已取消。" }, { status: 409 });
      server.autoLoginEnabled = JSON.parse(body).enabled;
      server.autoLoginPaused = false;
      return Response.json({});
    }
    if (path === endpoint && method === "POST") {
      if (flags.awaitApproval) await flags.awaitApproval;
      if (flags.failure) {
        server.autoLoginPaused = true;
        return Response.json({ code: "LOGIN_CANCELLED", message: "已取消学校登录。" }, { status: 409 });
      }
      if (!flags.stale) server.browserNeedsLogin = false;
      return Response.json({});
    }
    if (path === "./api/desktop/canvas" && method === "POST") {
      server.browserNeedsLogin = false;
      server.autoLoginPaused = false;
      return Response.json({});
    }
    throw Error(path);
  });
  const app = scope.run(() => App.setup());
  const settings = () => {
    const panel = scope.run(() => Connections.setup());
    panel.schoolForm.value = { scrollIntoView() {} };
    return panel;
  };
  const refresh = async () => { await store.loadStatus(); await settled(); };
  return { load, scope, store, app, settings, server, requests, flags, attempts, refresh };
}

test("opt-in works outside Settings and waits for connectivity and an idle workbench", async t => {
  const { store, app, server, flags, requests, attempts, refresh } = await fixture(t);
  let finish;
  flags.awaitApproval = new Promise(resolve => { finish = resolve; });
  window.dispatchEvent(new Event("offline"));
  await refresh();
  assert.equal(attempts().length, 0);
  assert.equal(store.state.courses[0].id, "cached");
  store.state.mailSync.connecting = "login";
  window.dispatchEvent(new Event("online"));
  await settled();
  assert.equal(attempts().length, 0);
  store.state.mailSync.connecting = null;
  await settled();
  assert.equal(app.syncLine.value.text, "正在自动登录");
  assert.equal(store.state.route, "home");
  assert.deepEqual(attempts(), [{ path: endpoint, method: "POST", body: undefined }]);
  const count = requests.length;
  await store.syncCanvas({ force: true });
  assert.equal(requests.length, count);
  finish();
  await settled();
  assert.equal(app.autoLoginPaused.value, false);
  assert.equal(store.state.courses[0].id, "refreshed");
  server.browserNeedsLogin = true;
  await store.syncCanvas({ force: true, silent: true });
  await settled();
  assert.equal(attempts().length, 2, "a later expiry can sign in again");
});

test("manual and automatic login never race, and failure stays paused until a successful manual login", async t => {
  const { store, settings, server, requests, flags, attempts, refresh } = await fixture(t);
  flags.failure = true;
  store.state.route = "settings";
  const panel = settings();
  await refresh();
  assert.equal(panel.autoLoginPaused.value, true);
  assert.match(panel.autoLoginNotice.value, /已取消学校登录/);
  assert.equal(attempts().length, 1);
  assert.ok(!requests.some(r => r.path === "./api/desktop/canvas"));
  server.autoLoginPaused = false; // The view keeps a failure latch even if native status is stale.
  await refresh();
  window.dispatchEvent(new Event("online"));
  await settled();
  assert.equal(attempts().length, 1);
  await panel.connect("canvas");
  await settled();
  assert.equal(panel.autoLoginPaused.value, false);
  flags.failure = false;
  server.browserNeedsLogin = true;
  await refresh();
  assert.equal(attempts().length, 2);
});

test("no implicit opt-in; cancelled consent does not check the box and stale success cannot loop", async t => {
  const { server, settings, flags, attempts, requests, refresh } = await fixture(t);
  delete server.autoLoginEnabled;
  await refresh();
  const panel = settings();
  assert.equal(attempts().length, 0);
  const toggle = async checked => {
    const event = { target: { checked } };
    await panel.changeAutoLogin(event);
    await settled();
    return event.target;
  };
  flags.cancelConsent = true;
  assert.equal((await toggle(true)).checked, false);
  assert.equal(panel.autoLoginOn.value, false);
  assert.equal(attempts().length, 0);
  flags.cancelConsent = false;
  flags.stale = true;
  await toggle(true);
  assert.equal(panel.autoLoginPaused.value, true);
  assert.equal(attempts().length, 1);
  await refresh();
  assert.equal(attempts().length, 1);
  flags.stale = false;
  await toggle(false);
  await toggle(true);
  assert.equal(attempts().length, 2);
  assert.equal(panel.autoLoginPaused.value, false);
  assert.deepEqual(requests.filter(r => r.method === "PUT").map(r => JSON.parse(r.body)), [
    { enabled: true }, { enabled: true }, { enabled: false }, { enabled: true }
  ]);
});

test("desktop never posts for unsaved credentials, a paused setting, or a different source", async t => {
  const { server, attempts, refresh } = await fixture(t);
  server.credentialsSaved = false;
  await refresh();
  server.credentialsSaved = true;
  server.autoLoginPaused = true;
  await refresh();
  server.autoLoginPaused = false;
  server.source = "calendar";
  await refresh();
  assert.equal(attempts().length, 0);
});

test("the phone never requests desktop automatic login", async t => {
  const { attempts, refresh } = await fixture(t, { phone: "true" });
  await refresh();
  assert.equal(attempts().length, 0);
});

test("upgraded users can change Settings without opening a login form, yet explicit sign-in still takes one click", async t => {
  const { server, settings, store, requests, refresh } = await fixture(t);
  server.autoLoginEnabled = false;
  store.state.route = "settings";
  const panel = settings();
  await refresh();
  assert.equal(panel.showingForm.value, false);
  assert.equal(panel.autoLoginDisabled.value, false);
  assert.equal(requests.filter(r => r.path === "./api/desktop/canvas").length, 0);
  store.open("canvas");
  await settled();
  assert.equal(requests.filter(r => r.path === "./api/desktop/canvas").length, 1);
  assert.equal(store.state.canvasSync.requestLogin, false);
});

test("an expired material is verified and reopened once without losing the current note", async t => {
  const { load, scope, server, requests, attempts, refresh } = await fixture(t);
  server.browserNeedsLogin = false;
  await refresh();
  const { default: Modal } = await load("components/MaterialReaderModal.js");
  const reader = scope.run(() => Modal.setup({ id: "file1" }));
  await reader.load();
  reader.noteText.value = "In progress";
  reader.tab.value = "notes";
  server.browserNeedsLogin = true;
  await reader.load(true);
  await settled();
  assert.equal(attempts().length, 1);
  assert.equal(requests.filter(r => r.path === "./api/canvas/sync?refresh=1").length, 1);
  assert.equal(requests.filter(r => r.path.startsWith("./api/materials/inspect")).length, 3);
  assert.equal(reader.errorCode.value, "");
  assert.equal(reader.noteText.value, "In progress");
  assert.equal(reader.tab.value, "notes");
});

test("a material that still rejects the renewed session never causes another automatic login", async t => {
  const { load, scope, server, requests, attempts, flags, refresh } = await fixture(t);
  server.browserNeedsLogin = false;
  await refresh();
  const { default: Modal } = await load("components/MaterialReaderModal.js");
  const reader = scope.run(() => Modal.setup({ id: "file1" }));
  server.browserNeedsLogin = flags.blockedMaterial = true;
  await reader.load();
  await settled();
  assert.equal(attempts().length, 1);
  assert.equal(reader.needsSchoolAuth.value, true);
  assert.equal(requests.filter(r => r.path === "./api/canvas/sync?refresh=1").length, 1);
  assert.equal(requests.filter(r => r.path.startsWith("./api/materials/inspect")).length, 2);
});
