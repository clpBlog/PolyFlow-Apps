import assert from "node:assert/strict";
import { cp, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { vueFixture } from "./vue-fixture.mjs";

async function fixture(t) {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement: { dataset: { deployment: "private", desktop: "true", phone: "true" } }, createElement: () => ({})
  });
  const { root, load, vue } = await vueFixture(t);
  const file = join(root, "mobile/ai.js");
  await mkdir(join(root,"mobile"));
  await cp(new URL("../mobile/web/ai.js",import.meta.url), file);
  const { createPhoneAI } = await import(pathToFileURL(file).href);
  const db = new Map(), calls = [], flags = {key:false};
  const ai = createPhoneAI({
    native: async (op,data) => {
      calls.push([op,data]);
      if (flags.error) throw Error(flags.error);
      if (op === "aiSetup") flags.key = true;
      if (op === "aiClear") flags.key = false;
      if (op === "aiStatus") return String(flags.key);
      if (op === "ai") {
        if (!flags.key) throw Error("AI_KEY");
        return JSON.stringify(flags.reply?.(JSON.parse(data)) || {});
      }
      return "";
    },
    read: async (key,initial) => db.get(key) ?? initial,
    write: async (key,value) => db.set(key,JSON.parse(JSON.stringify(value)))
  });
  return {ai,calls,flags,db,load,vue};
}

test("phone key controls use native dialogs; configuring AI never starts background translation", async t => {
  const {ai,calls,flags,db,load,vue} = await fixture(t);
  assert.equal((await ai.status()).configured,false);
  flags.error = "CANCELLED";
  assert.equal((await ai.request("/api/mobile/ai","POST")).configured,false);
  delete flags.error;
  const setup = await ai.request("/api/mobile/ai","POST");
  assert.equal(setup.configured,true);
  assert.ok(calls.every(([op,data]) => ["aiSetup","aiStatus"].includes(op) && data === ""));
  assert.equal(db.size,0);
  const { state } = await load("store.js");
  const { initializeLanguage } = await load("i18n.js");
  Object.assign(state.integration,{reachable:true,deepseek:setup});
  state.courses = [{id:"1", name:"Local course"}];
  const paths = [];
  t.mock.method(globalThis,"fetch",async path => { paths.push(path); return Response.json({items:{}}); });
  const scope = vue.effectScope();
  scope.run(() => initializeLanguage({config:{globalProperties:{}}},state,vue.ref([])));
  await new Promise(resolve=>setTimeout(resolve,250));
  scope.stop();
  assert.deepEqual(paths,["./api/translations"]);
  assert.equal((await ai.request("/api/mobile/ai","DELETE")).configured,false);
  for (const error of ["AI_KEY","AI_LIMIT","NETWORK","AI_DENIED","AI_BALANCE"]) {
    flags.error = error;
    await assert.rejects(ai.request("/api/ai/test","POST"), {code:error});
  }
});

test("phone copilot sends only scoped metadata, resolves cited links locally and cannot create tasks by itself", async t => {
  const {ai,flags,db,calls,load} = await fixture(t);
  flags.key = true;
  const secret = "NEVER_TRANSMIT";
  db.set("canvas", {
    assignments:[{id:secret+"1",title:"Test",due:"2026-12-01T18:30:00Z",description:secret}],
    courses:[{id:"42",name:"Geography"}],
    materials:[{id:secret+"2",title:"Reading https://example.invalid/"+secret,source:secret,course:"Geography"}]
  });
  db.set("tasks",{tasks:[{id:"abc",title:"Study",note:secret}]});
  db.set("schedule",{items:[{id:"def",title:"Meeting",note:secret,date:"2026-12-04",start:"19:00"}]});
  db.set("outlook",{mails:[{id:secret,subject:"Update",body:secret,important:true}]});
  flags.reply = ({messages}) => {
    const {records} = JSON.parse(messages[1].content);
    assert.ok(!messages[1].content.includes(secret));
    if (records.some(r=>r.kind==="assignment")) {
      assert.equal(records.find(r=>r.kind==="assignment").due,"2026-12-02T02:30");
    }
    return {answer:"See reading", sources:[...records,{kind:"mail",id:"faked",href:"https://example.invalid/"}],
      suggestedTasks:[{title:"Review",course:"Geography",added:true}],
      suggestedSchedule:[{title:"Bad date",date:"2026-02-30",start:"12:00",end:"13:00"}]};
  };
  for (const [scope,expected] of [["study",["course","assignment","material"]],["life",["task","event","mail"]]]) {
    const result = await ai.request("/api/copilot/ask","POST",{question:"Test mail",scope});
    assert.deepEqual(new Set(result.sources.map(s=>s.kind)),new Set(expected));
    assert.ok(result.sources.every(s=>!s.href));
    assert.deepEqual(result.suggestedSchedule,[]);
    if(scope==="study") assert.equal(result.sources.find(s=>s.kind==="material").recordId,secret+"2");
  }
  const { createConversation } = await load("workspaceCopilot.js");
  let writes = 0;
  const chat = createConversation({
    request: (path,opts={}) => ai.request(path.slice(1),opts.method,opts.body),
    route: () => "home", language: () => "en", addTask: () => {writes++;return true;}
  });
  await chat.load();
  await chat.ask("Test");
  assert.equal(chat.model.messages.length,2);
  assert.equal(writes,0);
  assert.equal(calls.filter(([op])=>op==="ai").length,3);
  await chat.addSuggestion(chat.model.messages[1],0);
  assert.equal(writes,1);
  await chat.addSuggestion(chat.model.messages[1],0);
  assert.equal(writes,1);
  await assert.rejects(ai.request("/api/copilot/state","DELETE",{revision:0}), {status:409});
  await chat.clear();
  assert.equal(chat.model.messages.length,0);
});

test("mail AI limits selected content, refuses a missing selection and maps only local citations", async t => {
  const {ai,flags,db,calls} = await fixture(t);
  flags.key=true;
  db.set("phone-reader",{mails:[{id:"one",title:"One",body:"First body"},{id:"two",body:"Other body"}]});
  flags.reply=({messages})=>{
    assert.ok(messages[1].content.includes("First body"));
    assert.ok(!messages[1].content.includes("Other body"));
    return {subject:"标题",translation:"翻译",answer:"回答",sourceIds:["0","two"],
      items:[{id:"0",summary:"摘要",evidence:"made up"}]};
  };
  const action = (name,body) => ai.request("/api/mail-reader/"+name,"POST",body);
  await assert.rejects(action("chat",{ids:[],question:"Details?"}),{code:"AI_INPUT"});
  assert.equal(calls.length,0);
  assert.equal((await action("translate",{id:"one"})).translation,"翻译");
  assert.deepEqual((await action("chat",{ids:["one"],question:"Details?"})).sourceIds,["one"]);
  const item = (await action("summarize",{ids:["one"]})).items[0];
  assert.equal(item.id,"one");
  assert.equal(item.evidence,"");
});
