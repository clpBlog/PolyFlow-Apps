import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const script=readFileSync(new URL("../mobile/android/src/main/assets/school.js", import.meta.url),"utf8");
const origin="https://canvas.polyu.edu.hk";
const path="/courses/7/files/29/download?download_frd=1";

async function request(response) {
  const window=new EventTarget(), calls=[], messages=[];
  const install=runInNewContext(script,{
    window, top:window, location:new URL(origin), setTimeout, clearTimeout, AbortController, btoa,
    fetch: async (url,options)=>{ calls.push([url,options]); return response; }
  });
  assert.equal(install("fixture",origin,path),true);
  await new Promise(resolve=>{
    const port={postMessage:m=>messages.push(m),close:resolve};
    window.dispatchEvent(Object.assign(new Event("message"),{data:"fixture",ports:[port]}));
  });
  assert.equal(calls.length,1);
  const [url,options]=calls[0];
  assert.equal(url,origin+path);
  assert.equal(options.credentials,"same-origin");
  assert.equal(options.redirect,"manual");
  assert.equal(options.referrerPolicy,"no-referrer");
  return messages;
}

test("Android file reads separate redirects, school access, and HTML responses",async ()=>{
  assert.deepEqual(await request({type:"opaqueredirect",status:0}),["FOLLOW"]);
  for (const [status,code] of [[401,"LOGIN_REQUIRED"],[403,"DENIED"],[404,"NOT_FOUND"],[423,"DENIED"],[503,"NETWORK"]])
    assert.deepEqual(await request(new Response("",{status})),[code]);
  assert.deepEqual(await request(new Response("<html>",{headers:{"content-type":"text/html"}})),["FILE_RESPONSE"]);
  const data=new Uint8Array(256*1024+5);
  const parts=await request(new Response(data));
  assert.equal(parts.pop(),"DONE");
  assert.deepEqual(parts.map(m=>atob(m.slice(5)).length),[256*1024,5]);
});
