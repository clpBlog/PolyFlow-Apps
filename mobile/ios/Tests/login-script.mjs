import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../Sources/School.swift", import.meta.url), "utf8");
const script = source.split('private static let fillScript = #"""')[1].split('"""#')[0];
const login = "https://adfs.polyu.edu.hk/adfs/ls/";
function fixture() {
  class Element {
    getClientRects() { return [1]; }
    getAttribute(key) { return this[key] ?? null; }
  }
  class Form extends Element {
    method = "post";
    action = login;
    target = "";
    contains(child) { return child.form === this; }
  }
  const form = new Form();
  class Input extends Element {
    constructor(name, type) { super(); Object.assign(this, {form, name, type, value: ""}); }
  }
  class Button extends Element {
    form = form;
    clicks = 0;
    matches(selector) { return selector.startsWith("span") || this.override === true; }
    click() { this.clicks++; }
  }
  const user = new Input("UserName","text"), pass = new Input("Password","password"), button = new Button();
  const fields = {loginForm:form, userNameInput:user, passwordInput:pass, submitButton:button};
  const window = new EventTarget();
  window.top = window;
  const location = {href:login};
  const context = {
    window, location, URL, HTMLFormElement:Form, HTMLInputElement:Input,
    document:{ getElementById:id=>fields[id], querySelector:()=>null },
    token:"fixture"
  };
  const run = runInNewContext(`(probe, name, secret) => { ${script} }`, context);
  const inspect = () => run(true), submit = () => run(false,"example","test-only");
  return { inspect, submit, fields, form, location, window, user, pass, button };
}
const f = fixture();
assert.equal(f.submit(), false);
assert.equal(f.inspect(), true);
assert.equal(f.button.clicks, 0);
assert.equal(f.user.value, "");
assert.equal(f.submit(), true);
assert.equal(f.pass.value, "test-only");
f.user.value = f.pass.value = "";
assert.equal(f.submit(), false);
assert.equal(f.button.clicks, 1);

for (const change of [
  f => { f.window.top = {}; },
  f => { f.location.href = "https://example.org/adfs/ls/"; },
  f => { f.form.action = login + "?changed"; },
  f => { f.form.action = "https://example.org/"; },
  f => { f.form.method = "get"; },
  f => { f.fields.userNameInput = new f.user.constructor("UserName","text"); },
  f => { f.pass.type = "text"; },
  f => { f.user.value = "typed-by-owner"; },
  f => { f.button.override = true; },
  f => f.window.dispatchEvent(new Event("pagehide"))
]) {
  const f = fixture();
  assert.equal(f.inspect(), true);
  change(f);
  assert.equal(f.submit(), false);
  assert.equal(f.pass.value, "");
  assert.equal(f.button.clicks, 0);
}
console.log("PolyFlow iOS one-time form confirmation tests passed.");
