import assert from "node:assert/strict";
import { cp, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { vueFixture } from "./vue-fixture.mjs";

async function fixture(t) {
  const { root } = await vueFixture(t);
  const target = join(root, "mobile");
  await mkdir(target);
  for (const path of ["mobile/web/materials.js", "mobile/web/ai.js", "mobile/web/study.js", "desktop/parse-doc.mjs"]) {
    await cp(new URL("../"+path, import.meta.url), join(target, path.split("/").pop()));
  }
  const { createMaterials } = await import(pathToFileURL(join(target, "materials.js")));
  const records = Array.from({length:31}, (_,i)=>({
    id:"canvas-material-1-"+(i+1), moduleId:"2", courseId:"1", title:"Lecture",
    source:"https://canvas.polyu.edu.hk/courses/1/modules/items/"+(i+1)
  }));
  const db = new Map([["canvas-owner","6"], ["canvas",{materials:records}]]);
  const state = {
    item: {type:"File",content_id:"3"},
    file: {id:"3",url:"https://canvas.polyu.edu.hk/files/3/download?verifier=PRIVATE",filename:"../Study.txt"},
    bytes: Buffer.from("https://example.invalid/PRIVATE\n"+"A".repeat(275000)),
    calls: [], saved: [], posts: []
  };
  const request = createMaterials({
    read:async (k,v)=>structuredClone(db.get(k) ?? v),
    write:async (k,v)=>{ db.set(k,structuredClone(v)); },
    checkedLoad:async fn=>{
      if (state.offline) throw Error("NETWORK");
      const result=await fn();
      if (state.changed) throw Error("ACCOUNT_CHANGED");
      return result;
    },
    page:async path=>{
      const id=path.match(/items\/(\d+)\?include\[\]=content_details$/)?.[1];
      if (id) return {json:{id,...state.item}};
      assert.equal(path,"/api/v1/courses/1/files/3");
      return {json:state.file};
    },
    native:async (op,arg)=>{
      state.calls.push(op);
      if(state.error) throw Error(state.error);
      if (op==="materialSave") { state.saved.push(JSON.parse(arg)); return ""; }
      let offset=0;
      if(op==="materialMore") offset=Number(arg);
      else {
        assert.equal(op,"material");
        assert.deepEqual(JSON.parse(arg),{courseId:"1",fileId:"3",url:state.file.url || "/courses/1/files/3/download?download_frd=1"});
      }
      return JSON.stringify({total:state.bytes.length,
        bytes:state.bytes.subarray(offset,offset+256*1024).toString("base64")});
    },
    complete:async messages=>{ state.posts.push(messages); return state.reply; }
  });
  function call(action="inspect",body={},method="GET",i=0,refresh=false) {
    const id=records[i].id;
    return request(new URL("https://local.invalid/api/materials/"+action+"?id="+id+(refresh?"&refresh=1":"")),
      method,{id,...body});
  }
  return {call,db,state,records};
}

test("phone reads and exports chunked files offline without caching signed URLs",async t=>{
  const {call,state,db}=await fixture(t);
  const first=await call();
  assert.equal(first.format,"text");
  assert.equal(first.hasText,true);
  assert.equal(first.cached,false);
  assert.deepEqual(state.calls,["material","materialMore"]);
  assert.ok(!JSON.stringify(db.get("material:6:canvas-material-1-1").doc).includes("verifier="));
  state.offline=true;
  await call("note",{note:"private note"},"PUT");
  const second=await call();
  assert.equal(second.cached,true);
  assert.equal(second.note,"private note");
  await call("save",{},"POST");
  assert.deepEqual(state.saved.map(s=>s.offset),[0,256*1024]);
  assert.equal(state.saved[0].name,"_Study.txt");
  assert.equal(state.saved[0].mime,"text/plain");
  assert.deepEqual(Buffer.concat(state.saved.map(s=>Buffer.from(s.bytes,"base64"))),state.bytes);
  state.error="CANCELLED";
  assert.deepEqual(await call("save",{},"POST"),{cancelled:true});
});

test("phone checks module access, file metadata, owners and download errors",async t=>{
  const {call,state,db,records}=await fixture(t);
  state.item.content_details={locked_for_user:true};
  await assert.rejects(call(),{status:403});
  delete state.item.content_details;
  state.file.id="7";
  await assert.rejects(call(),{code:"MATERIAL_METADATA"});
  state.file.id="3";
  state.file.size=20*1024*1024+1;
  await assert.rejects(call(),{status:413});
  assert.equal(state.calls.length,0);
  delete state.file.size;
  state.error="LOGIN_REQUIRED";
  await assert.rejects(call(),{code:"CANVAS_BROWSER_LOGIN_REQUIRED"});
  state.error="NETWORK";
  await assert.rejects(call(),{status:503});
  state.error=null;
  state.changed=true;
  await assert.rejects(call());
  assert.equal(db.get("material-index"),undefined);
  state.changed=false;
  await call();
  records[0].locked=true;
  await assert.rejects(call(),{status:403});
  await assert.rejects(call("save",{},"POST"),{status:403});
});

test("phone material AI needs explicit requests and excludes notes and URLs",async t=>{
  const {call,state}=await fixture(t);
  await call();
  await call("note",{note:"PRIVATE note"},"PUT");
  assert.equal(state.posts.length,0);
  state.reply=JSON.stringify({overview:"example",keyPoints:["key"],examTips:[]});
  const post=(action,body={})=>call(action,body,"POST");
  assert.equal((await post("summarize")).summary.overview,"example");
  await post("summarize");
  assert.equal(state.posts.length,1);
  state.reply="answer";
  assert.equal((await post("ask",{question:"Explain https://example.invalid/PRIVATE"})).answer,"answer");
  state.reply=JSON.stringify({questions:[]});
  await assert.rejects(post("quiz"),{code:"INVALID_AI"});
  state.reply=JSON.stringify({questions:Array(5).fill({question:"Q",options:["a","b"],answerIndex:0,explanation:"E"})});
  assert.equal((await post("quiz")).quiz.length,5);
  assert.ok(!JSON.stringify(state.posts).includes("PRIVATE"));
  for(const messages of state.posts) assert.ok(JSON.parse(messages[1].content).excerpt.length<=26000);
  const view=await call();
  assert.equal(view.quiz.length,5);
  assert.equal(view.chat[0].answer,"answer");
  const answers=[1,0,null,null,null];
  const edit={version:view.version,quiz:view.quiz,previousAnswers:view.answers,answers};
  await call("answers",edit,"PUT");
  await assert.rejects(call("answers",{...edit,answers:view.answers},"PUT"),{code:"STUDY_CONFLICT"});
  const calls=state.posts.length;
  assert.deepEqual((await call()).answers,answers);
  assert.equal((await call("study",{version:view.version})).chat[0].answer,"answer");
  assert.equal(state.posts.length,calls);
  state.bytes=Buffer.from("updated");
  assert.equal((await call("inspect",{},"GET",0,true)).summary,null);
});

test("old preview eviction leaves notes intact",async t=>{
  const {call,state,db}=await fixture(t);
  state.bytes=Buffer.from("short");
  await call("note",{note:"my notes"},"PUT");
  for(let i=0;i<31;i++) await call("inspect",{},"GET",i);
  assert.equal(db.get("material-index").length,30);
  const reloaded=await call();
  assert.equal(reloaded.cached,false);
  assert.equal(reloaded.note,"my notes");
});

test("only a verified, unlocked course file can use the standard download path",async t=>{
  const {call,state}=await fixture(t);
  delete state.file.url;
  state.item.mastery_path={locked:true};
  await assert.rejects(call(),{code:"MATERIAL_LOCKED"});
  delete state.item.mastery_path;
  state.file.locked_for_user=true;
  await assert.rejects(call(),{code:"MATERIAL_LOCKED"});
  assert.deepEqual(state.calls,[]);
  state.file.locked_for_user=false;
  assert.equal((await call()).hasText,true);
});

test("redirect failures preserve the last offline copy; actual permission denials invalidate it",async t=>{
  const {call,state,db}=await fixture(t);
  await call();
  await call("note",{note:"my notes"},"PUT");
  for(const code of ["FILE_LINK_EXPIRED","FILE_ROUTE","FILE_REDIRECT","FILE_RESPONSE"]){
    state.error=code;
    await assert.rejects(call("inspect",{},"GET",0,true),{status:502,code});
    assert.equal((await call()).cached,true);
  }
  state.error="bad message with "+state.file.url;
  await assert.rejects(call("inspect",{},"GET",0,true),e=>e.code==="FILE_RESPONSE"&&!e.message.includes("PRIVATE"));
  state.error="DENIED";
  await assert.rejects(call("inspect",{},"GET",0,true),{status:403,code:"MATERIAL_DENIED"});
  assert.equal(db.get("material:6:canvas-material-1-1"),null);
  assert.equal(db.get("study:material:6:canvas-material-1-1").fields.note,"my notes");
});
