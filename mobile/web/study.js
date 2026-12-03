import { cleanFields, fieldKey, studyEligible as eligible } from "../src/studyModel.js";

const hex = bytes=>Array.from(bytes,n=>n.toString(16).padStart(2,"0")).join("");
async function digest(data) {
  const bytes=typeof data==="string" ? new TextEncoder().encode(data) : data;
  const hash=crypto.subtle ? new Uint8Array(await crypto.subtle.digest("SHA-512",bytes))
    : globalThis.nacl.hash(bytes);
  return hex(hash.subarray(0,32));
}
export const documentVersion = entry=>digest(entry.bytes || entry.doc.text || "");
const empty = ()=>({fields:{},base:{},revision:0});
const fieldDigest = value=>value===undefined ? "" : digest(JSON.stringify(value));
const validRevision = n=>Number.isSafeInteger(n) && n>=0;

// Keep notes and generated results independent of the preview cache. The
// last shared field hashes distinguish edits from untouched copies offline.
export function createStudy({read,write,native,resolve,notify}) {
  let tail=Promise.resolve(), lastLink;
  const checked=new Map(), migrated=new Set();
  function lock(fn) {
    const run=tail.then(fn);
    tail=run.catch(()=>{});
    return run;
  }
  async function load(key) {
    const current=await read("study:"+key,null);
    if(current) return current;
    if(migrated.has(key)) return empty();
    const data=empty();
    const oldNote=await read("note:"+key,"");
    if(oldNote) data.fields.note=oldNote;
    const old=await read(key,null);
    if (old?.results && Object.keys(old.results).length) {
      const version=await documentVersion(old);
      for(const lang of ["zh","en"]) {
        const {summary,quiz}=old.results[lang]||{};
        if(summary) data.fields[fieldKey(version,lang,"summary")]=summary;
        if(quiz?.length) data.fields[fieldKey(version,lang,"quiz")]={quiz,answers:quiz.map(()=>null)};
      }
    }
    if(Object.keys(data.fields).length) {
      data.fields=cleanFields(data.fields);
      await write("study:"+key,data);
    }
    migrated.add(key);
    return data;
  }
  function update(key,fn) {
    return lock(async()=>{
      const data=await load(key);
      const values=await fn(data.fields);
      data.fields=cleanFields({...data.fields,...values});
      data.revision++;
      await write("study:"+key,data);
      checked.delete(key);
      return data.fields;
    });
  }
  const get=key=>lock(async()=>(await load(key)).fields);

  async function sync(channel, active, {device,scope}) {
    const owner=await read("canvas-owner","");
    const roster=await read("canvas",null);
    if(!owner || !roster || !scope) throw Error("STUDY_LOGIN");
    const name="https://canvas.polyu.edu.hk/"+owner;
    const account=crypto.subtle ? hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(name))))
      : await native("digest",name);
    if(!device || account!==scope || await read("paired-owner","")!==scope || await read("device","")!==device)
      throw Error("ACCOUNT");
    if(channel!==lastLink) { checked.clear(); lastLink=channel; }
    const guard=()=>{ if(!active()) throw Error("LINK_CLOSED"); };
    const call=async (op,extra={})=>{
      guard();
      const result=await channel.call("study",{op,owner,...extra});
      guard();
      return result;
    };
    const {revisions}=await call("list");
    let count=0;
    for(const item of roster.materials || []) {
      guard();
      if(!eligible(item) || !Object.hasOwn(revisions,item.id)) continue;
      const id=item.id, key="material:"+owner+":"+id, rev=revisions[id];
      if(!validRevision(rev)) throw Error("DENIED");
      count++;
      if(checked.get(key)===rev) continue;
      const local=await lock(async()=>{
        const data=await load(key);
        if(!rev && !Object.keys(data.fields).length) { checked.set(key,0); return null; }
        return data;
      });
      if(!local) continue;
      const remote=await call("get",{id});
      let revision=remote.revision;
      if(!validRevision(revision)) throw Error("DENIED");
      const pc=cleanFields(remote.fields), phone=cleanFields(local.fields);
      const fields={},base={},uploads=[];
      for(const field of new Set([...Object.keys(pc),...Object.keys(phone)])) {
        const mine=await fieldDigest(phone[field]), theirs=await fieldDigest(pc[field]);
        const shared=local.base[field]||"";
        let usePhone=!!mine && (!theirs || (mine!==shared && theirs===shared));
        if(mine && theirs && mine!==theirs && mine!==shared && theirs!==shared) {
          guard();
          const choice=await resolve(item,field,phone[field],pc[field]);
          if(!["pc","phone"].includes(choice)) throw Error("STUDY_DEFER");
          usePhone=choice==="phone";
        }
        fields[field]=usePhone?phone[field]:pc[field];
        base[field]=usePhone?mine:theirs;
        if(usePhone && mine!==theirs) uploads.push(field);
      }
      cleanFields(fields);
      const stillEligible=async()=>{
        if(await read("canvas-owner","")!==owner) throw Error("ACCOUNT");
        if(!(await read("canvas",null))?.materials?.some(m=>m.id===id && eligible(m))) throw Error("CONFLICT");
        guard();
      };
      for (const field of uploads) {
        await stillEligible();
        const r=await call("put",{id,field,value:fields[field],revision});
        if(!validRevision(r.revision) || r.revision<=revision) throw Error("CONFLICT");
        revision=r.revision;
      }
      // Never hold the local write queue while waiting for a device or user.
      await lock(async()=>{
        if((await load(key)).revision!==local.revision) throw Error("CONFLICT");
        await stillEligible();
        await write("study:"+key,{fields,base,revision:local.revision+1});
        checked.set(key,revision);
        if (JSON.stringify(fields)!==JSON.stringify(phone)) notify?.(id);
      });
    }
    return count;
  }
  return {get,update,sync};
}
