import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { handlePersonalSchedule, phoneSchedule } from "../server/personal-schedule.mjs";
import { vueFixture } from "./vue-fixture.mjs";

async function apiForTest(t) {
  const root = await mkdtemp(join(tmpdir(), "polyflow-schedule-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function call(method, id, body, tag) {
    const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    request.method = method;
    request.headers = { "if-match": tag };
    request.url = "/api/personal-schedule" + (id ? "/" + id : "");
    const response = {
      writeHead(status, headers) {
        assert.equal(status, 200);
        assert.equal(headers["cache-control"], "no-store");
      },
      end(text) { this.data = JSON.parse(text); }
    };
    await handlePersonalSchedule(request, response, root);
    return response.data;
  }
  return { root, call };
}

const first = "a".repeat(32);
const second = "b".repeat(32);

test("personal schedule blocks persist start/end times, support idempotent retries and enforce 0600 permissions", async t => {
  const { root, call } = await apiForTest(t);
  assert.deepEqual(await call("GET"), { revision: 0, items: [] });
  const ielts = { title: "  雅思听力精听与错题复盘  ", date: "2026-12-01", start: "09:00", end: "10:30", note: "Section 3-4" };
  const fin506 = { title: "备考 506：创业金融与法律考量", date: "2026-12-01", start: "14:00", end: "16:00", course: "ENTREPRENEURIAL FINANCE" };
  await Promise.all([call("PUT", first, ielts), call("PUT", second, fin506)]);
  const all = await call("GET");
  assert.equal(all.revision, 2);
  assert.equal(all.items.length, 2);
  assert.equal(all.items.find(item => item.id === first).title, "雅思听力精听与错题复盘");
  assert.equal(all.items.find(item => item.id === second).start, "14:00");
  const done = await call("PUT", first, { done: true });
  assert.deepEqual(await call("PUT", first, ielts), done);
  const afterDelete = await call("DELETE", second);
  assert.equal(afterDelete.items.length, 1);
  const file = join(root, "personal-schedule.json");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), afterDelete);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("invalid clock ranges and malformed dates are rejected without mutating saved schedule blocks", async t => {
  const { call } = await apiForTest(t);
  const valid = { title: "雅思阅读训练", date: "2026-12-01", start: "10:00", end: "11:30" };
  const initial = await call("PUT", first, valid);
  for (const bad of [
    null,
    [],
    { ...valid, title: " " },
    { ...valid, date: "" },
    { ...valid, date: "2027-02-29" },
    { ...valid, start: "11:30", end: "10:00" },
    { ...valid, start: "10:00", end: "10:00" },
    { ...valid, start: "9:00", end: "10:00" },
    { ...valid, start: "24:00", end: "25:00" }
  ]) {
    await assert.rejects(call("POST", "", bad), { status: 400 });
  }
  assert.deepEqual(await call("GET"), initial);
});

const event = { title: "复习", date: "2026-12-01", start: "10:00", end: "11:00" };
const conflict = { status: 409, code: "SCHEDULE_CONFLICT" };

test("phone and desktop share one schedule and reject stale writes in either direction", async t => {
  const { root, call } = await apiForTest(t);
  const created = await phoneSchedule(root, "create", { revision: 0, body: event });
  const { id } = created.items[0];
  assert.deepEqual(created, await call("GET"));
  await assert.rejects(call("DELETE", id, null, '"0"'), conflict);
  await assert.rejects(call("DELETE", id, null, "*"), { status: 400 });
  await call("PATCH", id, { note: "Week 2" }, '"1"');
  assert.equal((await phoneSchedule(root, "list")).items[0].note, "Week 2");
  for (const op of ["create", "update", "delete"]) {
    await assert.rejects(phoneSchedule(root, op, { id, revision: 1, body: event }), conflict);
  }
  const results = await Promise.allSettled([
    phoneSchedule(root, "update", { id, revision: 2, body: { done: true } }),
    call("PATCH", id, { note: "Week 3" }, '"2"')
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected").reason.code, "SCHEDULE_CONFLICT");
  assert.deepEqual(await phoneSchedule(root, "delete", { id, revision: 3 }), { revision: 4, items: [] });
});

test("phone validates IDs, revision and fields and only sees personal schedule fields", async t => {
  const { root, call } = await apiForTest(t);
  const saved = await call("PUT", first, event);
  const data = { ...saved, extra: true, items: [{ ...saved.items[0], desktopOnly: true }] };
  await writeFile(join(root, "personal-schedule.json"), JSON.stringify(data));
  assert.deepEqual(await phoneSchedule(root, "list"), saved);
  for (const options of [
    { id: "../other" }, { id: [first] }, { id: undefined },
    { revision: undefined }, { revision: -1 }, { revision: "1" }, { revision: 0.1 },
    { body: { desktopOnly: false } }, { body: { end: "08:00" } }, { body: { done: 1 } }
  ]) {
    await assert.rejects(phoneSchedule(root, "update", { revision: 1, id: first, body: { done: true }, ...options }), { status: 400 });
  }
  await assert.rejects(phoneSchedule(root, "other"), { status: 400 });
  assert.deepEqual(await call("GET"), data);
  const updated = await phoneSchedule(root, "update", { revision: 1, id: first, body: { done: true } });
  assert.deepEqual(updated, { revision: 2, items: [{ ...saved.items[0], done: true }] });
  assert.equal((await call("GET")).items[0].desktopOnly, true);
});

test("a phone change during desktop refresh is picked up without losing an open draft", async t => {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement: { dataset: { deployment: "private", desktop: "true" } }, createElement: () => ({})
  });
  globalThis.location = { hash: "" };
  globalThis.localStorage = { getItem: () => null };
  const { load } = await vueFixture(t);
  const { state, runToastAction } = await load("store.js");
  const { enablePersonalScheduleSync, refreshPersonalSchedule, scheduleSync } = await load("personalSchedule.js");
  const { default: Calendar } = await load("views/CalendarView.js");
  t.after(() => { enablePersonalScheduleSync(false); runToastAction(); });
  state.integration.loading = false;
  let revision = 1;
  let item = { id: first, ...event, done: false };
  const writes = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    if (options.method !== "GET") {
      writes.push(options.headers["If-Match"]);
      item = { ...item, ...JSON.parse(options.body) };
      revision++;
    }
    return Response.json({ revision, items: [item] });
  });
  await enablePersonalScheduleSync();
  const calendar = Calendar.setup();
  calendar.choose(item.date);
  calendar.beginEdit(calendar.entries.value.find(e => e.id === first));
  calendar.editForm.title = "Draft";
  const pending = refreshPersonalSchedule();
  item = { ...item, date: "2026-12-02" };
  revision++;
  window.dispatchEvent(new Event("polyflow-schedule-updated"));
  await pending;
  assert.equal(scheduleSync.revision, 2);
  assert.ok(calendar.conflictNotice.value);
  assert.ok(calendar.entries.value.some(e => e.id === first));
  await calendar.saveEdit();
  assert.equal(calendar.editForm.title, "Draft");
  assert.deepEqual(writes, []);
  calendar.cancelEdit();
  assert.ok(!calendar.entries.value.some(e => e.id === first));
  calendar.choose(item.date);
  calendar.beginEdit(calendar.entries.value.find(e => e.id === first));
  calendar.editForm.title = "Reviewed";
  await calendar.saveEdit();
  assert.deepEqual(writes, ['"2"']);
  assert.equal(item.title, "Reviewed");
});
