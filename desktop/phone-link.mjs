import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import nacl from "./vendor/nacl-fast.min.cjs";
import qrcode from "./vendor/qrcode.mjs";
import { checkRecipients } from "./phone-approval.mjs";
import { join } from "node:path";
import { studyStore } from "./study-store.mjs";
import { phoneStore } from "./phone-store.mjs";

const privateIp = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/;
function networks() {
  return Object.values(networkInterfaces()).flat()
    .filter(i => !i.internal && i.family === "IPv4" && privateIp.test(i.address));
}
const ipv4 = ip => ip.split(".").reduce((acc,n) => (acc << 8) + Number(n),0);
function draw(url) {
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  return "data:image/svg+xml;base64," + Buffer.from(qr.createSvgTag(6,24)).toString("base64");
}
const chunkSize = 192 * 1024;
function chunk(link, offset) {
  const data = link.transfer;
  if (!data || !Number.isSafeInteger(offset) || offset < 0 || offset >= data.length) throw Error("BAD_REQUEST");
  const bytes = data.subarray(offset,offset+chunkSize).toString("base64");
  if (offset+chunkSize >= data.length) link.transfer = null;
  return {bytes, total:data.length};
}

// The LAN listener is unrelated to the workspace router. Only this fixed set
// of operations is available, and it never accepts HTTP paths from a phone.
export function createPhoneLink({dataRoot, approvePhone, plannerChanged, studyChanged, mailSnapshot, interfaces = networks, qr = draw}) {
  const store = phoneStore(dataRoot, plannerChanged);
  const studies = studyStore(join(dataRoot,"private"));
  let current;
  function stop() {
    const l = current;
    if (!l) return;
    current = null;
    clearInterval(l.timer);
    l.server.close();
    l.server.closeAllConnections();
    l.keys.secretKey.fill(0);
    l.shared?.fill(0);
    l.sealed = l.transfer = l.invite = l.aiKey = l.loginKey = null;
  }
  function active(l) {
    return l === current && Date.now() < l.expiresAt &&
      interfaces().some(i => i.address === l.address && i.netmask === l.mask);
  }
  function info() {
    if (current && !active(current)) stop();
    const {state="off",address,qr,code,expiresAt} = current || {};
    return {state,study:current?.study === true,addresses:interfaces().map(i=>i.address),address,qr,code,expiresAt};
  }
  async function rpc(l,m,peer,shared) {
    if (l.state === "waiting") {
      if (m.action !== "pair" || m.seq !== 0 || typeof m.invite !== "string" ||
          m.invite.length !== 64 || !timingSafeEqual(Buffer.from(m.invite),Buffer.from(l.invite)) ||
          typeof m.loginKey !== "string" || (m.aiKey !== undefined && typeof m.aiKey !== "string")) throw Error("DENIED");
      try { checkRecipients(m.loginKey, m.aiKey); }
      catch { throw Error("DENIED"); }
      const device = await store.device();
      if (m.device && m.device !== device) throw Error("DEVICE");
      const scope = await store.verify(m.owner,m.scope);
      if (!active(l)) throw Error("LINK_CLOSED");
      Object.assign(l,{state:"pending", code:String(randomInt(100000,1000000)), peer, shared, loginKey:m.loginKey,
        wantStudy:m.study === true && /^[a-f0-9]{64}$/.test(scope), aiKey:m.aiKey || "", device, scope, qr:undefined, invite:null});
      if (l.loginKey || l.aiKey) l.expiresAt = Math.min(l.expiresAt, Date.now()+180_000);
      return {state:l.state, code:l.code};
    }
    if (!l.peer?.equals(peer)) throw Error("DENIED");
    if (m.action === "status") {
      const reply = {state:l.state};
      if (l.state === "paired") {
        // Both sealed payloads are one-shot, even if the owner check fails.
        const sealed = l.sealed;
        l.sealed = null;
        if (await store.verify(m.owner,l.scope) !== l.scope) throw Error("ACCOUNT");
        Object.assign(reply,{device:l.device,scope:l.scope,study:l.study,login:"",ai:""});
        if (sealed && Date.now()<l.sealedUntil) {
          reply.login = sealed.login;
          reply.ai = sealed.ai;
        }
      }
      return reply;
    }
    if (m.action === "stop") return {ended:true};
    if (l.state !== "paired") throw Error("DENIED");
    let data;
    if (m.action === "more") {
      if (l.transferStudy) await studies.sync(l.transferStudy,l.scope,()=>active(l));
      return chunk(l,m.offset);
    }
    if (m.action === "study") {
      if (!l.study || !["list","get","put"].includes(m.op)) throw Error("DENIED");
      if (typeof m.owner !== "string" || !/^[1-9]\d{0,19}$/.test(m.owner) ||
          await store.verify(m.owner,l.scope) !== l.scope) throw Error("ACCOUNT");
      data = await studies.sync(m,l.scope,()=>active(l));
      if (m.op === "put") studyChanged?.(m.id);
    }
    else if (m.action === "planner") data = await store.plan(m,()=>active(l));
    else if (m.action === "mail") data = await (mailSnapshot || store.mail)();
    else throw Error("DENIED");
    l.transferStudy = m.action === "study" ? {op:"check", id:m.op==="list" ? undefined : m.id} : null;
    l.transfer = Buffer.from(JSON.stringify(data));
    if (l.transfer.length > 28*1024*1024) { l.transfer=null; throw Error("LIMIT"); }
    return chunk(l,0);
  }
  async function serve(l,req,res) {
    const peerIp = req.socket.remoteAddress;
    if (!active(l) || !peerIp || (privateIp.test(l.address) && !privateIp.test(peerIp)) ||
        ((ipv4(peerIp) ^ ipv4(l.address)) & ipv4(l.mask)) ||
        req.headers.host !== l.endpoint || req.headers.origin || req.headers["x-polyflow"] !== "1" ||
        req.url !== "/exchange" || req.method !== "POST") throw Error();
    const max = l.state === "paired" ? 1024*1024 : 4096;
    const blocks = [];
    let size = 0;
    for await (const part of req) {
      size += part.length;
      if (size > max) throw Error();
      blocks.push(part);
    }
    if (!active(l) || l.busy || size < 96) throw Error();
    const b = Buffer.from(Buffer.concat(blocks).toString("ascii"),"base64");
    const peer = b.subarray(0,32);
    if (l.peer ? !l.peer.equals(peer) : !nacl.scalarMult(l.keys.secretKey,peer).some(Boolean)) throw Error();
    const shared = l.shared || nacl.box.before(peer,l.keys.secretKey);
    const plain = nacl.secretbox.open(b.subarray(56), b.subarray(32,56), shared);
    if (!plain) throw Error();
    const m = JSON.parse(Buffer.from(plain));
    if (m.type !== "request" || !Number.isSafeInteger(m.seq) || m.seq <= l.seq) throw Error();
    l.busy = true;
    try {
      let result;
      try { result = await rpc(l,m,peer,shared); }
      catch (e) {
        result = {error:["CONFLICT","DEVICE","ACCOUNT","LIMIT","DENIED"].includes(e.message)?e.message:"SYNC_FAILED"};
      }
      if (!active(l)) throw Error();
      if (l.peer) l.seq = m.seq;
      const nonce = randomBytes(24);
      const box = nacl.secretbox(Buffer.from(JSON.stringify({type:"response",seq:m.seq,result})), nonce, shared);
      res.writeHead(200,{"Content-Type":"text/plain","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
      if (result.ended) res.on("finish",()=>{ if(l===current) stop(); });
      res.end(Buffer.concat([nonce,box]).toString("base64"));
    } finally { l.busy=false; }
  }
  async function control({action,address,code}) {
    if (action === "stop") stop();
    else if (action === "start") {
      const net = interfaces().find(i=>i.address===address);
      if (current || !net) throw Error();
      const l = {keys:nacl.box.keyPair(),address,mask:net.netmask,state:"off",expiresAt:Date.now()+300_000,seq:-1};
      l.invite = Buffer.concat([l.keys.publicKey, randomBytes(16)]).toString("base64url");
      let requests = 0, since = Date.now();
      const server = l.server = createServer({maxHeaderSize:8192,requestTimeout:15_000},(req,res)=>{
        if(Date.now()-since>1000){since=Date.now(); requests=0;}
        if(++requests > (l.peer ? 200 : 12)) {res.writeHead(429).end();return;}
        serve(l,req,res).catch(()=>res.writeHead(403).end());
      });
      server.maxConnections = 8;
      server.headersTimeout = 10_000;
      current = l;
      server.on("error",()=>{if(current===l)stop();});
      await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,address,resolve);});
      if(!active(l)){server.close();throw Error();}
      l.endpoint = address+":"+server.address().port;
      l.state = "waiting";
      l.timer = setInterval(()=>{
        if (!active(l)) stop();
        if (Date.now()>=l.sealedUntil) l.sealed=null;
      },1000).unref();
      l.qr = qr("polyflow-pair://"+l.endpoint+"/#"+l.invite);
    } else if (action === "approve") {
      const l = current;
      if(!l || !active(l) || l.state!=="pending" || l.code!==code || l.approving) throw Error();
      l.approving = true;
      let value;
      try { value = await approvePhone({code,study:l.wantStudy,loginKey:l.loginKey,aiKey:l.aiKey},()=>active(l)); }
      finally {l.approving=false;}
      if(!active(l)) throw Error();
      if(value==null) stop();
      else Object.assign(l,{
        study:l.wantStudy && value.study === true,
        sealed:{login:l.loginKey ? value.login || "" : "", ai:l.aiKey ? value.ai || "" : ""},
        loginKey:"", aiKey:"", sealedUntil:Math.min(l.expiresAt,Date.now()+60_000),
        state:"paired", expiresAt:Date.now()+3600_000
      });
    } else throw Error();
    return info();
  }
  return {info,control,stop};
}
