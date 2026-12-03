import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync, privateDecrypt, createDecipheriv, createHash } from "node:crypto";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPhoneLink } from "../desktop/phone-link.mjs";
import { approvalDialog } from "../desktop/phone-approval.mjs";
import { phoneStore } from "../desktop/phone-store.mjs";
import nacl from "../desktop/vendor/nacl-fast.min.cjs";
import { createChannel } from "../mobile/web/pair.js";

// Resolve the same shared browser modules as mobile/build_assets.py.
const planner = (await readFile(new URL("../mobile/web/planner.js",import.meta.url),"utf8"))
  .replaceAll("../src/",new URL("../web/src/",import.meta.url).href);
const {createPlanner,merge}=await import("data:text/javascript;base64,"+Buffer.from(planner).toString("base64"));
const fixture={title:"Test",date:"2026-12-20",start:"13:00",end:"15:00",done:false};
const address="127.0.0.1";
async function setup(t,options={}) {
  const dataRoot=await mkdtemp(join(tmpdir(),"pf-pair-"));
  let url, requests=[],net=true;
  const link=createPhoneLink({dataRoot,interfaces:()=>net?[{address,netmask:"255.0.0.0"}]:[],
    qr:value=>(url=value,"image"),approvePhone:async()=>({}), ...options});
  t.after(async()=>{link.stop();await rm(dataRoot,{recursive:true,force:true});});
  assert.equal(link.info().state,"off");
  await assert.rejects(link.control({action:"start",address:"0.0.0.0"}));
  await link.control({action:"start",address});
  const base="http://"+new URL(url).host;
  async function exchange(_,body) {
    requests.push(body);
    const res=await fetch(base+"/exchange",{method:"POST",headers:{"X-PolyFlow":"1"},body});
    if(!res.ok) throw Error("HTTP "+res.status);
    return res.text();
  }
  function client(code=url){return createChannel(code,exchange,nacl);}
  const phone=client();
  async function pair(loginKey="",aiKey){
    const {code}=await phone.call("pair",{loginKey,aiKey});
    assert.equal(link.info().code,code);
    await link.control({action:"approve",code});
    return phone.call("status");
  }
  return {link,url,base,client,phone,pair,requests,exchange,dataRoot,unplug:()=>{net=false;}};
}

test("no HTTP workspace, no data before local approval, no replay, no access after disconnect",async t=>{
  const s=await setup(t);
  assert.equal((await fetch(s.base+"/api/desktop/canvas")).status,403);
  const bad=s.client(s.url.slice(0,-2)+(s.url.endsWith("AB")?"CD":"AB"));
  await assert.rejects(bad.call("pair",{loginKey:""}),/DENIED/);
  const {code}=await s.phone.call("pair",{loginKey:""});
  assert.equal(s.link.info().qr,undefined);
  await assert.rejects(s.phone.call("mail"),/DENIED/);
  await assert.rejects(s.link.control({action:"approve",code:"bad"}));
  await s.link.control({action:"approve",code});
  await assert.rejects(s.exchange(null,s.requests.at(-1)),/403/);
  await assert.rejects(s.client().call("status"),/403/);
  await assert.rejects(s.phone.call("credentials"),/DENIED/);
  assert.equal((await s.phone.call("status")).login,"");
  s.unplug();
  assert.equal(s.link.info().state,"off");
  await assert.rejects(s.phone.call("status"));
});

test("optional single-use sign-in requires extra consent, and is encrypted to native key",async t=>{
  const {publicKey,privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
  const loginKey=publicKey.export({type:"spki",format:"der"}).toString("base64");
  const fixture={netid:"test", password:randomBytes(32).toString("hex")};
  let count=0, response=1;
  const approvePhone=approvalDialog({showMessageBox:async()=>({response})},()=>null,{
    status:async()=>({credentialsSaved:true}),recall:async()=>{count++;return fixture;}
  });
  assert.deepEqual(await approvePhone({loginKey},()=>true),{login:"",ai:""});
  assert.equal(count,0);
  response=2;
  const s=await setup(t,{approvePhone});
  const data=Buffer.from((await s.pair(loginKey)).login,"base64");
  const key=privateDecrypt({key:privateKey,oaepHash:"sha256"},data.subarray(0,256));
  const cipher=createDecipheriv("aes-256-gcm",key,data.subarray(256,268));
  cipher.setAuthTag(data.subarray(-16));
  const plain=Buffer.concat([cipher.update(data.subarray(268,-16)),cipher.final()]);
  assert.deepEqual(JSON.parse(plain),fixture);
  assert.equal((await s.phone.call("status")).login,"");
  assert.equal(count,1);
  assert(!JSON.stringify(s.link.info()).includes(fixture.password));
});

test("enforced device/account binding and chunked authenticated mail transfer",async t=>{
  const snapshot={reader:{mails:[{title:"课程",body:"邮箱".repeat(100000)}]}};
  const s=await setup(t,{mailSnapshot:async()=>snapshot});
  const store=phoneStore(s.dataRoot);
  await store.device();
  const scope=createHash("sha256").update("https://canvas.polyu.edu.hk/1").digest("hex");
  await writeFile(join(s.dataRoot,"private","browser-canvas.json"),JSON.stringify({sourceAccountKey:scope}));
  await assert.rejects(s.client().call("pair",{loginKey:"",owner:"2"}),/ACCOUNT/);
  await assert.rejects(s.client().call("pair",{loginKey:"",device:"unknown"}),/DEVICE/);
  assert.equal((await s.pair()).scope, scope);
  assert.deepEqual(await s.phone.call("mail"),snapshot);
});

test("timer-free offline entries merge, conflicts preserve both until choice and stale writes fail",async t=>{
  const s=await setup(t);
  const store=phoneStore(s.dataRoot);
  const db=new Map();
  let resolve=()=>{throw Error("defer");};
  const p=createPlanner({read:async(k,f)=>structuredClone(db.get(k)||f),
    write:async(k,v)=>db.set(k,v),notify(){},resolve:(...x)=>resolve(...x)});
  const {done,...draft}=fixture;
  const path="/api/personal-schedule", headers=new Headers();
  const {items:[mine]}=await p.request(path,"POST",draft,headers);
  const other={id:"a".repeat(32),...fixture};
  const plan=(revision,item)=>store.plan({kind:"schedule",revision,changes:[{id:other.id,item}]},()=>true);
  await plan(0,other);
  await s.pair();
  const sync=()=>p.sync(s.phone,"schedule");
  await sync();
  assert.equal(db.get("schedule").items.length,2);
  await plan(2,{...other,title:"Desktop edit"});
  await p.request(path+"/"+other.id,"DELETE",null,headers);
  await assert.rejects(sync(),/defer/);
  assert.equal(db.get("schedule").items.length,1);
  resolve=()=> "phone";
  await sync();
  assert.deepEqual((await store.plan({kind:"schedule"})).items.map(i=>i.id),[mine.id]);
  await assert.rejects(plan(1,other),/CONFLICT/);
  const result=await merge([other],[{...other,title:"Update"}],[],()=>"pc");
  assert.deepEqual(result,{changes:[],items:[]});
  await p.request("/api/personal-tasks","POST",{title:"todo"},headers);
  await p.sync(s.phone,"tasks");
  assert.equal((await store.plan({kind:"tasks"})).tasks[0].title,"todo");
});

function recipient() {
  const {publicKey,privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
  const raw=type=>publicKey.export({type,format:"der"}).toString("base64");
  function open(box,purpose) {
    const bytes=Buffer.from(box,"base64");
    const key=privateDecrypt({key:privateKey,oaepHash:"sha256"},bytes.subarray(0,256));
    const cipher=createDecipheriv("aes-256-gcm",key,bytes.subarray(256,268));
    if (purpose) cipher.setAAD(Buffer.from(purpose));
    cipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(268,-16)),cipher.final()]));
  }
  return {raw,open};
}
const purpose="polyflow.deepseek.v1";
function approvalFixture() {
  const state={secret:randomBytes(32).toString("hex"),response:2,hasAi:true,hasSchool:true,
    checks:[],reads:[],errors:[],active:true};
  const confirm=approvalDialog({
    showMessageBox:async (_,message)=>{state.message=message;return {response:state.response};},
    showErrorBox:(_,s)=>state.errors.push(s)
  },()=>null,{
    status:async()=>{state.checks.push("school");return {credentialsSaved:state.hasSchool};},
    recall:async()=>{state.reads.push("school");return {netid:"test",password:"demo"};}
  },{
    hasAiKey:async()=>{state.checks.push("ai");return state.hasAi;},
    readAiKey:async()=>{
      state.reads.push("ai");
      if(state.abort) state.active=false;
      if(state.locked) throw Error(state.secret);
      return state.secret;
    }
  });
  return {state,confirm,ask:options=>confirm(options,()=>state.active)};
}

test("an AI request needs an affirmative native choice before unlocking the saved key",async ()=>{
  const {state,ask}=approvalFixture(), ai=recipient(), aiKey=ai.raw("pkcs1");
  const none={login:"",ai:""};
  state.response=1;
  assert.deepEqual(await ask({}),none);
  assert.deepEqual(state.checks,[]);
  assert.deepEqual(await ask({aiKey}),none);
  assert.equal(state.message.defaultId,0);
  assert.equal(state.message.buttons[2],"同步并发送密钥");
  state.response=0;
  assert.equal(await ask({aiKey}),null);
  state.response=2;
  state.hasAi=false;
  assert.equal(await ask({aiKey}),null);
  assert.deepEqual(state.reads,[]);
  state.hasAi=true;
  const result=await ask({aiKey});
  assert.equal(result.login,"");
  assert.deepEqual(ai.open(result.ai,purpose),{apiKey:state.secret});
  assert.throws(()=>ai.open(result.ai));
  assert.deepEqual(state.reads,["ai"]);
  assert.ok(!JSON.stringify(state.message).includes(state.secret));
  state.locked=true;
  assert.deepEqual(await ask({aiKey}),none);
  assert.equal(state.errors.length,1);
  assert.ok(!state.errors[0].includes(state.secret));
  state.locked=false;
  state.abort=true;
  assert.equal(await ask({aiKey}),null);
});

test("school and AI share one approval but use independent recipients and a single delivery",async t=>{
  const {state,confirm}=approvalFixture();
  const s=await setup(t,{approvePhone:confirm}), school=recipient(), ai=recipient();
  const loginKey=school.raw("spki"), aiKey=ai.raw("spki");
  for (const invalid of [false, "invalid", school.raw("pkcs1")])
    await assert.rejects(s.client().call("pair",{loginKey,aiKey:invalid}),/DENIED/);
  assert.deepEqual(state.reads,[]);
  const result=await s.pair(loginKey,aiKey);
  assert.equal(state.message.buttons[2],"同步并发送两项");
  assert.deepEqual(school.open(result.login),{netid:"test",password:"demo"});
  assert.deepEqual(ai.open(result.ai,purpose),{apiKey:state.secret});
  assert.throws(()=>school.open(result.ai,purpose));
  assert.ok(!JSON.stringify(s.link.info()).includes(result.ai));
  assert.ok(!JSON.stringify(result).includes(state.secret));
  const again=await s.phone.call("status");
  assert.equal(again.login,""); assert.equal(again.ai,"");
  await assert.rejects(s.phone.call("aiKey",{aiKey}),/DENIED/);
  assert.deepEqual(state.reads,["school","ai"]);
});

test("a changed desktop account discards any pending sealed keys",async t=>{
  const {confirm}=approvalFixture(), aiKey=recipient().raw("spki");
  const s=await setup(t,{approvePhone:confirm});
  const {code}=await s.phone.call("pair",{loginKey:"",aiKey});
  await s.link.control({action:"approve",code});
  const cache=join(s.dataRoot,"private","browser-canvas.json");
  await writeFile(cache,JSON.stringify({sourceAccountKey:"changed"}));
  await assert.rejects(s.phone.call("status"),/ACCOUNT/);
  await rm(cache);
  assert.equal((await s.phone.call("status")).ai,"");
});

test("undelivered credentials expire independently of plan synchronization",async t=>{
  const {confirm}=approvalFixture(), aiKey=recipient().raw("spki");
  const s=await setup(t,{approvePhone:confirm});
  const {code}=await s.phone.call("pair",{loginKey:"",aiKey});
  await s.link.control({action:"approve",code});
  const now=Date.now;
  t.mock.method(Date,"now",()=>now()+61000);
  const status=await s.phone.call("status");
  assert.equal(status.state,"paired"); assert.equal(status.ai,"");
});

const studyScript=(await readFile(new URL("../mobile/web/study.js",import.meta.url),"utf8"))
  .replaceAll("../src/",new URL("../web/src/",import.meta.url).href);
const {createStudy, documentVersion}=await import("data:text/javascript;base64,"+Buffer.from(studyScript).toString("base64"));
const owner="7", id="canvas-material-1-4", key="material:"+owner+":"+id;
const scope=createHash("sha256").update("https://canvas.polyu.edu.hk/"+owner).digest("hex");

async function studyPair(t,request,allow) {
  const changed=[], received=[];
  const approvePhone=approvalDialog({showMessageBox:async(_,options)=>{
    assert.equal(!!options.checkboxLabel,request);
    return {response:1,checkboxChecked:allow};
  }},()=>null);
  const s=await setup(t,{approvePhone,studyChanged:item=>changed.push(item)});
  const device=await phoneStore(s.dataRoot).device();
  const data={materials:[{id,locked:false,source:"https://example.invalid/class"}]};
  const snapshot=()=>writeFile(join(s.dataRoot,"private","browser-canvas.json"),JSON.stringify({sourceAccountKey:scope,data}));
  await snapshot();
  const {code}=await s.phone.call("pair",{loginKey:"",study:request,owner});
  await s.link.control({action:"approve",code});
  const info=await s.phone.call("status",{owner});
  assert.equal(info.study,request && allow);
  const db=new Map([["canvas",structuredClone(data)],["paired-owner",scope],["device",device],["canvas-owner",owner]]);
  let decide=()=>"defer";
  const phone=createStudy({read:async(k,v)=>structuredClone(db.get(k)??v),
    write:async(k,v)=>db.set(k,structuredClone(v)),notify:item=>received.push(item),resolve:(...args)=>decide(...args)});
  const sync=()=>phone.sync(s.phone,()=>true,info);
  const pc=(op,fields={})=>s.phone.call("study",{op,id,owner,...fields});
  return {pc,phone,db,changed,received,data,snapshot,sync,choose:fn=>{decide=fn;}};
}

test("study requires both approvals, matching accounts and unlocked, refreshed lists",async t=>{
  for(const [asked,allowed] of [[false,true],[true,false]]) {
    const {pc}=await studyPair(t,asked,allowed);
    await assert.rejects(pc("list"),/DENIED/);
  }
  const {pc,db,data,sync,snapshot}=await studyPair(t,true,true);
  for(const owner of ["","8"]) await assert.rejects(pc("get",{owner}),/ACCOUNT/);
  db.set("canvas-owner","8");
  await assert.rejects(sync(),/ACCOUNT/);
  db.set("canvas-owner",owner);
  db.get("canvas").materials[0].locked=true;
  assert.equal(await sync(),0);
  delete data.materials[0].locked;
  await snapshot();
  assert.deepEqual((await pc("list")).revisions,{});
  await assert.rejects(pc("get"),/DENIED/);
});

test("study migrates legacy notes and AI, merges quiz progress and chunked chats, resolves competing edits",async t=>{
  const {db,pc,sync,phone,received,changed,choose}=await studyPair(t,true,true);
  const summary={overview:"A",keyPoints:["B"],examTips:[]};
  const quiz=[{question:"Q",options:["A","B"],answerIndex:0,explanation:"E"}];
  const entry={bytes:Buffer.from("PRIVATE_FILE"),doc:{},results:{zh:{summary,quiz}}};
  db.set(key,entry);
  db.set("note:"+key,"old note");
  const prefix=await documentVersion(entry)+".zh.";
  assert.equal(await sync(),1);
  let saved=await pc("get");
  assert.equal(saved.fields.note,"old note");
  assert.deepEqual(saved.fields[prefix+"summary"],summary);
  assert.deepEqual(saved.fields[prefix+"quiz"],{quiz,answers:[null]});
  assert.equal(changed.length,3);
  assert(!JSON.stringify(saved).includes("PRIVATE_FILE"));
  const chat=Array(8).fill({question:"问".repeat(1500),answer:"答".repeat(8000)});
  await pc("put",{revision:saved.revision,field:prefix+"chat",value:chat});
  await phone.update(key,()=>({[prefix+"quiz"]:{quiz,answers:[1]}}));
  await sync();
  saved=await pc("get");
  assert.deepEqual(saved.fields[prefix+"quiz"].answers,[1]);
  assert.deepEqual((await phone.get(key))[prefix+"chat"],chat);
  assert(received.includes(id));
  await phone.update(key,()=>({note:"offline"}));
  await pc("put",{revision:saved.revision,field:"note",value:"computer"});
  await assert.rejects(sync(),/STUDY_DEFER/);
  assert.equal((await phone.get(key)).note,"offline");
  assert.equal((await pc("get")).fields.note,"computer");
  choose(()=> "phone");
  await sync();
  assert.equal((await pc("get")).fields.note,"offline");
  await phone.update(key,()=>({note:""}));
  await sync();
  assert.equal((await pc("get")).fields.note,"");
  const writes=changed.length;
  await sync();
  assert.equal(changed.length,writes);
});
