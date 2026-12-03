import assert from "node:assert/strict";
import test from "node:test";
import { vueFixture } from "./vue-fixture.mjs";

const debounce = () => new Promise(resolve => setTimeout(resolve, 250));
const status = "./api/integrations/status";
const batch = "./api/ai/translate-batch";
const cached = "./api/translations";

async function fixture(t) {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement: { dataset: { deployment: "private", desktop: "true" } }, createElement: () => ({})
  });
  const { load, vue } = await vueFixture(t);
  const { initializeLanguage } = await load("i18n.js");
  const store = await load("store.js");
  const { state } = store;
  const flags = { locked: true };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    calls.push(path);
    if (path === cached) return Response.json({ items: { Calculus: { zh: "微积分" } } });
    if (path === status) {
      return Response.json({ deepseek: { locked: flags.locked, configured: true },
        canvas: { configured: true, browserNeedsLogin: true } });
    }
    if (path === batch) {
      if (flags.locked) return Response.json({ code: "AI_LOCKED" }, { status: 423 });
      const { texts } = JSON.parse(options.body);
      if (flags.relock) state.integration.deepseek.locked = flags.locked = true;
      return Response.json({ items: Object.fromEntries(texts.map(title => [title, { zh: "译文" }])) });
    }
    if (path.startsWith("./api/ai/")) {
      if (flags.cancelled) return Response.json({ code: "KEYSTORE" }, { status: 503 });
      flags.locked = false;
      return Response.json({ message: "OK", model: "Model", summary: ["Summary"] });
    }
    throw Error(path);
  });
  Object.assign(state.integration, { reachable: true, loading: false, deepseek: { configured: true, locked: true } });
  state.courses = [{ name: "Calculus" }];
  const tasks = vue.ref([{ title: "Revise" }]);
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  scope.run(() => initializeLanguage({ config: { globalProperties: {} } }, state, tasks));
  return { state, store, flags, calls, tasks };
}

test("startup reads cached translations only until an explicit test unlocks the saved key", async t => {
  const { state, store, flags, calls } = await fixture(t);
  await debounce();
  assert.deepEqual(calls, [cached]);
  assert.equal(state.translations.Calculus.zh, "微积分");
  flags.cancelled = true;
  await store.testDeepSeek();
  await debounce();
  assert.equal(state.integration.deepseek.locked, true);
  assert.deepEqual(calls, [cached, "./api/ai/test", status]);
  flags.cancelled = false;
  await store.testDeepSeek();
  assert.equal(state.integration.deepseek.locked, false);
  assert.equal(state.integration.canvas.configured, false, "unlock check cannot change Canvas status");
  await debounce();
  assert.deepEqual(calls, [cached, "./api/ai/test", status, "./api/ai/test", status, batch]);
  assert.equal(state.translations.Revise.zh, "译文");
  assert.equal(state.translations.Calculus.zh, "微积分");
});

test("explicit AI actions can unlock the key; a new lock stops the next translation batch", async t => {
  const { state, store, flags, calls, tasks } = await fixture(t);
  tasks.value = Array.from({ length: 60 }, (_, i) => ({ title: "Task " + i }));
  await debounce();
  const mail = { id: "m", subject: "Test", original: ["Test"], live: true };
  state.preferences.autoAi = true;
  store.autoAi(mail);
  assert.deepEqual(calls, [cached]);
  flags.relock = true;
  await store.rewriteMail("summarize", mail);
  assert.equal(state.integration.deepseek.locked, false);
  assert.deepEqual(mail.summary, ["Summary"]);
  await debounce();
  await debounce();
  assert.equal(state.integration.deepseek.locked, true);
  assert.deepEqual(calls, [cached, "./api/ai/summarize", status, batch]);
  assert.equal(Object.keys(state.translations).length, 51);
});

test("native AI_LOCKED stops translation retries even if the cache started from stale status", async t => {
  const { state, calls, tasks } = await fixture(t);
  state.integration.deepseek.locked = false;
  await debounce();
  assert.equal(state.integration.deepseek.locked, true);
  tasks.value.push({ title: "New task" });
  await debounce();
  assert.deepEqual(calls, [cached, batch]);
});
