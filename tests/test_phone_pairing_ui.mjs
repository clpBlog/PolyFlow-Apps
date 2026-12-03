import assert from "node:assert/strict";
import test from "node:test";
import { vueFixture } from "./vue-fixture.mjs";

test("calendar opens pairing without starting it and ignores late status after disconnect", async t => {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement: { dataset: { desktop: "true" } }, createElement: () => ({})
  });
  const { load } = await vueFixture(t);
  const view = (await load("components/PhonePairing.js")).default.setup();
  const addresses = ["192.168.0.2", "192.168.0.3"];
  const off = { state: "off", addresses };
  const requests = [];
  let reply = off;
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(path, "./api/desktop/phone");
    requests.push(options.method === "POST" ? JSON.parse(options.body) : "GET");
    return { ok: true, json: () => reply };
  });
  t.after(async () => { reply = off; await view.update(); });
  view.toggle();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, ["GET"]);
  assert.equal(view.address.value, addresses[0]);
  view.address.value = addresses[1];
  reply = { state: "waiting", addresses, qr: "data:image/svg+xml;base64,AA==" };
  await view.update({ action: "start", address: view.address.value });
  assert.equal(view.phase.value, "waiting");
  assert.equal(view.address.value, addresses[1]);
  view.toggle();
  assert.equal(view.expanded.value, false);
  reply = { state: "pending", code: "000678" };
  await view.update();
  assert.equal(view.expanded.value, true);
  assert.deepEqual(requests, ["GET", { action: "start", address: addresses[1] }, "GET"]);
  reply = { state: "paired" };
  await view.update({ action: "approve", code: view.info.value.code });
  assert.equal(view.phase.value, "paired");
  assert.deepEqual(requests.at(-1), { action: "approve", code: "000678" });

  let finish;
  reply = new Promise(resolve => { finish = resolve; });
  const old = view.update();
  await new Promise(resolve => setImmediate(resolve));
  reply = off;
  await view.update({ action: "stop" });
  finish({ state: "paired" });
  await old;
  assert.equal(view.phase.value, "off");

  for (reply of [{ state: "waiting", qr: "https://example.invalid" }, { state: "pending", code: "42" }]) {
    await view.update();
    assert.equal(view.failed.value, true);
    assert.equal(view.phase.value, "off");
  }
});

test("settings and calendar controls open the same existing desktop invitation", async t => {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement: { dataset: { desktop: "true", deployment: "private" } }, createElement: () => ({})
  });
  const {load} = await vueFixture(t);
  const settings = (await load("views/SettingsView.js")).default;
  const calendar = (await load("views/CalendarView.js")).default;
  assert.equal(settings.components.PhonePairing,calendar.components.PhonePairing);
  const qr = "data:image/svg+xml;base64,AA==";
  let status = {state:"waiting", qr}, reads=0;
  t.mock.method(globalThis, "fetch", async (url,options)=>{
    assert.equal(options.method,"GET");
    assert.equal(url,"./api/desktop/phone");
    reads++;
    return {ok:true,json:()=>status};
  });
  for (const page of [calendar,settings]) {
    assert.ok(page.template.includes('<PhonePairing v-if="desktop && !mobile" ref="phone"'));
    assert.ok(page.template.includes('@click="phone.toggle()"'));
    const view=page.components.PhonePairing.setup();
    t.after(async()=>{status={state:"off"}; await view.update();});
    view.toggle();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(view.info.value.qr,qr);
  }
  assert.equal(reads,2);
});
