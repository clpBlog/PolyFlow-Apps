import assert from "node:assert/strict";
import test from "node:test";
import { createPairConsent } from "../mobile/web/pair.js";

// Opaque synthetic strings. These tests exercise the UI, not native storage.
const key = n => Buffer.alloc(270,n).toString("base64");
const sealed = n => Buffer.alloc(300,n).toString("base64");
function pair({wantLogin=false,wantAI=false}={}) {
  const calls=[], results={}, flags={current:true};
  const command=async(op,data)=>{
    calls.push([op,data]);
    if(flags[op]) throw Error(flags[op]);
    if(op==="loginKey") return key(1);
    if(op==="aiImportKey") return key(2);
    if(op==="aiImport" && flags.onImport) flags.onImport();
  };
  const consent=createPairConsent({wantLogin,wantAI,
    native:command, login:sealed=>command("school",sealed),
    refresh:()=>calls.push(["refresh"]), isCurrent:()=>flags.current,
    report:(field,state)=>results[field]=state
  });
  return {consent,calls,results,flags,ops:()=>calls.map(([op])=>op)};
}

test("data pairing has no implicit opt-in and ignores all unrequested envelopes", async()=>{
  for (const [wantLogin,wantAI] of [[false,false],[true,false],[false,true],[true,true]]) {
    const {consent,calls,ops,results}=pair({wantLogin,wantAI});
    assert.deepEqual(await consent.prepare(), {loginKey:wantLogin?key(1):"",aiKey:wantAI?key(2):""});
    const response={ai:sealed(3),login:sealed(4)};
    await consent.receive(response);
    assert.deepEqual(response,{ai:"",login:""});
    await consent.receive({ai:sealed(5),login:sealed(6)});
    await consent.release();
    assert.deepEqual(ops(),[
      ...(wantLogin?["loginKey"]:[]), ...(wantAI?["aiImportKey","aiImport","refresh"]:[]),
      ...(wantLogin?["school"]:[]), "forgetPairKeys"
    ]);
    if(wantLogin) assert.equal(calls.find(c=>c[0]==="school")[1],sealed(4));
    if(wantAI) assert.equal(calls.find(c=>c[0]==="aiImport")[1],sealed(3));
    assert.equal(results.loginKey,wantLogin?"done":undefined);
    assert.equal(results.aiKey,wantAI?"done":undefined);
  }
});

test("missing, declined, invalid and cancelled transfers leave independent options available", async()=>{
  for(const [ai,result] of [[undefined,"upgrade"],["","missing"],["plaintext","failed"],[sealed(1),"cancel"]]) {
    const {consent,flags,results,ops}=pair({wantAI:true,wantLogin:true});
    flags.aiImport="CANCELLED";
    await consent.prepare();
    await consent.receive({login:sealed(2),...(ai===undefined?{}:{ai})});
    assert.equal(results.aiKey,result);
    assert.equal(results.loginKey,"done");
    assert.equal(ops().includes("aiImport"),result==="cancel");
    assert.equal(ops().includes("refresh"),false);
  }
  const {consent,flags,results}=pair({wantLogin:true,wantAI:true});
  flags.loginKey="NETWORK";
  assert.equal((await consent.prepare()).loginKey,"");
  await consent.receive({ai:sealed(1)});
  assert.equal(results.aiKey,"done");
  assert.equal(results.loginKey,"prepare");
});

test("disconnect clears this invitation only and stops the next transfer", async()=>{
  const {consent,flags,ops}=pair({wantLogin:true,wantAI:true});
  flags.onImport=()=>{
    consent.release();
    flags.current=false;
  };
  await consent.prepare();
  await consent.receive({ai:sealed(3),login:sealed(4)});
  assert.equal(ops().includes("school"),false);
  assert.equal(ops().filter(op=>op==="forgetPairKeys").length,1);
  const old=pair({wantAI:true});
  await old.consent.prepare();
  old.flags.current=false;
  await old.consent.receive({ai:sealed(5)});
  await old.consent.release();
  assert.deepEqual(old.ops(),["aiImportKey"]);
});

test("a mismatched school account still aborts data sync and clears invitation keys",async()=>{
  const {consent,flags,ops}=pair({wantLogin:true});
  flags.school="ACCOUNT";
  await consent.prepare();
  await assert.rejects(consent.receive({login:sealed(4)}),/ACCOUNT/);
  assert.equal(ops().at(-1),"forgetPairKeys");
});
