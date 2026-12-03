import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../Sources/School.swift", import.meta.url), "utf8");
const script = source.split('private static let fileScript = #"""')[1].split('"""#')[0];
const origin = "https://canvas.polyu.edu.hk", path = "/courses/2/files/5/download";
const window = {};
window.top = window;
let response, calls = 0;
const context = {
  window, location: {origin}, origin, token: "synthetic", timeout: 58000, AbortController, setTimeout, clearTimeout, btoa,
  fetch(url, options) {
    calls++;
    assert.equal(url, origin + path);
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.redirect, "manual");
    assert.equal(options.referrerPolicy, "no-referrer");
    return response;
  }
};
const run = runInNewContext(`async path => { ${script} }`, context);
assert.equal(await run("//other.test/file"), "!route");
context.location.origin = "https://example.org";
assert.equal(await run(path), "!route");
assert.equal(calls, 0);
context.location.origin = origin;
for (const [reply, result] of [
  [{type:"opaqueredirect"}, "!redirect"],
  [new Response(null, {status:401}), "!login"],
  [new Response(null, {status:403}), "!denied"],
  [new Response(null, {status:404}), "!missing"],
  [new Response(null, {headers:{"Content-Type":"text/html"}}), "!response"],
  [new Response(null, {headers:{"Content-Length":"30000000"}}), "!limit"]
]) {
  response = reply;
  assert.equal(await run(path), result);
  assert.equal(context.synthetic, undefined);
}
const bytes = Buffer.alloc(256 * 1024 + 9, 34);
response = new Response(bytes);
const first = Buffer.from(await run(path), "base64"), last = Buffer.from(await run(""), "base64");
assert.equal(first.length, 256 * 1024);
assert.deepEqual(Buffer.concat([first, last]), bytes);
assert.equal(await run(""), "!end");
assert.equal(context.synthetic, undefined);
console.log("PolyFlow iOS same-origin file tests passed.");
