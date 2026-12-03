const decode = value => Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")), c=>c.charCodeAt(0));
function encode(...arrays) {
  const parts = [];
  for (const data of arrays) {
    for (let i=0;i<data.length;i+=16384) parts.push(String.fromCharCode(...data.subarray(i,i+16384)));
  }
  return btoa(parts.join(""));
}
export function createChannel(url, native, nacl = globalThis.nacl) {
  const invite = /^polyflow-pair:\/\/[\d.]+:\d+\/#([A-Za-z0-9_-]{64})$/.exec(url)?.[1];
  if (!invite) throw Error("CODE");
  const serverKey = decode(invite).subarray(0,32), keys = nacl.box.keyPair();
  if (!nacl.scalarMult(keys.secretKey,serverKey).some(Boolean)) throw Error("CODE");
  const secret = nacl.box.before(serverKey,keys.secretKey);
  keys.secretKey.fill(0);
  let seq = -1, closed=false;
  async function exchange(action, payload={}) {
    if(closed) throw Error("LINK_CLOSED");
    const id=++seq, nonce=nacl.randomBytes(24);
    const plain=new TextEncoder().encode(JSON.stringify({...payload,type:"request",action,seq:id}));
    const request=encode(keys.publicKey,nonce,nacl.secretbox(plain,nonce,secret));
    const bytes=decode(await native("exchange",request));
    const data=nacl.secretbox.open(bytes.subarray(24),bytes.subarray(0,24),secret);
    if (!data || closed) throw Error("LINK_CLOSED");
    const reply=JSON.parse(new TextDecoder().decode(data));
    if(reply.seq!==id || reply.type!=="response") throw Error("DENIED");
    if(reply.result.error) throw Error(reply.result.error);
    return reply.result;
  }
  async function request(action,payload) {
    let value = await exchange(action,payload);
    if (!value.bytes) return value;
    if(!Number.isSafeInteger(value.total)||value.total>28*1024*1024) throw Error("LIMIT");
    const result=new Uint8Array(value.total);
    for(let i=0;i<result.length;) {
      const block=decode(value.bytes);
      if(!block.length) throw Error("LINK_CLOSED");
      result.set(block,i);
      i+=block.length;
      if(i<result.length) value=await exchange("more",{offset:i});
    }
    return JSON.parse(new TextDecoder().decode(result));
  }
  let tail=Promise.resolve();
  return {
    call(action,payload) {
      if(action==="pair") payload={...payload,invite};
      const work=tail.then(()=>request(action,payload));
      tail=work.catch(()=>{});
      return work;
    },
    close() {closed=true;secret.fill(0);}
  };
}

// One set of choices per invitation. Only public recipient keys and sealed
// replies cross this boundary. An optional transfer cannot block data pairing.
export function createPairConsent({wantLogin,wantAI,native,login,refresh,isCurrent,report}) {
  const keys = { loginKey:"", aiKey:"" };
  let released = false, received = false;
  const active = () => !released && isCurrent();

  async function prepare() {
    for (const [requested, field, operation] of [
      [wantLogin, "loginKey", "loginKey"], [wantAI, "aiKey", "aiImportKey"]
    ]) {
      if (!requested || !active()) continue;
      try {
        const publicKey = await native(operation);
        if (!active()) break;
        if (typeof publicKey !== "string" || publicKey.length < 300 || publicKey.length > 500 ||
            !/^[a-zA-Z0-9+/]+={0,2}$/.test(publicKey) || publicKey === keys.loginKey) throw Error();
        keys[field] = publicKey;
      } catch {
        if (active()) report(field,"prepare");
      }
    }
    return { ...keys };
  }

  async function release() {
    if (!active()) return;
    released = true;
    keys.aiKey = keys.loginKey = "";
    // Leave the data transport open. Never touch keys from a later pairing.
    await native("forgetPairKeys").catch(() => {});
  }

  async function receive(reply) {
    if (received || !active()) return;
    received = true;
    try {
      // Confirm AI first. School verification can keep the user busy for
      // longer than the short-lived native recipient keys remain valid.
      for (const [field, envelope] of [["aiKey","ai"], ["loginKey","login"]]) {
        const sealed = reply[envelope];
        reply[envelope] = "";
        if (!keys[field] || !active()) continue;
        if (sealed === undefined && envelope === "ai") { report(field,"upgrade"); continue; }
        if (!sealed) { report(field,"missing"); continue; }
        if (typeof sealed !== "string" || sealed.length < 380 || sealed.length > 20_000 ||
            sealed.length % 4 !== 0 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(sealed)) {
          report(field,"failed");
          continue;
        }
        report(field,"confirm");
        try {
          if (envelope === "ai") { await native("aiImport",sealed); refresh(); }
          else await login(sealed);
          if (active()) report(field,"done");
        } catch (e) {
          if (active()) report(field,e.message === "CANCELLED" ? "cancel" : "failed");
          if (e.message === "ACCOUNT") throw e;
        }
      }
    } finally {
      reply.login = reply.ai = "";
      await release();
    }
  }
  return {prepare,receive,release};
}
