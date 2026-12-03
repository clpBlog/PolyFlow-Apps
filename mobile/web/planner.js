import { updateList as schedule } from "../src/scheduleModel.js";
import { updateList as tasks } from "../src/tasksModel.js";

const keyOf = kind => kind === "schedule" ? "items" : "tasks";
const clean = item => item ? JSON.stringify(Object.keys(item).filter(k=>k!=="createdAt").sort().map(k=>[k,item[k]])) : "";
const index = list => new Map(list.map(item=>[item.id,item]));

// A deletion is meaningful only relative to the last shared copy.
export async function merge(base, phone, desktop, resolve) {
  const b=index(base), p=index(phone), d=index(desktop);
  const changes=[], items=[];
  for(const id of new Set([...b.keys(), ...p.keys(), ...d.keys()])) {
    const old=b.get(id), mine=p.get(id), theirs=d.get(id);
    let wanted=theirs;
    if(clean(mine)!==clean(old) && clean(mine)!==clean(theirs)) {
      if(clean(theirs)===clean(old) || await resolve(mine,theirs,old)==="phone") wanted=mine;
    }
    if(wanted) items.push(wanted);
    if(wanted!==theirs) changes.push({id,item:wanted||null});
  }
  return {items, changes};
}

export function createPlanner({read,write,notify,resolve}) {
  let queue=Promise.resolve();
  function lock(fn) {
    const work=queue.then(fn);
    queue=work.catch(()=>{});
    return work;
  }
  function load(kind) {
    return read(kind,{revision:0, [keyOf(kind)]:[], base:[], shared:-1});
  }
  function request(path,method,body,headers) {
    return lock(async()=>{
      const [,kind,id]=/^\/api\/personal-(schedule|tasks)(?:\/([a-f0-9]{32}))?$/.exec(path)||[];
      if(!kind) throw Error("日程地址无效。");
      const data=await load(kind),key=keyOf(kind);
      if(method!=="GET") {
        const tag=headers.get("if-match");
        if(tag!=null && Number(tag.replaceAll('"',""))!==data.revision)
          return Response.json({code:"SCHEDULE_CONFLICT",message:"请先检查最新日程。"}, {status:409});
        const itemId=id||Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,"0")).join("");
        (kind==="schedule"?schedule:tasks)(data[key],itemId,method,body);
        data.revision++;
        await write(kind,data);
      }
      return {revision:data.revision,[key]:data[key]};
    });
  }
  async function sync(channel,kind) {
    const key=keyOf(kind), data=await load(kind);
    let remote=await channel.call("planner",{kind,revision:data.shared});
    if(!remote) remote={revision:data.shared,[key]:data.base};
    const {changes,items}=await merge(data.base,data[key],remote[key],resolve);
    if(!changes.length && remote.revision===data.shared && JSON.stringify(items)===JSON.stringify(data[key])) return;
    await lock(async()=>{
      if((await load(kind)).revision!==data.revision) throw Error("CONFLICT");
      if(changes.length) remote=await channel.call("planner",{kind,revision:remote.revision, changes:changes.slice(0,100)});
      await write(kind,{revision:data.revision+1,[key]:changes.length>100?items:remote[key],
        base:remote[key].map(row=>({...row})),shared:remote.revision});
      notify();
    });
    if(changes.length>100) await sync(channel,kind);
  }
  return {request,sync};
}
