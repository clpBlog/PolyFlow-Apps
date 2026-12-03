import "./nacl.js";
import { createChannel, createPairConsent } from "./pair.js";
import { createPlanner } from "./planner.js";
import { createStudy } from "./study.js";
import { createMobileBackend } from "./backend.js";

const store = new Promise((resolve,reject)=>{
  const req = indexedDB.open("polyflow-mobile",1);
  req.onupgradeneeded=()=>req.result.createObjectStore("workspace");
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(req.error);
});
async function storage(op,key,value) {
  const db=await store;
  return new Promise((resolve,reject)=>{
    const tx=db.transaction("workspace",op==="get"?"readonly":"readwrite");
    const table=tx.objectStore("workspace");
    const req=op==="get"?table.get(key):table.put(key.startsWith("material:") ? value : JSON.parse(JSON.stringify(value)),key);
    tx.oncomplete=()=>resolve(req.result ?? value);
    tx.onabort=()=>reject(tx.error || Error("STORAGE"));
  });
}
const read=(key,fallback)=>storage("get",key,fallback);
const write=(key,value)=>storage("put",key,value);
let serial=0;
const waiting=new Map();
window.polyflowReply=(id,result,error)=>{
  const fn=waiting.get(Number(id));
  if(fn){waiting.delete(Number(id)); fn(result,error);}
};
function native(op,data="") {
  return new Promise((resolve,reject)=>{
    const id=++serial;
    const timer=setTimeout(()=>window.polyflowReply(id,"","NETWORK"),["canvas","exchange"].includes(op)?105000:900000);
    waiting.set(id,(result,error)=>{
      clearTimeout(timer);
      if(error) reject(Error(error));
      else resolve(result);
    });
    const bridge=window.PolyFlowAndroid || window.webkit?.messageHandlers?.polyflow;
    try { bridge.postMessage(JSON.stringify({id,op,data})); }
    catch { window.polyflowReply(id,"","UNSUPPORTED"); }
  });
}

const study=createStudy({native,read,write,resolve:askStudy,notify:id=>
  window.dispatchEvent(new CustomEvent("polyflow-study-updated",{detail:{id}}))});
const backend=createMobileBackend({native,read,write,study});
const planner=createPlanner({read,write,resolve:ask,notify:()=>window.dispatchEvent(new Event("polyflow-schedule-updated"))});
const bundledFetch=window.fetch.bind(window);
window.fetch=async (input,init={})=>{
  const url=new URL(input.url||input,location.href);
  if(url.protocol!==location.protocol || url.host!==location.host) throw Error("External request");
  if(!url.pathname.startsWith("/api/")) return bundledFetch(input,init);
  const method=init.method || "GET", body=init.body ? JSON.parse(init.body) : null;
  try {
    const result=url.pathname.startsWith("/api/personal-") ?
      await planner.request(url.pathname,method,body,new Headers(init.headers)) :
      await backend(url.pathname+url.search,method,body);
    return result instanceof Response ? result : Response.json(result);
  } catch(e) {
    return Response.json({code:e.code||"STORAGE",message:e.code ? e.message : "请检查手机存储空间后重试。"}, {status:e.status||503});
  }
};

const sheet=document.createElement("dialog");
sheet.className="phone-welcome";
sheet.innerHTML=`
  <header><img src="./assets/icon-192.png" alt=""><b>PolyFlow</b><button class="close" aria-label="关闭">×</button></header>
  <h2 id="pair-title" data-en="Connect your computer">连接自己的电脑</h2>
  <p data-en="Use the same private Wi-Fi. On your computer, select Connect phone in Settings or Calendar.">连上同一私人 Wi-Fi。在电脑的「连接与设置」或「日程日历」点「连接手机」显示二维码。</p>
  <div class="invite">
    <fieldset>
      <legend data-en="While connected">连接期间</legend>
      <small class="pair-default" data-en="Events and tasks sync both ways. Mail copies come from your computer.">日程、待办双向同步，手机接收电脑上的邮件副本。</small>
      <label>
        <input type="checkbox" id="with-study" aria-describedby="pair-study-hint">
        <span data-en="Also sync study records both ways">双向同步课件学习记录</span>
      </label>
      <small id="pair-study-hint" data-en="Approve on your computer. Includes private notes, summaries, quizzes, answers and recent Q&amp;A for materials both devices share under the same Canvas account. No file transfer or AI calls.">电脑确认后，同一 Canvas 账号下双方都有的课件会同步私人笔记、重点、自测题和作答、最近 8 轮问答。同步不传原文件，也不调用 AI。</small>
    </fieldset>
    <fieldset>
      <legend data-en="Receive once from your computer (optional)">从电脑接收一次（可选）</legend>
      <label>
        <input type="checkbox" id="with-login" aria-describedby="pair-login-hint">
        <span data-en="Use my PolyU NetID and password once">用理大 NetID 和密码代填一次</span>
      </label>
      <small id="pair-login-hint" data-en="Confirm on your phone to fill and submit the PolyU form once. Complete any school verification yourself. PolyFlow does not keep the password on your phone.">点「确认并登录」后，在理大官方页面代填并提交一次。二次验证由你完成，手机上的 PolyFlow 不保存密码。</small>
      <label>
        <input type="checkbox" id="with-ai" aria-describedby="pair-ai-hint">
        <span data-en="Save my DeepSeek key on this phone">接收并保存我的 DeepSeek 密钥</span>
      </label>
      <small id="pair-ai-hint" data-en="Confirm on your phone to save or replace the key. Usage is billed to your DeepSeek account. Later changes stay separate.">手机确认后由系统安全保存或替换。使用费用由你的 DeepSeek 账号承担，后续更改不会同步。</small>
    </fieldset>
    <small data-en="Sign-in details and keys require confirmation on both devices and are sent once, encrypted.">账号密码和密钥均需两端确认，仅加密传送一次。</small>
    <button class="accent scan"></button>
  </div>
  <div role="status" class="transfer-status"><p class="ai-result"></p><p class="login-result"></p></div>
  <div role="status" class="pair-status"></div>
  <div class="connected" hidden>
    <div role="status" class="study-status"></div>
    <button class="accent now" data-en="Sync now">立即同步</button>
  </div>
  <button class="stop" data-en="Disconnect" hidden>断开连接</button>
  <button class="login" data-en="Sign in to PolyU Canvas on this phone">在手机登录理大 Canvas</button>
  <button class="enter" data-en="Go to workspace">进入工作台</button>
  <small data-en="You can edit offline. To change sync options, disconnect and scan again on the same computer.">离线可继续编辑。要更改同步选项，请断开后在同一台电脑重新扫码。</small>`;
document.body.append(sheet);
const el=s=>sheet.querySelector(s);
const say=s=>el(".pair-status").textContent=s;
let channel, consent, studySession, scanSerial=0, paired=false, syncing=false, pending=false;
const t=(zh,en)=>document.documentElement.lang==="en" ? en : zh;
const withLogin=el("#with-login"), withAI=el("#with-ai"), withStudy=el("#with-study");
function updateScanButton() {
  const extra=[withStudy.checked && t("学习记录","study records"),
    withLogin.checked && t("账号代填","school sign-in"), withAI.checked && t("DeepSeek 密钥","DeepSeek key")].filter(Boolean);
  el(".scan").textContent=extra.length ? t("扫码 · 申请","Scan · Request ")+extra.join(t("、",", "))
    : t("扫码 · 仅同步日程、待办和邮件","Scan · Sync events, tasks and mail only");
}
function clearChoices() {
  withStudy.checked=withLogin.checked=withAI.checked=false;
  updateScanButton();
}
sheet.setAttribute("aria-labelledby","pair-title");
const translations=Array.from(sheet.querySelectorAll("[data-en]"),n=>[n,n.textContent]);
const show=()=>{
  if(sheet.open)return;
  clearChoices();
  for(const [node,zh] of translations) node.textContent=t(zh,node.dataset.en);
  el(".close").setAttribute("aria-label",t("关闭","Close"));
  sheet.showModal();
};
withStudy.onchange=withLogin.onchange=withAI.onchange=updateScanButton;
window.addEventListener("polyflow-pair-phone",show);
el(".close").onclick=el(".enter").onclick=()=>sheet.close();
sheet.onclose=()=>{
  clearChoices();
  scanSerial++;
  if(pending && !paired) {
    if(channel) disconnect();
    say(t("已取消。","Cancelled."));
  }
};

function transferResult(field, result) {
  const ai=field==="aiKey";
  const choices=ai ? {
    prepare:["手机无法接收密钥。请在「连接与设置」手动添加。","Could not prepare key transfer. Add a key in Settings."],
    upgrade:["此电脑版不支持发送密钥。请升级电脑上的 PolyFlow 到 1.3.0 或更新版本，再扫码。","Upgrade PolyFlow on your computer to 1.3.0 or later, then scan again to receive a key."],
    missing:["电脑未发送 DeepSeek 密钥。请确认电脑已保存并允许发送，或在手机手动添加。","No DeepSeek key received. Save and approve it on your computer, or add it on your phone."],
    confirm:["请在手机确认保存 DeepSeek 密钥。","Confirm saving your DeepSeek key on this phone."],
    cancel:["已取消接收 DeepSeek 密钥。","DeepSeek key transfer cancelled."],
    failed:["未能保存 DeepSeek 密钥。请重新扫码或手动添加。","Could not save the DeepSeek key. Scan again or add it manually."],
    done:["DeepSeek 密钥已保存在手机。","DeepSeek key saved on this phone."]
  } : {
    prepare:["手机无法接收学校账号。请在手机登录。","Could not prepare school sign-in. Sign in on your phone."],
    missing:["电脑未发送学校账号密码。可以在手机登录。","No school sign-in details received. Sign in on your phone."],
    confirm:["请在手机确认学校账号，并按理大提示验证。","Confirm your school account and follow PolyU’s prompts."],
    cancel:["已取消学校登录。","School sign-in cancelled."],
    failed:["学校登录未完成。请在手机重新登录。","School sign-in incomplete. Try signing in on your phone."],
    done:["手机已登录理大 Canvas。","Signed in to PolyU Canvas on this phone."]
  };
  el(ai?".ai-result":".login-result").textContent=t(...choices[result]);
}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
function phase() {
  el(".invite").hidden=!!channel;
  el(".connected").hidden=!paired;
  withStudy.disabled=withLogin.disabled=withAI.disabled=el(".scan").disabled=el(".login").disabled=pending;
  el(".now").disabled=syncing||pending;
  el(".stop").hidden=!channel;
}
function disconnect(remote=true) {
  const old=channel;
  studySession?.dialog?.close();
  studySession=null;
  el(".study-status").textContent="";
  if(old) consent?.release();
  consent=null;
  channel=null; paired=false;
  if (remote && old) old.call("stop").catch(()=>{}).finally(()=>old.close());
  else old?.close();
  phase();
}
el(".stop").onclick=()=>{disconnect();say(t("连接已断开，手机上的数据与已保存的密钥仍然保留。","Disconnected. Your phone keeps saved data and keys."));};
const messages={
  DEVICE:"请连接上次配对的电脑，以免混入其他人的数据。",
  ACCOUNT:"账号与上次同步时不同，请检查电脑和手机上的学校账号。",
  NETWORK:"连接中断。请检查 Wi-Fi 和电脑的专用网络权限，然后重新扫码。",
  PERMISSION:"请在系统设置中允许相机和局域网访问。",
  CONFLICT:"另一端刚有改动，稍后会重新核对。",
  CODE:"请扫描电脑上 PolyFlow 显示的二维码。",
  CANCELLED:"已取消。", DEFER:"已暂停同步，两份修改均保留。重新扫码可继续。",
  LOGIN_REQUIRED:"请在手机登录学校账号。", STORAGE:"无法保存到手机，请检查存储空间。",
  LIMIT:"数据超过本次传输上限。", LINK_CLOSED:"连接已结束，请重新扫码。"
};
const english={
  DEVICE:"Connect the same computer you paired previously.",
  ACCOUNT:"School accounts do not match. Check both devices.",
  NETWORK:"Connection interrupted. Check Wi-Fi and private network permissions before scanning again.",
  PERMISSION:"Allow camera and local network access in system settings.",
  CONFLICT:"Another change arrived. PolyFlow will check again shortly.",
  CODE:"Scan the QR code shown by PolyFlow on your computer.",
  CANCELLED:"Cancelled.", DEFER:"Sync paused. Both changes are kept. Scan again to resume.",
  LOGIN_REQUIRED:"Sign in to your school account on this phone.", STORAGE:"Check your phone’s storage.",
  LIMIT:"Data exceeded the transfer limit.", LINK_CLOSED:"Connection ended. Scan again."
};
function report(e) {
  say(t(messages[e.message] || "操作未完成，请重新扫码或在手机单独登录。",
    english[e.message] || "Try scanning again or sign in on this phone."));
}

function studyText(kind,value) {
  if(kind==="note") return value || t("（笔记已清空）","(Note cleared)");
  if(kind==="summary") return [value.overview,t("重点","Key points"),...value.keyPoints,
    t("复习提示","Exam tips"),...value.examTips].join("\n");
  if(kind==="chat") return value.map(row=>row.question+"\n"+row.answer).join("\n\n") ||
    t("（没有问答）","(No questions)");
  return value.quiz.map((q,i)=>[
    (i+1)+". "+q.question,
    ...q.options.map((text,j)=>(value.answers[i]===j?"☑ ":"□ ")+text),
    value.answers[i]==null ? t("未作答","Unanswered") : t("已作答","Answered"),
    t("正确答案 · ","Correct answer · ")+q.options[q.answerIndex], q.explanation
  ].join("\n")).join("\n\n");
}
function askStudy(item,field,phone,pc) {
  const session=studySession;
  if(!session) return "";
  return new Promise(resolve=>{
    const dialog=document.createElement("dialog");
    dialog.className="phone-welcome study-conflict";
    dialog.setAttribute("aria-labelledby","study-conflict-title");
    const [,lang,kind="note"]=field.split(".");
    const title={note:t("笔记","Note"),summary:t("课件重点","Summary"),quiz:t("自测题和作答","Quiz and answers"),chat:t("课件问答","Q&A")}[kind];
    const add=(tag,text)=>{
      const node=document.createElement(tag);
      node.textContent=text;
      dialog.append(node);
      return node;
    };
    add("h2",t("两端都有修改","Changes on both devices")).id="study-conflict-title";
    add("p",[item.course,item.title,title,lang==="en"?"English":lang==="zh"?"中文":""].filter(Boolean).join(" · "));
    add("p",t("选择后，两端都将使用你选的版本。稍后决定会暂时保留两份。","Both devices will use the version you choose. Decide later to keep both for now."));
    for(const [name,value,label] of [["phone",phone,t("手机","Phone")],["pc",pc,t("电脑","Computer")]]) {
      add("strong",label);
      add("pre",studyText(kind,value)).tabIndex=0;
      add("button",t("保留"+label+"版本","Keep "+label.toLowerCase()+" version")).onclick=()=>dialog.close(name);
    }
    add("button",t("稍后决定","Decide later")).onclick=()=>dialog.close();
    dialog.onclose=()=>{
      session.dialog=null;
      dialog.remove();
      resolve(session===studySession ? dialog.returnValue : "");
    };
    session.dialog=dialog;
    document.body.append(dialog);
    dialog.showModal();
  });
}

const studySay=(zh,en)=>{
  const node=el(".study-status"), message=t(zh,en);
  if(node.textContent!==message) node.textContent=message;
};
function beginStudy(requested,reply) {
  if(!requested) return studySay("学习记录同步未开启。","Study sync is off.");
  if(reply.study===undefined) return studySay("电脑暂不支持学习记录同步。请升级电脑版至 1.4.0 或更新版本后重新扫码。",
    "For study sync, update PolyFlow on your computer to 1.4.0 or later and scan again.");
  if(!/^[a-f0-9]{64}$/.test(reply.scope)) return studySay("学习记录需要两端登录同一 Canvas 账号。请在电脑登录并同步课程后重新扫码。",
    "Study sync needs the same Canvas account on both devices. Sign in and sync courses on your computer, then scan again.");
  if(reply.study!==true) return studySay("电脑未允许同步学习记录。要开启，请重新扫码并在电脑确认。",
    "Study sync was not approved. Scan again and approve it on your computer.");
  studySession={scope:reply.scope,device:reply.device,last:0,busy:false,paused:false};
  studySay("已允许学习记录同步。","Study sync approved.");
}
async function syncStudy(link,manual) {
  const session=studySession;
  if(channel!==link || !session || session.busy || (!manual && (session.paused || Date.now()-session.last<15000))) return;
  session.busy=true;
  session.paused=false;
  session.last=Date.now();
  if(manual) studySay("正在核对学习记录…","Checking study records…");
  try {
    const count=await study.sync(link,()=>link===channel,session);
    if(channel!==link) return;
    if(count) studySay("双方共有的 "+count+" 份课件已核对学习记录。","Checked study records for "+count+" shared materials.");
    else studySay("暂时没有双方都有的课件。请在两端同步 Canvas 课程。","No shared materials yet. Sync Canvas courses on both devices.");
  } catch(e) {
    if(channel!==link) return;
    if(["ACCOUNT","LINK_CLOSED"].includes(e.message)) { disconnect(); report(e); return; }
    if(e.message==="STUDY_LOGIN") return studySay("请在手机登录与电脑相同的 Canvas 账号并同步课程，学习记录会自动继续同步。",
      "Sign in to the same Canvas account on your phone and sync courses. Study sync will resume.");
    if(e.message==="CONFLICT") return studySay("学习记录刚有更新，稍后会重新核对。","Study records changed. Checking again shortly.");
    session.paused=true;
    if(e.message==="STUDY_DEFER") studySay("已暂停学习记录同步，两份修改均保留。点「立即同步」继续。日程和待办照常同步。",
      "Study sync paused. Both versions are kept. Tap Sync now to resume. Events and tasks still sync.");
    else studySay("学习记录同步未完成。请检查网络和两端的 Canvas 课程，再点「立即同步」。",
      "Study sync incomplete. Check Wi-Fi and Canvas courses on both devices, then tap Sync now.");
  } finally { session.busy=false; }
}

function ask(mine,theirs,previous) {
  return new Promise((resolve,reject)=>{
    const dialog=document.createElement("dialog");
    dialog.className="phone-welcome";
    const h=document.createElement("h2");
    h.textContent="两端都改了「"+(previous||mine||theirs).title+"」";
    dialog.append(h);
    for(const [value,name,item] of [["phone","手机",mine],["pc","电脑",theirs]]) {
      const line=document.createElement("p"),btn=document.createElement("button");
      line.textContent=name+" · "+(!item?"已删除":[item.title,item.date,item.start,item.end,item.course,item.note,
        {high:"优先",normal:"普通",low:"低优先级"}[item.priority],item.done?"已完成":"未完成"].filter(Boolean).join(" · "));
      btn.textContent=item?"保留"+name+"版本":"两端都删除这条";
      btn.onclick=()=>dialog.close(value);
      dialog.append(line,btn);
    }
    const later=document.createElement("button");
    later.textContent="稍后决定";
    later.onclick=()=>dialog.close();
    dialog.append(later);
    dialog.onclose=()=>{
      dialog.remove();
      if(!dialog.returnValue) reject(Error("DEFER")); else resolve(dialog.returnValue);
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}
function refresh() {window.dispatchEvent(new CustomEvent("polyflow-mobile-refresh",{detail:{login:false}}));}
async function login(sealed="") {
  await native("login",sealed);
  const result=await backend("/api/mobile/canvas","POST",{alreadySignedIn:true});
  refresh();
  if(result instanceof Response && !result.ok) {
    const data=await result.json();
    throw Error(data.code==="CANVAS_ACCOUNT_CHANGED"?"ACCOUNT":"LOGIN_REQUIRED");
  }
}
let lastSync=0;
async function sync(mail=false) {
  if(!paired || syncing) return;
  syncing=true;phase();
  const link=channel;
  try {
    for(const kind of ["schedule","tasks"]) await planner.sync(link,kind);
    if(mail) {
      const snapshot=await link.call("mail");
      await write("outlook",snapshot.outlook);
      await write("mail-reader",snapshot.reader);
      refresh();
    }
    lastSync=Date.now();
    if(channel===link && mail) say(t("日程、待办和邮件已同步。两端保持开启时，日程和待办会继续同步。","Events, tasks and mail synced. Keep both apps open to continue syncing events and tasks."));
    // A study conflict can wait for a decision without blocking the planner.
    void syncStudy(link,mail);
  } catch(e) {
    if(channel===link) {
      if(e.message!=="CONFLICT") disconnect(e.message==="DEFER");
      report(e);
    }
    throw e;
  } finally {syncing=false;phase();}
}
el(".now").onclick=()=>sync(true).catch(()=>{});
el(".login").onclick=async ()=>{
  pending=true;phase();
  try{await login();sheet.close();}
  catch(e){report(e);}
  finally{pending=false;phase();}
};
el(".scan").onclick=async()=>{
  if(pending || channel) return;
  const scan=++scanSerial;
  const wantLogin=withLogin.checked, wantAI=withAI.checked, wantStudy=withStudy.checked;
  clearChoices();
  el(".ai-result").textContent=el(".login-result").textContent="";
  pending=true; phase();
  let link;
  const current=()=>link && channel===link;
  try {
    say(t("等待扫码…","Waiting for scan…"));
    const scanned=await native("scan");
    if(!sheet.open || scan!==scanSerial) return;
    link=channel=createChannel(scanned,native);
    const transfers=consent=createPairConsent({wantLogin,wantAI,native,login,refresh,isCurrent:current,report:transferResult});
    phase();
    const keys=await transfers.prepare();
    const owner=await read("canvas-owner",""), device=await read("device",""), scope=await read("paired-owner","");
    if(!current()) return;
    const offer=await link.call("pair",{owner,device,scope,...keys,study:wantStudy});
    if(!current()) return;
    if(!/^\d{6}$/.test(offer.code)) throw Error("CODE");
    say(t("两端数字一致才允许连接。请在电脑上确认。","Approve on your computer only if both numbers match.")+"\n"+offer.code);
    let reply;
    do {
      await pause(1200);
      const owner=await read("canvas-owner","");
      if(!current()) return;
      reply=await link.call("status",{owner});
    } while(reply.state==="pending");
    if(!current()) return;
    if(reply.state!=="paired" || !reply.device || device&&reply.device!==device || scope&&reply.scope!==scope) throw Error("DEVICE");
    await write("device",reply.device);
    await write("paired-owner",reply.scope || "");
    if(!current()) return;
    paired=true;phase();
    beginStudy(wantStudy,reply);
    say(t("已确认连接。","Connection approved."));
    await transfers.receive(reply);
    if(!current()) return;
    say(t("正在合并日程和待办…","Merging events and tasks…"));
    await sync(true);
  } catch(e) {
    if(link && !current()) return;
    if(link && e.message!=="CONFLICT") disconnect();
    report(e);
  } finally {pending=false;phase();}
};
setInterval(()=>{
  if(!document.hidden && paired && !pending && Date.now()-lastSync>=4500) sync().catch(()=>{});
},5000);
await import("../src/main.js");
