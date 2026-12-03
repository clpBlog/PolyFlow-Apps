import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { createOutlookReader } from "../desktop/outlook-reader.mjs";

const origin = "https://outlook.office.com";
function element(innerText, attrs = {}) {
  return {
    innerText, closest: () => null, getClientRects: () => [1], contains: () => false, matches: () => false,
    getAttribute: key => attrs[key] || "", querySelector: () => null, querySelectorAll: () => []
  };
}

function row(id, title, status = "") {
  const badge = element("", { "aria-label": status });
  const heading = element(title, { title });
  return {
    ...element(title, { "data-itemid": id, "aria-label": "Unread " + title }),
    matches: s => s.includes("data-itemid"),
    querySelectorAll: s => s === "a[href]"
      ? [{ href: origin + "/mail/id/" + id + "?private=1#sensitive" }]
      : [badge, heading],
    querySelector: s => s === "time" ? element("", { datetime: "2026-10-30T08:30:00+08:00" })
      : s.includes("subject") ? heading : element("Course office"),
    click() { assert.fail("Scans must not click rows"); }
  };
}

function setup(rows, controls = []) {
  const location = new URL(origin + "/mail/id/7?private=1#sensitive");
  const list = {
    ...element("", { "aria-label": "Message list" }), isConnected: true,
    querySelectorAll: s => s.includes("data-itemid") ? rows : [],
    scrollTop: 20, scrollHeight: 6000, clientHeight: 500
  };
  const document = { title: "Coursework", querySelectorAll: s => {
    if (s.includes("listbox")) return [list];
    if (s.includes("Message body")) return [element("Greetings")];
    return controls;
  } };
  const view = {
    getURL: () => location.href, isSignedIn: () => true,
    show() { assert.fail("Only show the mailbox when requested"); },
    async evaluate(fn, ...args) {
      const result = await runInNewContext("(" + fn.toString() + ")(...args)", {
        URL, document, location, args, setTimeout: fn => fn(),
        getComputedStyle: () => ({ visibility: "visible", overflowY: "auto" })
      });
      return structuredClone(result);
    }
  };
  return { view, list, read: createOutlookReader(view) };
}

test("priority scan only keeps explicit flags and high importance; stable identity and scroll are preserved", async () => {
  const { read, list } = setup([
    row("1", "Lecture dates", "Clear flag"), row("2", "Reading", "高重要性"),
    row("3", "Flagged", "Flag"), row("4", "High importance", "Low importance")
  ]);
  const result = await read("/outlook/flagged");
  assert.equal(list.scrollTop, 20);
  assert.deepEqual(result.counts, { mails: 2, unread: 2, events: 0 });
  const [a, b] = result.mails;
  assert.equal(a.sourceKey, "outlook:" + origin + ":1");
  assert.equal(a.sourceOrigin, origin);
  assert.equal(a.receivedAt, "2026-10-30T00:30:00.000Z");
  assert.equal(a.link, origin + "/mail/id/1");
  assert.equal(a.sender, "Course office");
  assert.ok(a.flagged && !a.important && !b.flagged && b.important);
  assert.match(result.warnings[0], /检查 4 条/);
  assert.equal((await read("/outlook/flagged")).mails[0].id, a.id);
  const scanned = await read("/outlook/scan", { limit: 30 });
  assert.equal(scanned.mails.length, 4);
  assert.ok(scanned.mails.every(m => !m.flagged && !m.body));
});

test("a visible selected filter can classify the list; only the first 100 previews are checked", async () => {
  const controls = [element("Flagged", { role: "menuitemradio" })];
  const { read } = setup(Array.from({ length: 120 }, (_, i) => row(String(i + 1), "Lecture")), controls);
  assert.equal((await read("/outlook/flagged")).mails.length, 0);
  controls.push(element("篩選：已標記"));
  assert.equal((await read("/outlook/flagged")).mails.length, 100);
});

test("current mail has a bounded hash identity and no URL parameters", async () => {
  const { read } = setup([]);
  const [{ sourceURL, sourceKey, body }] = (await read("/outlook/current")).mails;
  assert.equal(sourceURL, origin + "/mail/id/7");
  assert.match(sourceKey, /^capture:[a-f0-9]{64}$/);
  assert.equal(body, "Greetings");
});

test("unsupported origins, actions, expired login, invalid limits and foreign links do not reach DOM collection", async () => {
  const { read, view } = setup([]);
  view.evaluate = () => assert.fail("Unexpected mailbox access");
  await assert.rejects(read("/outlook/scan", { limit: 1000 }), { status: 400 });
  await assert.rejects(read("/outlook/send"), { code: "OUTLOOK_ROUTE" });
  await assert.rejects(read("/outlook/locate", { mail: { title: "Hi", sourceURL: "https://other.example/mail/id/7" } }),
    { code: "OUTLOOK_SOURCE_URL" });
  for (const url of ["https://outlook.live.com/mail/", origin + ".example.com/mail/", origin + "/login"]) {
    view.getURL = () => url;
    await assert.rejects(read("/outlook/current"), { code: "OUTLOOK_ROUTE" });
  }
  view.isSignedIn = () => false;
  await assert.rejects(read("/outlook/current"), { code: "OUTLOOK_LOGIN_REQUIRED" });
});

test("DOM errors do not reveal mail content and concurrent mailbox operations cannot interfere", async () => {
  const { read, view } = setup([]);
  let reject;
  view.evaluate = () => new Promise((_, fail) => { reject = fail; });
  const first = read("/outlook/flagged");
  await assert.rejects(read("/outlook/current"), { code: "OUTLOOK_BUSY" });
  reject(new Error("private"));
  await assert.rejects(first, e => e.code === "OUTLOOK_CHANGED" && !e.message.includes("private"));
  view.evaluate = () => ({error: "OUTLOOK_BODY_MISSING"});
  await assert.rejects(read("/outlook/current"), e => e.code === "OUTLOOK_BODY_MISSING" && !e.message.includes("服务器"));
});
