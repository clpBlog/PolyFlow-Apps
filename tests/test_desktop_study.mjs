import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { materialCacheHash, studyStore, studyVersion } from "../desktop/study-store.mjs";
import { writePrivateJson } from "../server/private-json.mjs";
import { createMaterialViewer } from "../server/material-viewer.mjs";

const scope = "a".repeat(64), other = "b".repeat(64), id = "canvas-material-1-2";
const canvas = "https://canvas.polyu.edu.hk";
const record = {id, locked:false, courseId:"1", live:true, moduleId:"3", source:canvas+"/courses/1/modules/items/2"};
const questions = [{question:"Choose", options:["Yes","No"], answerIndex:0, explanation:"Answer"}];
const summary = {overview:"Overview", keyPoints:["Point"], examTips:["Tip"]};
const conflict = {status:409, code:"STUDY_CONFLICT"};

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),"polyflow-study-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const state = { scope, bytes:"lecture body", calls:0, items:[record], ai:[] };
  async function snapshot(changes={}) {
    await writePrivateJson(join(dir,"browser-canvas.json"), {
      sourceAccountKey:state.scope, data:{materials:state.items}, ...changes
    });
  }
  await snapshot();
  const desktop = {
    fetchMaterial() {
      state.calls++;
      return {binary:Buffer.from(state.bytes),meta:{filename:"lecture.txt"}};
    },
    async parseMaterial({bytes}) {return {format:"text",text:bytes.toString()};}
  };
  const viewer = createMaterialViewer({
    directory:dir, privateMode:true, desktop, canvasBaseUrl:canvas,
    async complete(messages, options) {
      state.ai.push(messages);
      if (state.beforeReply) await state.beforeReply();
      if (options.task === "material-ask") return "Answer";
      return {choices:[{finish_reason:"stop",message:{content:JSON.stringify(
        options.task === "material-quiz" ? {questions} : summary
      )}}]};
    }
  });
  const store = studyStore(dir);
  const phone = (op, args={}, account=scope, active=()=>true) => store.sync({op,id,...args},account,active);
  const api = async (action, input={}) => {
    const path="/api/materials/"+action;
    const method=["inspect","study"].includes(action) ? "GET" : ["note","answers"].includes(action) ? "PUT" : "POST";
    const query = method==="GET" ? "?"+new URLSearchParams({id,...input}) : "";
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({id,...input}))]),{method,url:path+query});
    const res = Object.assign(new EventEmitter(), {
      writeHead(code) { assert.equal(code,200); },
      end(value) { this.reply = JSON.parse(value); }
    });
    await viewer.handle(req,res,path,{readSnapshot:()=>({materialScope:state.scope,materials:state.items})});
    return res.reply;
  };
  return {dir,viewer,state,snapshot,phone,api};
}

test("paired access migrates only eligible legacy records and they survive file eviction and account switches",async t=>{
  const {dir,state,api,phone,snapshot,viewer}=await fixture(t);
  const key=materialCacheHash(scope,id);
  const blob=materialCacheHash(key,record.source);
  const version=studyVersion("old lecture");
  await writePrivateJson(join(dir,"material-notes.json"),{[key]:{text:"Legacy note"}});
  await writePrivateJson(join(viewer.cacheDir,blob+".json"),{
    hasBinary:true, text:"old lecture", summaries:{en:summary}, quizzes:{en:questions}, summary, quiz:questions
  });
  await writeFile(join(viewer.cacheDir,blob+".bin"),"old lecture");
  const empty="canvas-material-1-4", locked="canvas-material-1-5";
  state.items.push({...record,id:empty},{...record,id:locked,locked:true});
  await snapshot();
  assert.deepEqual(await phone("list"),{revisions:{[id]:1,[empty]:0}});
  const stored = await phone("get");
  assert.deepEqual(stored.fields,{
    note:"Legacy note", [version+".en.summary"]:summary, [version+".en.quiz"]:{quiz:questions,answers:[null]}
  });
  assert.doesNotMatch(JSON.stringify(stored),/lecture|poly[u]|modules\/items/);
  if (process.platform !== "win32") assert.equal((await stat(join(dir,"material-study",key+".json"))).mode & 0o077,0);
  await rm(viewer.cacheDir,{recursive:true});
  assert.deepEqual((await api("study",{version,lang:"en"})).summary,summary);
  assert.equal((await api("study",{version})).summary,null);
  assert.equal((await api("study")).note,"Legacy note");
  assert.equal(state.calls,0);
  assert.equal(await phone("check"),null);
  assert.equal(await phone("check",{id:undefined}),null);
  await assert.rejects(phone("check",{id:locked}),/^Error: DENIED$/);
  state.scope=other;
  await snapshot();
  await assert.rejects(phone("check"),/^Error: ACCOUNT$/);
  await assert.rejects(phone("get"),/^Error: ACCOUNT$/);
  assert.deepEqual(await phone("get",{},other),{revision:0,fields:{}});
  assert.equal((await api("study")).note,"");
  await assert.rejects(phone("get",{id:locked},other),/^Error: DENIED$/);
  await snapshot({hideCached:true});
  await assert.rejects(phone("list",{},other),/^Error: ACCOUNT$/);
});

test("desktop and phone edits are serialized and stale writes, invalid values and revoked requests fail closed",async t=>{
  const {api,phone}=await fixture(t);
  assert.deepEqual(await phone("list"),{revisions:{[id]:0}});
  const put={field:"note",revision:0,value:"Phone"};
  const results=await Promise.allSettled([phone("put",put),api("note",{previous:"",note:"Laptop"})]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.deepEqual(await phone("list"),{revisions:{[id]:1}});
  await assert.rejects(phone("put",put),/^Error: CONFLICT$/);
  await assert.rejects(api("note",{previous:"",note:"Outdated"}),conflict);
  for (const args of [{id:"../file"},{value:null},{field:"source"},{field:"__proto__"},{revision:1.2}]) {
    await assert.rejects(phone("put",{...put,revision:1,...args}),/^Error: DENIED$/);
  }
  let valid=true;
  await assert.rejects(phone("put",{...put,revision:1,value:"revoked"},scope,()=>{
    const live=valid;valid=false;return live;
  }),/^Error: DENIED$/);
  assert.equal((await phone("get")).revision,1);
  await api("note",{note:""});
  assert.deepEqual((await phone("get")).fields,{note:""});
});

test("AI answers and quizzes are scoped to file and language, with guarded edits and bounded Q&A",async t=>{
  const {api,state,phone}=await fixture(t);
  state.bytes="https://example.invalid/upload password=example " + "Lecture ".repeat(5000);
  const {version}=await api("inspect");
  assert.equal(version,studyVersion(state.bytes));
  await api("note",{note:"personal-only"});
  const result=await api("quiz",{version});
  assert.deepEqual(result,{quiz:questions,answers:[null]});
  const answers={version,quiz:questions,previousAnswers:[null],answers:[1]};
  assert.deepEqual(await api("answers",answers),{answers:[1]});
  assert.deepEqual(await api("answers",answers),{answers:[1]});
  await assert.rejects(api("answers",{...answers,answers:[0]}),conflict);
  await assert.rejects(api("answers",{...answers,quiz:[]}),conflict);
  await assert.rejects(api("quiz",{version,regenerate:true,previousAnswers:[null]}),conflict);
  await assert.rejects(api("answers",{...answers,previousAnswers:[1],answers:[2]}),{status:400});
  assert.deepEqual(await api("summarize",{version}),{summary});
  assert.deepEqual((await api("inspect")).answers,[1]);
  assert.equal((await api("inspect",{lang:"en"})).summary,null);
  for(let i=0;i<9;i++) await api("ask",{version,question:"Question "+i+" apiKey=unused token=private-token"});
  const chat=(await api("inspect")).chat;
  assert.equal(chat.length,8);
  assert.match(chat[0].question,/Question 1 /);
  const last=JSON.parse(state.ai.at(-1).at(-1).content);
  assert.deepEqual(Object.keys(last),["excerpt","question"]);
  assert.ok(last.excerpt.length<=26000);
  assert.doesNotMatch(JSON.stringify(last),/example.invalid|password=|private-token|personal-only|Question 7/);
  const before=await phone("get");
  state.beforeReply=()=>phone("put",{field:version+".zh.quiz",revision:before.revision,value:{quiz:questions,answers:[0]}});
  await assert.rejects(api("quiz",{version,regenerate:true,previousAnswers:[1]}),conflict);
  state.bytes="version two";
  const newer=await api("inspect",{refresh:"1"});
  assert.notEqual(newer.version,version);
  assert.equal(newer.note,"personal-only");
  assert.equal(newer.quiz,null);
  assert.deepEqual(newer.chat,[]);
  await assert.rejects(api("answers",answers),conflict);
  await assert.rejects(api("ask",{version,question:"Old?"}),conflict);
  assert.deepEqual((await api("study",{version})).answers,[0]);
});
