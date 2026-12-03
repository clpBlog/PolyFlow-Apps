import assert from "node:assert/strict";
import test from "node:test";
import { vueFixture } from "./vue-fixture.mjs";

const version = "a".repeat(64);
const id = "canvas-material-4-8";
const quiz = [{ question:"Why?", options:["A","B"], answerIndex:1, explanation:"B" }];
async function fixture(t, mode) {
  const dataset = { deployment:"private", desktop:String(mode!=="server"), phone:String(mode==="phone") };
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    documentElement: { dataset }, createElement: () => ({})
  });
  const {load,vue} = await vueFixture(t);
  const { state } = await load("store.js");
  state.integration.canvas.connectionId = "test";
  const { default: Modal } = await load("components/MaterialReaderModal.js");
  const scope = vue.effectScope();
  t.after(()=>scope.stop());
  const remote = {version, note:"Old", quiz, answers:[1], summary:{overview:"Summary"}, chat:[{question:"Q",answer:"A"}]};
  const calls = [];
  const conflict = () => Response.json({code:"STUDY_CONFLICT",message:"Updated"}, {status:409});
  t.mock.method(globalThis,"fetch",async(path, options) => {
    const url = new URL(path,"https://local.invalid");
    const action = url.pathname.split("/").pop();
    const body = options.body && JSON.parse(options.body);
    calls.push({action,body,params:url.searchParams});
    if (action==="inspect") return Response.json({id,canInlinePdf:true,pages:[{text:"Text"}],hasText:true,...remote});
    if (action==="study") return Response.json(remote);
    if (action==="ask") {
      remote.chat.push({question:body.question,answer:"Reply"});
      return Response.json({answer:"Reply",chat:remote.chat});
    }
    if (action==="note") {
      if (body.previous!==undefined && body.previous!==remote.note) return conflict();
      remote.note=body.note;
      return Response.json({ok:true});
    }
    if (action==="answers") {
      if (JSON.stringify(body.previousAnswers)!==JSON.stringify(remote.answers)) return conflict();
      remote.answers=body.answers;
      return Response.json({answers:remote.answers});
    }
    throw Error(path);
  });
  async function open() {
    const reader = scope.run(()=>Modal.setup({id}));
    await reader.load();
    return reader;
  }
  const reader = await open();
  return {state,remote,calls,open,reader,updated:()=>reader.studyUpdated({detail:{id}})};
}

for (const mode of ["phone","desktop"]) {
  test(mode+": reopen and sync learning progress with no AI or binary download", async t=>{
    const {reader,remote,updated,state,calls}=await fixture(t,mode);
    assert.equal(state.integration.deepseek.configured,false);
    assert.equal(reader.quizScore.value.correct,1);
    assert.equal(reader.chat.value[0].answer,"A");
    const doc=reader.doc.value;
    remote.answers=[null];
    remote.note="Synced";
    await updated();
    assert.equal(reader.noteText.value,"Synced");
    assert.equal(reader.doc.value,doc);
    assert.equal(reader.tab.value,"pdf");
    assert.equal(reader.quizScore.value.answered,0);
    assert.deepEqual(calls.map(c=>c.action),["inspect","study"]);
    assert.equal(calls[1].params.get("version"),version);
    await reader.chooseOption(0,1);
    assert.deepEqual(calls.at(-1).body,{id,language:"zh",version,quiz,previousAnswers:[null],answers:[1]});
    await reader.resetAnswers();
    assert.deepEqual(remote.answers,[null]);
    remote.answers=[1];
    await reader.chooseOption(0,0);
    assert.ok(reader.studyChanged.value);
    assert.deepEqual(remote.answers,[1],"user cannot overwrite newer answers");
  });
}

test("concurrent note edits show both versions, survive reopening and require user choice",async t=>{
  const {reader,updated,open,remote,calls}=await fixture(t,"phone");
  remote.note="Other version";
  reader.noteText.value="Draft";
  await updated();
  assert.equal(calls.length,1,"dirty input is not interrupted by incoming changes");
  await reader.loadStudy();
  assert.equal(reader.noteText.value,"Draft");
  assert.equal(reader.note.value.remote,"Other version");
  await reader.flushNote();
  assert.equal(remote.note,"Other version");
  const reopened=await open();
  assert.equal(reopened.noteText.value,"Draft");
  remote.note="Changed again";
  await reopened.resolveNote(true);
  assert.equal(remote.note,"Changed again");
  assert.equal(reopened.note.value.remote,"Changed again");
  assert.equal(reopened.noteText.value,"Draft");
  reopened.noteText.value="Merged";
  await reopened.resolveNote(true);
  assert.deepEqual(calls.at(-1).body,{id,note:"Merged",previous:"Changed again"});
  assert.equal(remote.note,"Merged");
  assert.equal(reopened.note.value.remote,null);
  reopened.noteText.value="Another draft";
  remote.note="Remote";
  await reopened.flushNote();
  await reopened.resolveNote(false);
  assert.equal(reopened.noteText.value,"Remote");
});

test("desktop sends questions explicitly with version and language, never sends notes",async t=>{
  const {reader,remote,state,calls}=await fixture(t,"desktop");
  state.integration.deepseek.configured=true;
  for(let i=0;i<8;i++) remote.chat.push({question:String(i),answer:"A"});
  reader.question.value="Explain";
  await reader.askMaterial();
  assert.deepEqual(calls.at(-1).body,{id,version,language:"zh",question:"Explain"});
  assert.equal(reader.chat.value.length,8);
  assert.equal(reader.chat.value.at(-1).answer,"Reply");
  assert.equal(reader.question.value,"");
});

test("web deployments do not use local study, answer or ask endpoints",async t=>{
  const {reader,updated,calls}=await fixture(t,"server");
  await updated();
  await reader.resetAnswers();
  await reader.chooseOption(0,0);
  reader.question.value="Test";
  await reader.askMaterial();
  reader.noteText.value="Note";
  await reader.flushNote();
  assert.deepEqual(calls.map(c=>c.action),["inspect","note"]);
  assert.deepEqual(calls.at(-1).body,{id,note:"Note"});
});
