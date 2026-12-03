import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

// Exercise the bundled sheet with a virtual clock and mock devices.
const start=(await readFile(new URL("../mobile/web/start.js",import.meta.url),"utf8"))
  .replace(/^import .*;$/gm,"").replace('await import("../src/main.js");',"");
const scope="a".repeat(64);
const tick=()=>new Promise(resolve=>setImmediate(resolve));
class Node {
  nodes=new Map();
  children=[];
  returnValue="";
  textContent="";
  querySelectorAll() { return []; }
  setAttribute() {}
  showModal() { this.open=true; }
  close(choice="") { this.open=false; this.returnValue=choice; this.onclose(); }
  remove() {}
  append(node) { this.children.push(node); }
  querySelector(selector) {
    if(!this.nodes.has(selector)) this.nodes.set(selector,new Node());
    return this.nodes.get(selector);
  }
}
function fixture(reply,requested) {
  const db=new Map(), calls=[];
  const window=new EventTarget(), body=new Node();
  const handlers={};
  let now=100000, poll;
  window.fetch=()=>assert.fail();
  window.PolyFlowAndroid={postMessage(s) {
    const {op,id}=JSON.parse(s);
    assert.equal(op,"scan");
    window.polyflowReply(id,"qr");
  }};
  const channel={async call(action,payload) {
    calls.push(action);
    if(action==="pair") { assert.equal(payload.study,requested); return {code:"123456"}; }
    if(action==="status") return {device:"device",state:"paired", ...reply};
    if(action==="mail") return {outlook:{},reader:{}};
    assert.equal(action,"stop");
  }, close() {}};
  const study={async sync(link,active,grant) {
    calls.push("study");
    assert.equal(link,channel);
    assert.equal(active(),true);
    assert.equal(grant.device,"device");
    assert.equal(grant.scope,scope);
    if(handlers.conflict) {
      const choice=await handlers.resolve({title:"Lecture"},"note","<phone note>","computer note");
      if(!choice) throw Error("STUDY_DEFER");
      assert.equal(choice,"pc");
      handlers.conflict=false;
      handlers.notify("course-id");
    }
    return 1;
  }};
  runInNewContext(start,{
    window,CustomEvent,Event,Date:{now:()=>now},
    document:{body,documentElement:{lang:"en"},createElement:()=>new Node()},
    setInterval:fn=>{poll=fn;},setTimeout:(fn,ms)=>{if(ms===1200) queueMicrotask(fn);},clearTimeout(){},
    indexedDB:{open:()=>{
      const request={result:{transaction:()=>{
        const tx={objectStore:()=>({
          get:key=>({result:db.get(key)}), put:(value,key)=>{db.set(key,value);return {};}
        })};
        queueMicrotask(()=>tx.oncomplete());
        return tx;
      }}};
      queueMicrotask(()=>request.onsuccess());
      return request;
    }},
    createChannel:()=>channel,createPairConsent:()=>({prepare(){},receive(){},release(){}}),
    createPlanner:()=>({sync:(_link,kind)=>calls.push(kind)}),
    createStudy:opts=>{Object.assign(handlers,opts);return study;},
    createMobileBackend:opts=>assert.equal(opts.study,study)
  });
  window.dispatchEvent(new Event("polyflow-pair-phone"));
  const sheet=body.children[0], el=name=>sheet.querySelector(name);
  assert.match(sheet.innerHTML, /id="with-study" aria-describedby="pair-study-hint">/);
  const checkbox=el("#with-study");
  assert.equal(checkbox.checked,false);
  checkbox.checked=requested;
  checkbox.onchange();
  if(requested) assert.match(el(".scan").textContent,/study records/);
  return {el,window,handlers,body,calls, advance:async ms=>{now+=ms; poll(); await tick();}};
}

test("study is optional, requires both approvals and a Canvas account on the computer",async()=>{
  for(const [requested,reply,hint] of [
    [false,{scope,study:true},/off/], [true,{scope},/1\.4\.0/],
    [true,{study:true,scope:""},/same Canvas/], [true,{scope,study:false},/not approved/]
  ]) {
    const {el,calls,advance}=fixture(reply,requested);
    await el(".scan").onclick();
    assert.equal(el("#with-study").checked,false);
    assert.match(el(".study-status").textContent,hint);
    await advance(15000);
    await el(".now").onclick();
    assert.ok(calls.includes("mail"));
    assert.ok(!calls.includes("study"));
  }
});

test("defer pauses only study until manual sync, then reader receives a change event",async()=>{
  const {el,handlers,window,body,calls,advance}=fixture({scope,study:true},true);
  const changes=[];
  window.addEventListener("polyflow-study-updated", e=>changes.push(e.detail.id));
  const studyCalls=()=>calls.filter(name=>name==="study").length;
  await el(".scan").onclick();
  handlers.conflict=true;
  await advance(5000);
  assert.equal(studyCalls(),1);
  await advance(10000);
  const dialog=body.children.at(-1);
  assert.ok(dialog.children.some(n=>n.textContent==="<phone note>"));
  assert.ok(dialog.children.some(n=>n.textContent==="computer note"));
  dialog.children.at(-1).onclick();
  await tick();
  assert.match(el(".study-status").textContent,/paused/);
  await advance(30000);
  assert.equal(studyCalls(),2);
  assert.equal(calls.at(-1),"tasks");
  await el(".now").onclick();
  body.children.at(-1).children.find(n=>n.textContent==="Keep computer version").onclick();
  await tick();
  assert.deepEqual(changes,["course-id"]);
  assert.match(el(".study-status").textContent,/1 shared/);
  await advance(15000);
  assert.equal(studyCalls(),4);
  el(".stop").onclick();
  await advance(15000);
  assert.equal(studyCalls(),4);
});
