import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canvasMemory } from "../desktop/canvas-memory.mjs";

const off = { autoLoginEnabled: false, autoLoginPaused: false };

test("remember only a verified sign-in and refuse plaintext fallback", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pf-remember-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pair = { netid: "example", password: "dummy" };
  const file = join(dir, "polyu-signin.json");
  let ready = false;
  const storage = {
    isAsyncEncryptionAvailable: async () => ready,
    encryptStringAsync: async text => {
      assert.deepEqual(JSON.parse(text), pair);
      return Buffer.from("opaque test value");
    },
    decryptStringAsync: async bytes => {
      assert.equal(bytes.toString(), "opaque test value");
      return { result: JSON.stringify(pair) };
    }
  };
  const memory = canvasMemory(dir, storage);
  assert.equal(await memory.recall(), null);
  await memory.commit(await memory.prepare(pair));
  assert.equal((await memory.status()).credentialsSaved, false);
  assert.match((await memory.status()).credentialsError, /未保存/);
  ready = true;
  const pending = await memory.prepare(pair);
  assert.equal((await memory.status()).credentialsSaved, false);
  assert.doesNotMatch(JSON.stringify(pending), /example|dummy/);
  await memory.commit(pending);
  assert.deepEqual(await memory.status(), { credentialsSaved: true, credentialsMode: "encrypted", credentialsError: "", ...off });
  assert.doesNotMatch(await readFile(file, "utf8"), /example|dummy/);
  assert.deepEqual(await canvasMemory(dir, storage).recall(), { ...pair, mode: "encrypted" });
  ready = false;
  await assert.rejects(memory.recall(), { code: "KEYSTORE" });
  await memory.forget();
  await memory.commit(pending);
  assert.equal(await memory.recall(), null, "Forget invalidates in-flight saves");
  await writeFile(file, "not a record");
  await assert.rejects(memory.recall(), { code: "KEYSTORE" });
  assert.equal((await memory.status()).credentialsSaved, true, "allow deletion of a broken record");
  await memory.forget();
});

test("only an explicit plaintext choice works without a keychain", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pf-local-only-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "polyu-signin.json");
  const pair = { netid: "sample", password: "test only" };
  const memory = canvasMemory(dir, {});
  await assert.rejects(memory.prepare(pair, "anything else"));
  const pending = await memory.prepare(pair, "plaintext");
  assert.equal(await memory.recall(), null);
  await memory.commit("discard");
  assert.equal(await memory.recall(), null);
  await memory.commit(pending);
  assert.deepEqual(await memory.status(), { credentialsMode: "plaintext", credentialsSaved: true, credentialsError: "", ...off });
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o077, 0);
  assert.deepEqual(await canvasMemory(dir, {}).recall(), { ...pair, mode: "plaintext" });
  // Revoking the choice removes the plaintext copy even if encryption is unavailable.
  await memory.commit(await memory.prepare(pair, "encrypted"));
  assert.equal(await memory.recall(), null);
  await memory.forget();
  await memory.commit(pending);
  assert.equal(await memory.recall(), null);
});

const scope = "a".repeat(64), other = "b".repeat(64);
const fields = { netid: "example", password: "dummy" };
const disabled = { code: "CANVAS_AUTO_LOGIN_OFF" };
const paused = { code: "CANVAS_AUTO_LOGIN_PAUSED" };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "pf-auto-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    decryptStringAsync: async () => ({ result: JSON.stringify(fields) }),
    encryptStringAsync: async () => Buffer.from("opaque")
  };
  const create = () => canvasMemory(dir, storage);
  return { file: join(dir, "polyu-signin.json"), storage, create, memory: create() };
}

test("legacy credentials require opt-in, a verified account scope and a readable pair", async t => {
  const { file, storage, memory } = await fixture(t);
  const unverified = { code: "CANVAS_AUTO_LOGIN_UNAVAILABLE" };
  await assert.rejects(memory.setAutoLogin(true, scope), unverified);
  await writeFile(file, JSON.stringify({ encrypted: "b3BhcXVl" }));
  await assert.rejects(memory.setAutoLogin(true, "123"), unverified);
  await assert.rejects(memory.setAutoLogin("true", scope), unverified);
  await assert.rejects(memory.armAutoAttempt(scope), disabled);
  storage.isAsyncEncryptionAvailable = async () => false;
  await assert.rejects(memory.setAutoLogin(true, scope), { code: "KEYSTORE" });
  assert.equal((await memory.status()).autoLoginEnabled, false);
  storage.isAsyncEncryptionAvailable = async () => true;
  await memory.setAutoLogin(true, scope);
  assert.equal((await memory.status()).autoLoginEnabled, true);
  assert.doesNotMatch(JSON.stringify(await memory.status()), /example|dummy|aaaa/);
  assert.doesNotMatch(await readFile(file, "utf8"), /example|dummy/);
  assert.deepEqual(await memory.recall(), { ...fields, mode: "encrypted" });
  await assert.rejects(memory.armAutoAttempt(other), disabled);
  await assert.rejects(memory.recallAuto(scope), disabled);
});

test("the automatic attempt pauses before use and cannot retry after a crash or cancellation", async t => {
  const { memory, create } = await fixture(t);
  await memory.commit(await memory.prepare(fields, "plaintext"));
  await memory.setAutoLogin(true, scope);
  const attempts = await Promise.allSettled([memory.armAutoAttempt(scope), memory.armAutoAttempt(scope)]);
  assert.deepEqual(attempts[0], { status: "fulfilled", value: undefined });
  assert.equal(attempts[1].reason.code, paused.code);
  assert.equal((await create().status()).autoLoginPaused, true);
  await assert.rejects(create().recallAuto(scope), disabled);
  await assert.rejects(create().armAutoAttempt(scope), paused);
  await assert.rejects(memory.setAutoLogin(true, scope), paused);
  assert.deepEqual(await memory.recallAuto(scope), { ...fields, mode: "plaintext" });
  await assert.rejects(memory.recallAuto(scope), disabled);
  await memory.commit(null);
  await memory.resumeAuto(scope);
  await memory.armAutoAttempt(scope);
  memory.endAutoAttempt();
  await assert.rejects(memory.recallAuto(scope), disabled);
  await assert.rejects(memory.armAutoAttempt(scope), paused);
  await memory.resumeAuto(other);
  assert.equal((await memory.status()).autoLoginEnabled, false);
  assert.equal((await memory.status()).autoLoginPaused, false);
  await assert.rejects(memory.setAutoLogin(true, other), { code: "CANVAS_AUTO_LOGIN_UNAVAILABLE" });
  await memory.commit(await memory.prepare({ ...fields, netid: "replacement" }, "plaintext"));
  await memory.setAutoLogin(true, other);
  assert.equal((await memory.status()).autoLoginEnabled, true);
});

test("replacing credentials, forgetting or explicitly opting out invalidates pending automatic attempts", async t => {
  const { memory } = await fixture(t);
  await memory.commit(await memory.prepare(fields, "plaintext"));
  for (const action of [
    async () => memory.commit(await memory.prepare({ ...fields, password: "replacement" }, "plaintext")),
    () => memory.setAutoLogin(false),
    () => memory.forget()
  ]) {
    await memory.setAutoLogin(true, scope);
    await memory.armAutoAttempt(scope);
    await action();
    await memory.resumeAuto(scope);
    assert.equal((await memory.status()).autoLoginEnabled, false);
    await assert.rejects(memory.recallAuto(scope), disabled);
  }
});

test("revocation during an OS prompt prevents a pending automatic read from returning credentials", async t => {
  const { memory, storage } = await fixture(t);
  await memory.commit(await memory.prepare(fields));
  await memory.setAutoLogin(true, scope);
  await memory.armAutoAttempt(scope);
  const prompted = Promise.withResolvers(), unlocked = Promise.withResolvers();
  storage.decryptStringAsync = () => { prompted.resolve(); return unlocked.promise; };
  const request = assert.rejects(memory.recallAuto(scope), disabled);
  await prompted.promise;
  await memory.setAutoLogin(false);
  unlocked.resolve({ result: JSON.stringify(fields) });
  await request;
  assert.equal((await memory.status()).autoLoginEnabled, false);
});
