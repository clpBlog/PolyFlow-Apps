import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { canvasOrigin } from "../desktop/canvas.mjs";
import { site, workspaceProtocol } from "../desktop/protocol.mjs";
import { aiSession, vault } from "../desktop/vault.mjs";

const first = "fixture-original", second = "fixture-replacement";

test("startup, status, cached translations and background translation never unlock a saved AI key", async t => {
  const root = await mkdtemp(join(tmpdir(), "polyflow-lazy-ai-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_, options) => {
    requests.push(options.headers.authorization);
    const content = JSON.parse(options.body).response_format
      ? JSON.stringify({ items: [{ id: 0, en: "Review", zh: "复习" }] }) : "连接成功";
    return Response.json({ choices: [{ message: { content } }] });
  });
  let probes = 0, decrypts = 0, canRead = false;
  const keys = vault(root, {
    isEncryptionAvailable() { probes++; return true; },
    decryptString() {
      decrypts++;
      if (!canRead) throw Error("private diagnostic");
      return first;
    },
    encryptString() { return Buffer.from("opaque"); }
  });
  assert.equal(await keys.hasAiKey(), false);
  await writeFile(join(root, "ai-key.json"), JSON.stringify({ encrypted: "b3BhcXVl" }));
  const route = await workspaceProtocol({ dataRoot: root, canvasOrigin, graph: {}, ...keys });
  const call = (path, method = "GET", data) => route(new Request(site + "/api/" + path, {
    method, body: JSON.stringify(data), headers: { origin: site }
  }));
  async function status(configured, locked) {
    const result = await (await call("integrations/status")).json();
    assert.equal(result.deepseek.configured, configured);
    assert.equal(result.deepseek.locked, locked);
    assert.doesNotMatch(JSON.stringify(result), /fixture-original|fixture-replacement|private diagnostic/);
  }
  const translate = () => call("ai/translate-batch", "POST", { texts: ["Review"] });
  const check = () => call("ai/test", "POST", {});
  await status(true, true);
  assert.equal((await call("translations")).status, 200);
  assert.equal((await translate()).status, 423);
  assert.equal(probes, 0);
  assert.equal(decrypts, 0);
  assert.equal(requests.length, 0);
  const failed = await (await check()).json();
  assert.equal(failed.code, "KEYSTORE");
  assert.doesNotMatch(failed.message, /private diagnostic/);
  await status(true, true);
  assert.equal(requests.length, 0);
  canRead = true;
  assert.equal((await check()).status, 200);
  await status(true, false);
  assert.equal((await translate()).status, 200);
  assert.equal((await call("desktop/ai", "POST", { key: second })).status, 200);
  await status(true, false);
  assert.equal((await check()).status, 200);
  assert.equal((await call("desktop/ai", "DELETE")).status, 200);
  await status(false, false);
  assert.equal(await keys.hasAiKey(), false);
  assert.equal((await (await check()).json()).code, "NOT_CONFIGURED");
  assert.equal(decrypts, 2, "one failed unlock and one successful unlock");
  assert.deepEqual(requests, ["Bearer " + first, "Bearer " + first, "Bearer " + second]);
});

test("foreground requests share an unlock and cannot restore a removed or replaced key", async () => {
  for (const update of ["", second]) {
    const read = Promise.withResolvers();
    let unlocks = 0;
    const session = await aiSession({
      hasAiKey: () => true, saveAiKey: async () => {},
      readAiKey: () => { unlocks++; return read.promise; }
    });
    const requests = ["test", "material-summary"].map(task =>
      assert.rejects(session.forRequest(task), { code: "AI_KEY_CHANGED" }));
    assert.equal(unlocks, 1);
    await session.set(update);
    read.resolve(first);
    await Promise.all(requests);
    assert.equal(session.configured, Boolean(update));
    assert.equal(session.locked, false);
    assert.equal(await session.forRequest("test"), update);
  }
});
