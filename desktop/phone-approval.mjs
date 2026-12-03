import { createPublicKey, publicEncrypt, randomBytes, createCipheriv } from "node:crypto";

// There is no operation to fetch secrets over the link. Only the local
// confirmation can seal them to the requesting phone's one-use native keys.
function recipient(raw) {
  if (typeof raw !== "string" || raw.length > 500) throw Error("Invalid recipient");
  const der = Buffer.from(raw, "base64");
  if (der.toString("base64") !== raw || ![270,294].includes(der.length)) throw Error("Invalid recipient");
  const key = createPublicKey({key:der, format:"der", type:der.length === 270 ? "pkcs1" : "spki"});
  if (key.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails.modulusLength !== 2048 ||
      key.asymmetricKeyDetails.publicExponent !== 65537n) throw Error("Invalid recipient");
  return key;
}
export function checkRecipients(loginKey, aiKey) {
  const a = loginKey && recipient(loginKey), b = aiKey && recipient(aiKey);
  if (a && b && a.equals(b)) throw Error("Invalid recipient");
}
function seal(raw, fields, purpose) {
  const target = recipient(raw);
  const key = randomBytes(32), nonce = randomBytes(12);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    if (purpose) cipher.setAAD(Buffer.from(purpose));
    return Buffer.concat([
      publicEncrypt({key:target, oaepHash:"sha256"}, key), nonce,
      cipher.update(JSON.stringify(fields)), cipher.final(), cipher.getAuthTag()
    ]).toString("base64");
  } finally { key.fill(0); }
}
export function sealLogin(raw, {netid, password}) {
  // Preserve the envelope used by 1.1 and 1.2 phones.
  return seal(raw, {netid,password});
}
export function sealAi(raw, apiKey) {
  if (typeof apiKey !== "string" || !/^[A-Za-z0-9._-]{12,512}$/.test(apiKey)) throw Error("Invalid key");
  return seal(raw, {apiKey}, "polyflow.deepseek.v1");
}

export function approvalDialog(dialog, window, memory, ai) {
  return async ({code, loginKey, aiKey, study}, active) => {
    if (!active()) return null;
    checkRecipients(loginKey, aiKey);
    // Presence checks only. Do not unlock either store before confirmation.
    const school = loginKey && (await memory.status()).credentialsSaved;
    const deepseek = aiKey && await ai.hasAiKey();
    if (!active()) return null;
    const buttons = ["取消", "只同步数据"];
    if (school && deepseek) buttons.push("同步并发送两项");
    else if (school) buttons.push("同步并代填");
    else if (deepseek) buttons.push("同步并发送密钥");
    const answer = await dialog.showMessageBox(window(), {
      type:"warning", title:"配对私人手机", message:"确认自己的手机显示 " + code,
      ...(study ? {checkboxLabel:"双向同步课件学习记录（含私人笔记）", checkboxChecked:true} : {}),
      detail: [
        ...(study ? ["允许后，同一学校账号下双方都有的课件可同步重点、自测题和作答、最近 8 轮问答及笔记。同步不会发送课件原文件或调用 AI。"] : []),
        "手机可修改个人日程、待办，并保留重点邮件和邮件轻读副本。只允许你自己安装、信任的 PolyFlow 连接。",
        school ? "理大账号密码可加密发送一次。在手机上确认后用于本次登录，手机不会保存密码。" :
          loginKey ? "电脑未保存理大账号密码，请在手机登录。" : "未勾选理大账号密码，这次不发送。",
        deepseek ? "DeepSeek 密钥可加密发送一次。手机确认后会保存副本，以后使用会扣取同一 DeepSeek 账号的额度。" :
          aiKey ? "电脑未保存 DeepSeek 密钥，请先在电脑配置或在手机手动添加。" : "手机未申请 DeepSeek 密钥，这次不发送。",
        !loginKey && !aiKey ? "想带入账号或密钥，可取消后在手机勾选，再扫码。" : "选「只同步数据」不会发送账号密码或密钥。"
      ].join("\n\n"),
      buttons, defaultId:0, cancelId:0, noLink:true
    });
    if (!active() || !Number.isInteger(answer.response) || !buttons[answer.response] || answer.response === 0) return null;
    const sealed = {login:"", ai:""};
    if (study) sealed.study = answer.checkboxChecked === true;
    if (answer.response !== 2) return sealed;
    if (school) {
      try {
        const fields = await memory.recall();
        if (!active()) return null;
        sealed.login = sealLogin(loginKey, fields);
      } catch {
        if (active()) dialog.showErrorBox("PolyFlow", "本次无法带入登录信息，手机可直接登录学校。");
      }
    }
    if (!active()) return null;
    if (deepseek) {
      try {
        const key = await ai.readAiKey();
        if (!active()) return null;
        sealed.ai = sealAi(aiKey, key);
      } catch {
        if (active()) dialog.showErrorBox("PolyFlow", "未发送 DeepSeek 密钥。请检查电脑的密钥设置或解锁系统钥匙串后再试。");
      }
    }
    return active() ? sealed : null;
  };
}
