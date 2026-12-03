import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("../mobile/android/src/main/assets/school.js", import.meta.url), "utf8");
const origin = "https://adfs.polyu.edu.hk";

function fixture(url = origin + "/adfs/ls/") {
  class HTMLFormElement {
    method = "post";
    action = origin + "/adfs/ls/";
    target = "";
    contains(field) { return field.form === this; }
  }
  const loginForm = new HTMLFormElement();
  class HTMLInputElement {
    form = loginForm;
    value = "";
    constructor(name, type) { this.name = name; this.type = type; }
    getClientRects() { return [{}]; }
  }
  const userNameInput = new HTMLInputElement("UserName", "text");
  const passwordInput = new HTMLInputElement("Password", "password");
  const submitButton = {
    form: loginForm, count: 0, click() { this.count++; },
    getClientRects: () => [{}],
    matches: selector => selector.includes('span[role="button"]')
  };
  const fields = {loginForm, userNameInput, passwordInput, submitButton};
  const window = new EventTarget();
  const document = { getElementById: id => fields[id] };
  const install = runInNewContext(script, {window, document, location:new URL(url), top:window, URL,
    HTMLFormElement, HTMLInputElement});
  const port = { postMessage() {}, close() {} };
  const ready = install("fixture", origin, "");
  window.dispatchEvent(Object.assign(new Event("message"), {data:"fixture", ports:[port]}));
  const send = () => port.onmessage?.({data:JSON.stringify({netid:"fixture", password:"test-only"})});
  return {ready, send, fields, window};
}

test("Android submits the approved school form once after native confirmation", () => {
  const {ready, fields, send} = fixture();
  assert.ok(ready);
  assert.equal(fields.submitButton.count, 0);
  send();
  assert.equal(fields.userNameInput.value, "fixture");
  assert.equal(fields.passwordInput.value, "test-only");
  fields.passwordInput.value = "";
  send();
  assert.equal(fields.submitButton.count, 1);
});

test("Android leaves other pages, changed forms and a closed document untouched", () => {
  for (const url of ["https://example.invalid/adfs/ls/", origin + "/mfa"]) {
    assert.equal(fixture(url).ready, false);
  }
  for (const change of [
    f => { f.fields.loginForm.action = "https://example.invalid/adfs/ls/"; },
    f => { f.fields.userNameInput.value = "edited"; },
    f => { f.fields.submitButton = {...f.fields.submitButton}; },
    f => f.window.dispatchEvent(new Event("pagehide"))
  ]) {
    const form = fixture();
    change(form);
    form.send();
    assert.equal(form.fields.passwordInput.value, "");
    assert.equal(form.fields.submitButton.count, 0);
  }
});
