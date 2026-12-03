import { computed, nextTick, ref, watch } from "vue";
import Icon from "./Icon.js";
import DesktopOutlook from "./DesktopOutlook.js";
import { api, dateTime } from "../utils.js";
import { makeTranslator } from "../i18n.js";
import { autoLoginBusy, autoLoginPaused, autoLoginError } from "../desktopAutoLogin.js";
import { desktop, mobile, state, open, go, loadStatus, browserCanvasNeedsLogin, desktopOutlook, mailboxBusy, outlookNeedsLogin, syncCanvas, syncOutlook, changePrivateConnection, testDeepSeek, toast } from "../store.js";

export default {
  components: { Icon, DesktopOutlook },
  props: { welcome: Boolean, reconnect: Boolean },
  emits: ["finish"],
  setup(props = {}) {
    const t = (zh, en) => state.preferences.language === "en" ? en : zh;
    const translate = makeTranslator(state);
    const feed = ref("");
    const key = ref("");
    const aiError = ref("");
    const savingKey = ref(false);
    const ig = state.integration;
    const cs = state.canvasSync;
    const ms = state.mailSync;
    const canvas = computed(() => ig.canvas);
    const connected = computed(() => ig.canvas.source === "browser");
    const canvasBusy = computed(() => !ig.reachable || !!cs.connecting || cs.busy);
    const mailBusy = mailboxBusy;
    const schoolForm = ref(null);
    const showingForm = ref(false);
    const inlineLogin = desktop && document.documentElement.dataset.inlineLogin === "true";
    const autoLoginOn = computed(() => canvas.value.autoLoginEnabled === true);
    const autoLoginDisabled = computed(() => canvasBusy.value ||
      (!autoLoginOn.value && (!connected.value || !canvas.value.credentialsSaved)));
    const autoLoginNotice = computed(() => {
      const cause = autoLoginError.value && message(autoLoginError.value, "Sign-in did not finish.");
      return [cause, t("自动登录已暂停。请手动登录，或先关闭再开启自动登录。", "Automatic sign-in is paused. Sign in manually, or turn automatic sign-in off and back on.")].filter(Boolean).join(" ");
    });
    const loginText = computed(() => autoLoginBusy.value
      ? t("正在自动登录…", "Signing in automatically…")
      : cs.connecting === "login"
      ? t("正在连接理大 Canvas…", "Connecting to PolyU Canvas…")
      : connected.value || browserCanvasNeedsLogin.value
        ? t("重新登录理大 Canvas", "Sign in to PolyU Canvas again")
        : t("登录理大 Canvas", "Sign in to PolyU Canvas"));
    const sessionInfo = computed(() => autoLoginOn.value
      ? t("退出后仍可查看上次同步的课程。学校要求验证时，请按提示完成。",
          "Synced courses remain available after quitting. Follow the school’s prompts if verification is required.")
      : t(
      "退出应用后，可查看上次同步的课程。下次同步需要重新登录。",
      "After quitting PolyFlow, your synced courses remain available. Sign in again to refresh them."));
    const privacy = computed(() => t(
      "工作台保存在这台电脑上。可在「连接与设置」或「日程日历」中连接自己的手机。", "Your workspace is stored on this computer. Use Settings or Calendar to connect your own phone."));
    function message(raw, fallback) {
      const result = translate(raw);
      return state.preferences.language === "en" && /[\u3400-\u9fff]/u.test(result) ? fallback : result;
    }
    const canvasNotice = computed(() => {
      if (cs.connecting) return "";
      if (cs.errorCode === "SCHOOL_REDIRECT" && cs.error) {
        const host = cs.error.match(/（([a-z0-9.-]+)）/)?.[1];
        return t(cs.error, host ? "PolyFlow blocked a sign-in redirect to " + host + ". Report only this domain to the maintainer."
          : "PolyFlow blocked an unrecognized sign-in address. Contact the maintainer.");
      }
      if (cs.error) return message(cs.error, "Canvas could not connect. Check your network, try again or use a calendar subscription.");
      if (autoLoginPaused.value) return "";
      if (browserCanvasNeedsLogin.value) return t("重新登录后即可更新课程。", "Sign in again to refresh your courses.");
      return cs.warning ? message(cs.warning, "Some courses could not be updated. Try refreshing again.") : "";
    });
    async function connect(provider, remove = false) {
      const isCanvas = provider === "canvas";
      if (!desktop || (isCanvas ? canvasBusy.value : mailBusy.value || !ig.outlook.graphEnabled)) return;
      if (isCanvas) cs.requestLogin = false;
      const sync = isCanvas ? cs : ms;
      sync.connecting = remove ? "remove" : "login";
      sync.error = sync.errorCode = null;
      try {
        if (isCanvas && !remove && inlineLogin) {
          showingForm.value = true;
          await nextTick();
          if (!schoolForm.value || state.route !== "settings") return;
          schoolForm.value.scrollIntoView({ block: "nearest", behavior: "instant" });
        }
        await api("./api/desktop/" + provider, { method: remove ? "DELETE" : "POST" });
        if (isCanvas) {
          showingForm.value = false;
          autoLoginError.value = "";
        }
        await loadStatus();
        if (ig.reachable) toast(remove ? "已断开直接连接" : "已连接", { tone: "success" });
      } catch (error) {
        if (isCanvas && canvas.value.credentialsSaved) await loadStatus();
        if (isCanvas && !remove && autoLoginOn.value && browserCanvasNeedsLogin.value) {
          autoLoginError.value = error.message;
        }
        sync.error = error.message;
        sync.errorCode = error.code;
      } finally {
        if (isCanvas) showingForm.value = false;
        sync.connecting = isCanvas ? false : null;
      }
    }
    // A manual Canvas sign-in revokes a phone pairing. Opening Settings
    // just to manage the phone must not start another sign-in.
    if (desktop && !mobile) watch(() => !props.welcome && !props.reconnect &&
      state.route === "settings" && !state.routeParams?.outlook && !ms.connecting && !ig.loading &&
      !canvasBusy.value && cs.requestLogin,
    ready => { if (ready) connect("canvas"); }, { immediate: true, flush: "post" });
    async function setAutoLogin(enabled) {
      if (!desktop || mobile || autoLoginDisabled.value || enabled === autoLoginOn.value) return;
      cs.connecting = "auto-setting";
      cs.error = cs.errorCode = null;
      try {
        await api("./api/desktop/canvas/auto", { method: "PUT", body: { enabled } });
        await loadStatus();
        if (ig.reachable && autoLoginOn.value === enabled) autoLoginError.value = "";
      } catch (error) {
        await loadStatus();
        cs.error = error.message;
        cs.errorCode = error.code;
      } finally {
        cs.connecting = false;
      }
    }
    function changeAutoLogin(event) {
      const enabled = event.target.checked;
      // The native confirmation can be cancelled. Only show a checked box
      // after the desktop reports that the setting was saved.
      event.target.checked = autoLoginOn.value;
      return setAutoLogin(enabled);
    }
    async function forgetCredentials() {
      if (!desktop || canvasBusy.value || !canvas.value.credentialsSaved) return;
      cs.connecting = "forget";
      cs.error = cs.errorCode = null;
      try {
        await api("./api/desktop/canvas/saved", { method: "DELETE" });
        autoLoginError.value = "";
        await loadStatus();
        if (ig.reachable) toast(t("已删除保存的账号密码", "Saved sign-in details removed"));
      } catch (error) {
        cs.error = error.message;
        cs.errorCode = error.code;
      } finally { cs.connecting = false; }
    }
    async function saveCalendar() {
      if (!feed.value.trim() || canvasBusy.value) return;
      if (await changePrivateConnection("canvas", "POST", { url: feed.value.trim() })) feed.value = "";
    }
    async function updateKey(remove = false) {
      if (!desktop || !ig.reachable || savingKey.value || (!remove && !key.value.trim())) return;
      savingKey.value = true;
      aiError.value = "";
      try {
        await api("./api/desktop/ai", remove ? { method: "DELETE" } : { method: "POST", body: { key: key.value.trim() } });
        key.value = "";
        await loadStatus();
        if (ig.reachable) toast(remove ? t("已移除密钥", "Key removed") : t("已保存密钥", "Key saved"));
      } catch (error) {
        aiError.value = error.message;
      } finally {
        savingKey.value = false;
      }
    }
    return { state, ig, cs, ms, canvas, connected, canvasBusy, mailBusy, browserCanvasNeedsLogin, loginText, privacy, sessionInfo,
      autoLoginBusy, autoLoginPaused, autoLoginOn, autoLoginDisabled, autoLoginNotice, changeAutoLogin,
      t, message, dateTime, canvasNotice, connect, open, go, schoolForm, showingForm, feed, saveCalendar, key, savingKey, updateKey, aiError,
      desktopOutlook, outlookNeedsLogin, forgetCredentials, loadStatus, syncCanvas, syncOutlook, changePrivateConnection, testDeepSeek };
  },
  template: /* html */ `
    <main v-if="welcome" class="desktop-welcome">
      <section class="desktop-card" aria-labelledby="desktop-start">
        <img class="desktop-campus" src="./assets/campus-hero.webp" alt="" />
        <div class="desktop-content">
          <header>
            <span class="desktop-brand"><img width="30" height="30" alt="" src="./assets/app-icon.svg" />PolyFlow</span>
            <div class="locale-switch" role="group" :aria-label="$t('界面语言')">
              <button v-for="l in ['zh','en']" :key="l" type="button" :lang="l" :aria-pressed="state.preferences.language === l" @click="state.preferences.language = l">{{ l === 'zh' ? '中' : 'EN' }}</button>
            </div>
          </header>
          <h1 id="desktop-start">{{ t('连接你的课程', 'Connect your courses') }}</h1>
          <p>{{ t('在「理大 Canvas」卡片中，你可以让 PolyFlow 在本机代填，也可以直接使用学校页面。验证成功后，课程和作业会自动同步。', 'In the PolyU Canvas card, let PolyFlow fill in the school form on this computer or sign in on the school page yourself. Courses and assignments sync after verification.') }}</p>
          <button class="btn primary desktop-login" type="button" :disabled="canvasBusy" @click="cs.requestLogin = true; $emit('finish','settings')">{{ loginText }}</button>
          <span class="desktop-domain">canvas.polyu.edu.hk · PolyFlow {{ state.app.version }}</span>
          <p v-if="!ig.loading && !ig.reachable" class="notice" role="alert">{{ $t('无法读取本机工作台，请重试或重新打开 PolyFlow。') }} <button type="button" class="link" @click="loadStatus()">{{ $t('重试') }}</button></p>
          <p v-else-if="canvasNotice" class="notice" role="alert">{{ canvasNotice }}</p>
          <div class="desktop-options">
            <button type="button" class="link" :disabled="!!cs.connecting" @click="$emit('finish','home')">{{ t('暂不连接', 'Skip for now') }}</button>
            <button type="button" class="link" :disabled="!!cs.connecting" @click="$emit('finish','settings')">{{ $t('连接与设置') }}</button>
          </div>
          <footer><Icon name="lock" :size="15"/><span>{{ t('课程保存在这台电脑上。默认不保存密码，你也可以在登录时选择记住。', 'Courses stay on this computer. Your password is saved only if you choose to remember it.') }}</span></footer>
        </div>
      </section>
    </main>
    <div v-else-if="reconnect" class="demo-note" role="status">
      <span>{{ autoLoginBusy ? loginText : autoLoginPaused ? autoLoginNotice : canvasNotice || loginText }}</span>
      <button v-if="!autoLoginBusy" type="button" class="link" :disabled="canvasBusy" @click="open('canvas')">{{ loginText }}</button>
      <button v-if="connected && canvas.credentialsSaved && !autoLoginOn" type="button" class="link" @click="go('settings')">{{ t('自动登录设置','Automatic sign-in settings') }}</button>
    </div>
    <section v-else class="svc-list desktop-services">
      <p class="muted">{{ privacy }}</p>
      <p v-if="!ig.loading && !ig.reachable" class="notice" role="alert">{{ $t('无法读取本机工作台，请重试或重新打开 PolyFlow。') }} <button type="button" class="link" @click="loadStatus()">{{ $t('重试') }}</button></p>
      <article class="svc">
        <span class="svc-mark canvas" aria-hidden="true">C</span>
        <div class="svc-copy">
          <h2>{{ t('理大 Canvas','PolyU Canvas') }}
            <span v-if="autoLoginBusy" class="pill info">{{ $t('正在自动登录') }}</span>
            <span v-else-if="connected" class="pill" :class="browserCanvasNeedsLogin ? 'warn' : 'ok'">{{ $t(browserCanvasNeedsLogin ? '需登录验证' : '已连接') }}</span>
            <span v-else-if="canvas.calendarConnected" class="pill info">{{ t('已订阅日历','Calendar connected') }}</span>
          </h2>
          <p v-if="showingForm">{{ t('点「登录并同步」后，PolyFlow 会在本机代填并提交一次。若登录失败或需要二次验证，请在学校页面继续。', 'Select Sign in and sync to let PolyFlow fill in and submit the form once on this computer. If sign-in fails or you need to verify your identity, continue on the school page.') }}</p>
          <p v-else>{{ t('登录后自动同步课程、作业和课件链接。', 'Courses, assignments and material links sync automatically after sign-in.') }} {{ sessionInfo }}</p>
          <div v-if="showingForm" id="polyflow-school-form" ref="schoolForm" :data-language="state.preferences.language">{{ loginText }}</div>
          <p class="svc-stats">canvas.polyu.edu.hk · PolyFlow {{ state.app.version }} <span v-if="cs.lastSync">{{ $t('· {0} 同步', dateTime(cs.lastSync)) }}</span></p>
          <p v-if="canvasNotice" class="svc-error" role="alert">{{ canvasNotice }}</p>
          <p v-if="canvas.credentialsError" class="svc-error" role="alert">{{ message(canvas.credentialsError, 'Could not save or access your sign-in details. You can still sign in manually.') }}</p>
          <p v-if="canvas.credentialsMode === 'plaintext' && !showingForm" class="svc-stats">{{ t('账号密码已明文保存在本机。能读取该文件或备份的人和程序都能看到密码。','Sign-in details are saved unencrypted. Anyone or any app that can read the file or its backup can see the password.') }}</p>
          <p v-else-if="canvas.credentialsSaved && !canvas.credentialsError && !showingForm" class="svc-stats">{{ t('账号密码已加密保存在本机。','Your sign-in details are encrypted on this computer.') }}</p>
          <div v-if="!showingForm" class="desktop-canvas-options">
            <label class="desktop-canvas-auto-label" for="desktop-canvas-auto">
              <input id="desktop-canvas-auto" type="checkbox" :checked="autoLoginOn" :disabled="autoLoginDisabled"
                aria-describedby="desktop-canvas-auto-hint" @change="changeAutoLogin" />
              {{ t('登录过期或重启后自动登录','Sign in automatically after expiry or restart') }}
            </label>
            <p id="desktop-canvas-auto-hint" class="svc-stats desktop-canvas-auto-hint">
              {{ !canvas.credentialsSaved
                ? t('请先在登录时选择保存账号密码。自动登录默认关闭。','First choose to remember your sign-in details on this computer. Automatic sign-in is off by default.')
                : t('关闭时只代填，由你提交。开启后会用本机保存的账号密码自动提交一次。二次验证仍需你完成，失败后会暂停。请勿在共用电脑开启。','When off, you submit the filled form. When on, PolyFlow submits your saved sign-in details once and pauses on failure. You still complete any extra verification. Avoid shared computers.') }}
            </p>
            <p v-if="autoLoginPaused && !autoLoginBusy" class="svc-error desktop-canvas-auto-pause" role="status">{{ autoLoginNotice }}</p>
          </div>
          <div class="desktop-buttons">
            <button v-if="!showingForm" type="button" class="btn desktop-canvas-login" :class="connected && !browserCanvasNeedsLogin ? 'ghost' : 'primary'" :disabled="canvasBusy" @click="connect('canvas')">{{ loginText }}</button>
            <button v-if="canvas.configured" type="button" class="btn ghost" :disabled="canvasBusy" @click="syncCanvas({force:true})">{{ $t(cs.busy ? '同步中' : '立即同步') }}</button>
            <button v-if="canvas.credentialsSaved && !showingForm" type="button" class="btn ghost desktop-canvas-forget" :disabled="canvasBusy" @click="forgetCredentials">{{ t('忘记账号密码','Forget saved sign-in') }}</button>
            <button v-if="connected || canvas.browserConnected" type="button" class="btn danger" :disabled="canvasBusy" @click="connect('canvas', true)">{{ $t('断开学校账号') }}</button>
          </div>
          <p v-if="connected || canvas.browserConnected" class="svc-stats">{{ t('断开账号会清除登录状态、保存的账号密码和同步的课程列表。课件缓存、笔记、待办、日历订阅与算分表仍保留在本机。','Disconnecting signs you out and removes saved sign-in details and the synced course list. Cached files, notes, tasks, calendar subscriptions and grades stay on this computer.') }}</p>
          <details class="calendar-option" @toggle="!$event.target.open && (feed = '')">
            <summary>{{ $t(canvas.calendarConnected ? '管理日历订阅' : '订阅 Canvas 日历') }}</summary>
            <p>{{ t('在理大 Canvas 日历里点 Calendar Feed，复制私人订阅链接。订阅只提供截止日期和课程活动，请勿分享链接。','In the PolyU Canvas calendar, select Calendar Feed and copy the private link. The feed contains deadlines and events only. Keep the link private.') }}</p>
            <a href="https://canvas.polyu.edu.hk/calendar" target="_blank" rel="noopener noreferrer" class="link">{{ $t('打开 Canvas 日历') }}</a>
            <form class="private-calendar" @submit.prevent="saveCalendar()">
              <label class="field"><span>{{ $t('私人日历订阅链接') }}</span>
                <input type="password" required autocomplete="off" spellcheck="false" v-model="feed" />
              </label>
              <button type="submit" class="btn ghost" :disabled="!feed.trim() || canvasBusy">{{ $t('订阅日历') }}</button>
            </form>
            <button v-if="canvas.calendarConnected" type="button" class="btn danger" :disabled="canvasBusy" @click="changePrivateConnection('canvas','DELETE')">{{ $t('断开日历订阅') }}</button>
          </details>
        </div>
      </article>
      <article class="svc">
        <span class="svc-mark outlook" aria-hidden="true">O</span>
        <div class="svc-copy">
          <h2>{{ t('学校 Outlook 邮箱','School Outlook') }} <span v-if="ig.outlook.configured" class="pill" :class="outlookNeedsLogin ? 'warn' : 'ok'">{{ $t(outlookNeedsLogin ? '需登录验证' : '已连接') }}</span></h2>
          <DesktopOutlook v-if="desktopOutlook" settings/>
          <p v-else-if="ig.outlook.graphEnabled">{{ t('在微软页面授权后，同步已加旗标或设为高重要性的邮件。学校可能要求管理员批准。','Authorize read access with Microsoft to sync flagged and high-priority messages. Your school may require administrator approval.') }}</p>
          <p v-else-if="ig.reachable">{{ $t('此版本未启用微软登录。你仍可在「邮件轻读」中粘贴邮件。') }}</p>
          <p v-if="!desktopOutlook && ms.error" class="svc-error" role="alert">{{ message(ms.error, 'Outlook could not connect. Try again or check with your school.') }}</p>
          <div v-if="!desktopOutlook || (ig.outlook.graphEnabled && !ig.outlook.configured)" class="desktop-buttons">
            <button v-if="ig.outlook.graphEnabled" type="button" class="btn ghost" :disabled="mailBusy" @click="connect('outlook')">{{ ms.connecting === 'login' ? t('请在微软页面完成验证…','Finish signing in with Microsoft…') : t('用 Microsoft Graph 同步重点邮件','Sync priority mail via Microsoft Graph') }}</button>
            <button v-if="ig.outlook.configured" type="button" class="btn ghost" :disabled="mailBusy" @click="syncOutlook({force:true})">{{ $t('刷新邮件') }}</button>
            <button v-if="ig.outlook.configured" type="button" class="btn danger" :disabled="mailBusy" @click="changePrivateConnection('outlook','DELETE')">{{ t('断开邮箱','Disconnect email') }}</button>
          </div>
        </div>
      </article>
      <article class="svc">
        <span class="svc-mark ai" aria-hidden="true">D</span>
        <div class="svc-copy">
          <h2>DeepSeek <span class="pill" :class="{ok: ig.deepseek.configured && !ig.deepseek.locked}">{{ ig.deepseek.locked ? t('已保存，待解锁','Saved · Locked') : $t(ig.deepseek.configured ? '已配置' : '可选配置') }}</span></h2>
          <p>{{ t('应用启动时只读取已有译文。首次使用 AI 或点「测试连接」时才解锁本机密钥，系统可能要求你确认。','At startup, PolyFlow only loads saved translations. Using AI or testing the connection unlocks your local key. Your system may ask for confirmation.') }}</p>
          <p class="svc-stats">{{ t('解锁后，课程、作业、课件和待办标题会自动发送给 DeepSeek 翻译。自测、摘要和问答也会发送相关内容，费用由你的 DeepSeek 账号承担。','Once unlocked, PolyFlow sends course, assignment, material and task titles to DeepSeek for automatic translation. Quizzes, summaries and chat send relevant content too. Your DeepSeek account is billed.') }}</p>
          <form class="private-calendar" @submit.prevent="updateKey()">
            <label class="field"><span>{{ t('个人 API 密钥','Personal API key') }}</span>
              <input type="password" v-model="key" required autocomplete="off" spellcheck="false" :placeholder="ig.deepseek.configured ? t('输入新密钥以替换', 'Enter a new key to replace it') : 'sk-…'" />
            </label>
            <div class="desktop-buttons">
              <button type="submit" class="btn ghost" :disabled="!key.trim() || !ig.reachable || savingKey">{{ t('保存并启用','Save and enable') }}</button>
              <button v-if="ig.deepseek.configured" type="button" class="btn ghost" :disabled="savingKey || !!state.aiBusy" @click="testDeepSeek()">{{ $t(state.aiBusy?.task === 'test' ? '测试中…' : '测试连接') }}</button>
              <button v-if="ig.deepseek.configured" type="button" class="btn danger" :disabled="!ig.reachable || savingKey" @click="updateKey(true)">{{ t('移除密钥','Remove key') }}</button>
            </div>
          </form>
          <p v-if="aiError" class="svc-error" role="alert">{{ message(aiError, 'Could not update the key. Check it and try again.') }}</p>
        </div>
      </article>
    </section>`
};
