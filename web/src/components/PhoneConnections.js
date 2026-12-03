import { computed, ref, watchEffect } from "vue";
import Icon from "./Icon.js";
import { api, dateTime } from "../utils.js";
import { state, browserCanvasNeedsLogin, go, loadStatus, openPhoneLink, syncCanvas, testDeepSeek, toast } from "../store.js";

export const pairPhone = () => window.dispatchEvent(new Event("polyflow-pair-phone"));
export async function phoneLogin(alreadySignedIn = false) {
  const cs = state.canvasSync;
  if (cs.connecting) return;
  cs.connecting = "login";
  try {
    await api("./api/mobile/canvas", { method: "POST", body: { alreadySignedIn } });
    await loadStatus();
  } catch (e) {
    await loadStatus();
    cs.error = e.message;
    cs.errorCode = e.code;
    toast(e.message);
  } finally { cs.connecting = null; }
}

export default {
  components: { Icon },
  props: { welcome: Boolean, reconnect: Boolean },
  emits: ["finish"],
  setup() {
    const t = (zh, en) => state.preferences.language === "en" ? en : zh;
    const cs = state.canvasSync;
    const busy = computed(() => !!cs.connecting || cs.busy || state.integration.loading);
    const loginText = computed(() => cs.connecting ? t("正在连接…", "Connecting…")
      : browserCanvasNeedsLogin.value ? t("重新登录理大 Canvas", "Sign in to PolyU Canvas again")
        : t("登录理大 Canvas", "Sign in to PolyU Canvas"));
    const message = computed(() => cs.error || cs.warning || (browserCanvasNeedsLogin.value
      ? t("重新登录即可更新课程。", "Sign in again to update your courses.") : ""));
    const intro = computed(() => t(
      "在理大页面登录后，手机可以独立更新课程、作业和资料链接。首次打开资料需要联网，最近缓存的课件可离线阅读。",
      "Sign in on the PolyU page to update courses, assignments and material links independently. The first read requires internet access. Recently cached materials are available offline."));
    async function disconnect() {
      cs.connecting = "disconnect";
      try {
        await api("./api/mobile/canvas", { method: "DELETE" });
        await loadStatus();
      } catch (e) { toast(e.message); }
      finally { cs.connecting = null; }
    }
    const keyCard = ref(null);
    watchEffect(() => {
      if (state.routeParams.ai && keyCard.value)
        keyCard.value.scrollIntoView({block:"center"});
    }, {flush:"post"});
    const updatingKey = ref(false);
    async function configureAI(remove = false) {
      if (updatingKey.value) return;
      updatingKey.value = true;
      try {
        state.integration.deepseek = await api("./api/mobile/ai", { method: remove ? "DELETE" : "POST" });
      } catch (e) { toast(e.message); }
      finally { updatingKey.value = false; }
    }
    return { t, state, cs, busy, keyCard, updatingKey, configureAI, testDeepSeek, intro, loginText, message, phoneLogin, pairPhone, disconnect, go, dateTime, syncCanvas,
      outlook: () => openPhoneLink("https://outlook.office.com/mail/") };
  },
  template: `
    <main v-if="welcome" class="desktop-welcome">
      <section class="desktop-card">
        <img class="desktop-campus" src="./assets/campus-hero.webp" alt="" />
        <div class="desktop-content">
          <header>
            <span class="desktop-brand"><img width="30" height="30" alt="" src="./assets/app-icon.svg" />PolyFlow</span>
            <div class="locale-switch" role="group" :aria-label="$t('界面语言')">
              <button v-for="l in ['zh','en']" :key="l" :lang="l" :aria-pressed="state.preferences.language === l" @click="state.preferences.language=l">{{ l === 'zh' ? '中' : 'EN' }}</button>
            </div>
          </header>
          <h1>{{ t('在手机上查看课程', 'Your courses on your phone') }}</h1>
          <p>{{ intro }}</p>
          <button class="btn primary desktop-login" :disabled="busy" @click="$emit('finish','settings'); pairPhone()">{{ t('扫码连接电脑', 'Scan to connect a computer') }}</button>
          <button class="btn ghost block" :disabled="busy" @click="phoneLogin()">{{ loginText }}</button>
          <p v-if="message" class="notice" role="status">{{ $t(message) }}</p>
          <div class="desktop-options"><button class="link" :disabled="busy" @click="$emit('finish','home')">{{ t('暂不连接', 'Skip for now') }}</button></div>
        </div>
      </section>
    </main>
    <div v-else-if="reconnect" class="demo-note" role="status">
      <span>{{ $t(message) }}</span>
      <button class="link" :disabled="busy" @click="go('settings')">{{ loginText }}</button>
    </div>
    <section v-else class="svc-list">
      <article class="svc">
        <span class="svc-mark canvas">C</span>
        <div class="svc-copy">
          <h2>{{ t('理大 Canvas', 'PolyU Canvas') }}</h2>
          <p>{{ intro }}</p>
          <p class="svc-stats">canvas.polyu.edu.hk <span v-if="cs.lastSync">{{ $t('· {0} 同步',dateTime(cs.lastSync)) }}</span></p>
          <p v-if="message" class="notice" role="status">{{ $t(message) }}</p>
          <div class="phone-link-actions">
            <button class="btn primary" :disabled="busy" @click="phoneLogin()">{{ loginText }}</button>
            <template v-if="state.integration.canvas.configured">
              <button class="btn ghost" :disabled="busy" @click="syncCanvas({force:true})">{{ $t(cs.busy ? '同步中' : '立即同步') }}</button>
              <button class="btn danger" :disabled="busy" @click="disconnect">{{ t('退出 Canvas', 'Sign out of Canvas') }}</button>
            </template>
          </div>
          <p class="svc-stats">{{ t('手机工作台仅限同一学校账号。退出会清除课程列表，保留日程、邮件和算分表。','Use the same school account on this phone. Signing out clears course lists and keeps your planner, mail and gradebook.') }}</p>
        </div>
      </article>
      <article class="svc">
        <span class="svc-mark"><Icon name="link" /></span>
        <div class="svc-copy">
          <h2>{{ t('连接电脑', 'Connect a computer') }}</h2>
          <p>{{ t('在同一私人网络下，打开电脑上的 PolyFlow，在「连接与设置」或「日程日历」点「连接手机」。扫码前可选同步课件学习记录、一次学校账号代填或接收 DeepSeek 密钥。不选也能双向同步个人日程和待办、接收邮件副本。','On the same private network, choose Connect phone in Settings or Calendar on your computer. Before scanning, you can request study sync, a one-time school sign-in or your DeepSeek key. All are optional for syncing events and tasks and receiving mail copies.') }}</p>
          <div class="phone-link-actions"><button class="btn primary" @click="pairPhone">{{ t('电脑配对与同步','Pair and sync') }}</button></div>
        </div>
      </article>
      <article class="svc">
        <span class="svc-mark outlook">O</span>
        <div class="svc-copy">
          <h2>Outlook</h2>
          <p>{{ t('查看最新邮件请打开 Outlook。邮件轻读可查看电脑传来的副本。','Open Outlook for new mail. Mail Reader shows copies received from your computer.') }}</p>
          <div class="phone-link-actions"><button class="btn ghost" @click="outlook">{{ t('打开 Outlook','Open Outlook') }}</button></div>
        </div>
      </article>
      <article class="svc" ref="keyCard">
        <span class="svc-mark ai">D</span>
        <div class="svc-copy">
          <h2>DeepSeek <span class="pill" :class="{ok:state.integration.deepseek.configured}">{{ $t(state.integration.deepseek.configured ? '已配置' : '可选配置') }}</span></h2>
          <p>{{ t('可手动添加密钥，或在扫码前勾选接收电脑上的密钥。两端确认后加密传送一次，由手机安全保存，后续更改不会同步。仅在你主动使用时连接 DeepSeek，费用由你的 DeepSeek 账号承担。','Add your key manually or request it before scanning. Approve on both devices for a one-time encrypted transfer. Your phone stores the key securely. Later changes stay separate. DeepSeek is contacted only when you use it and bills your account.') }}</p>
          <p class="svc-stats">{{ t('工作台问答会发送问题、近期对话和相关记录的标题、时间与状态。课件和邮件的 AI 功能会发送选定的内容。','Workspace questions send recent chat and relevant titles, times and statuses. AI tools for materials and mail send the selected content.') }}</p>
          <div class="phone-link-actions">
            <button type="button" class="btn primary" :disabled="updatingKey || !!state.aiBusy" @click="configureAI()">{{ state.integration.deepseek.configured ? t('更换密钥','Replace key') : t('添加个人密钥','Add personal key') }}</button>
            <button type="button" class="btn ghost" :disabled="updatingKey || !!state.aiBusy" @click="pairPhone">{{ t('从电脑接收','Receive from computer') }}</button>
            <template v-if="state.integration.deepseek.configured">
              <button type="button" class="btn ghost" :disabled="updatingKey || !!state.aiBusy" @click="testDeepSeek()">{{ $t(state.aiBusy?.task === 'test' ? '测试中…' : '测试连接') }}</button>
              <button type="button" class="btn danger" :disabled="updatingKey || !!state.aiBusy" @click="configureAI(true)">{{ t('移除密钥','Remove key') }}</button>
            </template>
          </div>
        </div>
      </article>
    </section>`
};
