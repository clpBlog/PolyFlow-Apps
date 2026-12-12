import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { createWorkspaceCopilot } from "../server/workspace-copilot.mjs";
import { vueFixture } from "./vue-fixture.mjs";

const courses = [{id:"40", name:"Data Mining", code:"COMP5001-01"},
  {id:"41", name:"Data Mining", code:"COMP5001-02"}, {id:"42", name:"Statistics",code:"ST203"}];
const askInput = { question:"ST203 复习", scope:"study", currentRoute:"home", language:"zh" };
const remember = (book, row) => ({action:"save", id:randomUUID(), owner:book.owner, revision:book.revision,
  kind:"preference", text:"Focus for 25 minutes", courseId:"", share:false, ...row});
const requestMemory = ({owner,revision}) => ({owner,revision});
const answer = { answer:"reply from memory", sources:[], suggestedTasks:[] };

async function desktop(t) {
  const directory = await mkdtemp(join(tmpdir(),"student-memory-"));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const calls = [];
  let owner = "a".repeat(64);
  const copilot = createWorkspaceCopilot({directory, privateMode:true, canvasBaseUrl:"https://canvas.example.edu",
    getKey: async () => Buffer.alloc(32), complete: async messages => {
      calls.push(JSON.parse(messages[1].content));
      return { choices:[{finish_reason:"stop", message:{content:JSON.stringify(answer)}}] };
    }});
  async function call(action,method="GET",data) {
    const req=Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
    req.method=method;
    let result;
    const res=Object.assign(new EventEmitter(),{writeHead(status){assert.equal(status,200);}, end(raw){result=JSON.parse(raw);}});
    await copilot.handle(req,res,"/api/copilot/"+action,{readSnapshot:async name =>
      name==="canvas" ? {materialScope:owner,courses} : null});
    return result;
  }
  return {call,calls, switchOwner(){owner="b".repeat(64);}};
}

async function phone(t) {
  const {root}=await vueFixture(t);
  await mkdir(join(root,"mobile"));
  const file=join(root,"mobile/ai.js");
  await cp(new URL("../mobile/web/ai.js",import.meta.url),file);
  const {createPhoneAI}=await import(pathToFileURL(file).href);
  const db=new Map([["canvas",{courses}],["canvas-owner","123456789"]]), calls=[];
  const ai=createPhoneAI({native:async (op,data)=>{
    assert.equal(op,"ai");
    calls.push(JSON.parse(JSON.parse(data).messages[1].content));
    return JSON.stringify(answer);
  },read:async (key,initial)=>db.get(key)??initial,write:async (key,value)=>db.set(key,structuredClone(value))});
  return {call:(action,method,body)=>ai.request("/api/copilot/"+action,method,body),calls,
    switchOwner(){db.set("canvas-owner","987654321");}};
}

for (const setup of [desktop,phone]) test(setup.name+" memory needs consent per entry and per question, respects sections, edits and account switches", async t=>{
  const {call,calls,switchOwner}=await setup(t);
  const save=body=>call("memory","PUT",body);
  let book=await call("memory");
  const secret=remember(book,{text:"do not send"});
  book=await save(secret);
  await assert.rejects(save(secret),{status:409});
  await assert.rejects(save(remember(book,{courseId:"not enrolled"})),{status:400});
  await assert.rejects(save(remember(book,{share:"yes"})),{status:400});
  book=await save(remember(book,{courseId:"40",text:"wrong section",share:true}));
  book=await save(remember(book,{courseId:"42",text:"short sessions https://example.invalid/secret",share:true}));
  const entry=book.items[0];
  assert.deepEqual(await call("memory"),book);
  assert.equal(calls.length,0);
  const memory=requestMemory(book);
  for (const args of [{}, {memory,scope:"life"}, {memory,question:"COMP5001"}, {memory,question:"Data Mining"}, {memory,question:"ST2030"}]) {
    await call("ask","POST",{...askInput,...args,studyMemory:[{text:"injected"}]});
    assert.equal(calls.at(-1).studyMemory,undefined);
  }
  const result=await call("ask","POST",{...askInput,memory});
  assert.equal(result.memoryUsed,true);
  assert.deepEqual(calls.at(-1).studyMemory,[{kind:"preference",course:"Statistics",text:"short sessions [link]"}]);
  assert.doesNotMatch(JSON.stringify(calls),/wrong section|do not send|injected|example.invalid\/secret/);
  assert.ok(!JSON.stringify(calls).includes(memory.owner));
  await call("state","PUT",{revision:0,scope:"study",messages:[{id:randomUUID(),role:"assistant",scope:"study",
    content:result.answer,memoryUsed:result.memoryUsed}]});
  book=await save(remember(book,{...entry,share:false}));
  await assert.rejects(call("ask","POST",{...askInput,memory}),{status:409});
  await call("ask","POST",{...askInput,memory:requestMemory(book)});
  assert.equal(calls.at(-1).studyMemory,undefined);
  assert.deepEqual(calls.at(-1).history,[]);
  book=await save({...requestMemory(book),action:"remove",id:entry.id});
  assert.ok(!book.items.some(row=>row.id===entry.id));
  await call("state","DELETE",{revision:1});
  assert.deepEqual(await call("memory"),book);
  switchOwner();
  assert.deepEqual((await call("memory")).items,[]);
  await assert.rejects(save(remember(book,{})),{status:409});
});

test("a Remember command opens a local editor without an AI key or request; the composer sends only a one-time version",async t=>{
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement:{dataset:{deployment:"private",desktop:"true",phone:"true"}},createElement(){return {};}
  });
  const {load,vue}=await vueFixture(t);
  const {state}=await load("store.js");
  const {default:Panel}=await load("components/WorkspaceCopilot.js");
  const {default:Editor}=await load("components/StudyMemory.js");
  const requests=[];
  const book={owner:"local",revision:1,items:[{id:randomUUID(),courseId:"",kind:"goal",text:"study plan",share:true}]};
  t.mock.method(globalThis,"fetch",async(path,options)=>{
    const body=options.body && JSON.parse(options.body);
    requests.push({path,body});
    if (path.endsWith("/memory")) return Response.json(book);
    if (path.endsWith("/ask")) return Response.json({...answer,memoryUsed:!!body.memory});
    return Response.json({revision:body?body.revision+1:0,scope:"study",messages:body?.messages||[]});
  });
  state.integration.loading=false;
  const scope=vue.effectScope();
  t.after(()=>scope.stop());
  const ui=scope.run(()=>Panel.setup({visible:true},{emit(){}}));
  await new Promise(resolve=>setImmediate(resolve));
  ui.model.draft="记住，我每次复习 25 分钟";
  ui.submit();
  assert.equal(ui.memoryOpen.value,true);
  assert.equal(ui.initialMemory.value,"我每次复习 25 分钟");
  const editor=scope.run(()=>Editor.setup({book,initial:ui.initialMemory.value},{emit(){}}));
  assert.equal(editor.draft.value.share,false);
  assert.equal(requests.filter(r=>r.path.endsWith("/ask")).length,0);
  ui.backToChat();
  state.integration.deepseek.configured=true;
  ui.model.draft="Prepare";
  assert.equal(ui.useMemory.value,false);
  ui.useMemory.value=true;
  await ui.submit();
  const posted=requests.find(r=>r.path.endsWith("/ask")).body;
  assert.deepEqual(posted.memory,requestMemory(book));
  assert.ok(!JSON.stringify(posted).includes("study plan"));
  assert.equal(ui.useMemory.value,false);
  assert.equal(ui.model.messages.at(-1).memoryUsed,true);
});
