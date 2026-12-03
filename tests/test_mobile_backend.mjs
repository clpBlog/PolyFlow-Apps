import assert from "node:assert/strict";
import { cp, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { vueFixture } from "./vue-fixture.mjs";

const campus = "https://canvas.polyu.edu.hk";
const material = campus + "/courses/9/modules/items/7";
const course = { id: "9", name: "Course", course_code: "C101" };
const assignment = { id: "11", name: "Report", points_possible: 10, submission: { workflow_state: "graded", score: 8 } };

async function fixture(t) {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement: { dataset: { deployment: "private", desktop: "true", phone: "true" } }, createElement: () => ({})
  });
  const { root, load } = await vueFixture(t);
  await mkdir(join(root, "mobile"));
  const file = join(root, "mobile/backend.js");
  for (const name of ["backend.js","materials.js","study.js","ai.js"]) {
    await cp(new URL("../mobile/web/"+name, import.meta.url), join(root,"mobile",name));
  }
  const { createMobileBackend } = await import(pathToFileURL(file).href);
  const saved = new Map(), calls = [], session = { owner: "500", active: false };
  async function native(op, path) {
    calls.push([op, path]);
    if (op === "login") { session.active = true; return ""; }
    if (op === "logout") { session.active = false; return ""; }
    if (op === "aiStatus") return "false";
    if (op === "open") return "";
    assert.equal(op, "canvas");
    if (!session.active) throw Error("LOGIN_REQUIRED");
    if (session.offline) throw Error("NETWORK");
    const url = new URL(path, campus);
    let json;
    let link = "";
    switch (url.pathname) {
      case "/api/v1/users/self": json = { id: session.owner, dontStore: true }; break;
      case "/api/v1/courses": json = [course]; break;
      case "/api/v1/courses/9/assignments":
        if (!url.searchParams.has("page")) {
          json = [];
          link = '<https://canvas-polyu.instructure.com/api/v1/courses/9/assignments?page=2>; rel="next"';
        } else json = [assignment];
        break;
      case "/api/v1/courses/9/modules":
        if (session.forbidden) throw Error("DENIED");
        if (session.changeDuringSync) session.owner = "600";
        json = [{ id: "10", name: "Week 1", items: [], items_count: 1 }];
        break;
      case "/api/v1/courses/9/modules/10/items":
        json = [{ id: "7", title: "Reading.pdf", type: "File", html_url: "https://other.invalid/" }];
        break;
      case "/api/v1/courses/9/assignment_groups": json = [{ assignments: [assignment] }]; break;
      default: throw Error("INVALID_PATH");
    }
    return JSON.stringify({ json, link });
  }
  const read = async (key, initial) => saved.get(key) ?? initial;
  const write = async (key, data) => { saved.set(key, structuredClone(data)); };
  const reload = () => createMobileBackend({ native, read, write });
  return { api: reload(), reload, load, session, calls, saved };
}

test("phone reads independent Canvas pages, caches course links, and preserves partial or offline snapshots", async t => {
  const { api, reload, session, calls, saved, load } = await fixture(t);
  assert.equal((await load("store.js")).mobile, true);
  assert.equal((await api("/api/integrations/status")).canvas.configured, false);
  assert.deepEqual(await api("/api/mobile/canvas", "POST", {}), {});
  assert.equal(saved.get("canvas-owner"), "500");
  const snapshot = await api("/api/canvas/sync");
  assert.equal(snapshot.assignments[0].submissionState, "graded");
  assert.equal(snapshot.materials[0].source, material);
  assert.equal(JSON.stringify(snapshot).includes("dontStore"), false);
  assert.equal((await api("/api/integrations/status")).canvas.cachedAt, snapshot.fetchedAt);
  await api("/api/mobile/open", "POST", { url: material });
  assert.deepEqual(calls.at(-1), ["open", material]);
  const before = calls.length;
  assert.equal((await api("/api/mobile/open", "POST", { url: "https://other.invalid/" })).status, 400);
  assert.equal(calls.length, before);
  session.forbidden = true;
  const partial = await api("/api/canvas/sync?refresh=1");
  assert.ok(partial.warning);
  assert.deepEqual(partial.materials, snapshot.materials);
  session.offline = true;
  const stale = await reload()("/api/canvas/sync?refresh=1");
  assert.equal(stale.warningCode, "CANVAS_UNAVAILABLE");
  assert.deepEqual(stale.assignments, snapshot.assignments);
});

test("rejects switched accounts including during refresh, after logout and on first paired login", async t => {
  const { api, session, saved } = await fixture(t);
  const hash = id => createHash("sha256").update(campus + "/" + id).digest("hex");
  saved.set("paired-owner", hash("600"));
  assert.equal((await api("/api/mobile/canvas", "POST")).status, 409);
  assert.equal(saved.get("canvas-owner"), undefined);
  assert.equal(session.active, false);
  saved.set("paired-owner", hash("500"));
  await api("/api/mobile/canvas", "POST");
  const old = saved.get("canvas");
  session.changeDuringSync = true;
  assert.equal((await api("/api/canvas/sync?refresh=1")).warningCode, "CANVAS_BROWSER_LOGIN_REQUIRED");
  assert.equal(saved.get("canvas"), old);
  assert.equal(session.active, false);
  await api("/api/mobile/canvas", "DELETE");
  assert.equal((await api("/api/mobile/canvas", "POST")).status, 409);
  assert.equal((await api("/api/integrations/status")).canvas.configured, false);
  assert.equal(saved.get("canvas"), null);
});

test("gradebook keeps manual changes and newer mail transfers do not replace local reading edits", async t => {
  const { api, saved } = await fixture(t);
  await api("/api/mobile/canvas", "POST");
  const grades = await api("/api/gradebook/sync-canvas", "POST");
  assert.equal(grades.courses[0].items[0].score, 8);
  grades.courses[0].credits = 2;
  await api("/api/gradebook", "PUT", grades);
  assert.equal((await api("/api/gradebook", "PUT", grades)).status, 409);
  assert.equal((await api("/api/gradebook/sync-canvas", "POST")).courses[0].credits, 2);

  const url = "/api/mail-reader/state";
  saved.set("mail-reader", { mails: [{ id: "one", title: "One" }] });
  const copy = await api(url);
  assert.equal(copy.mails.length, 1);
  const edited = { ...copy, filter: "attention" };
  await api(url, "PUT", edited);
  assert.equal((await api(url, "PUT", edited)).status, 409);
  saved.set("mail-reader", { mails: [] });
  assert.equal((await api(url)).filter, "attention");
  assert.equal((await api(url)).mails.length, 1);
  assert.deepEqual((await api("/api/mobile/mail-copy")).mails, []);
});
