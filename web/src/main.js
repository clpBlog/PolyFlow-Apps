import { createApp } from "vue";
import { phoneLogin } from "./components/PhoneConnections.js";
import { refreshPersonalSchedule } from "./personalSchedule.js";
import App from "./App.js";
import { state, privateServer, desktop, mobile, browserCanvasNeedsLogin, openPhoneLink, initRouter, applyTheme, loadStatus, syncCanvas, syncOutlook, needsLogin, outlookNeedsLogin, toast } from "./store.js";
import { initializeLanguage } from "./i18n.js";
import { installMotion } from "./motion.js";
import { enablePersonalTaskSync, refreshPersonalTasks, personalTasks } from "./personalTasks.js";

if (location.protocol === "file:") location.replace(`http://127.0.0.1:4173/${location.hash}`);

applyTheme();
initRouter();
if (privateServer) enablePersonalTaskSync(true);
const app = createApp(App);
initializeLanguage(app, state, personalTasks);
installMotion(app);
app.mount("#app");
// Refresh only in the foreground. Keep displaying the saved snapshot while
// the school is unreachable; never initiate an interactive login from a timer.
let lastAuto = 0;
function refreshPhoneCourses() {
  if (document.hidden || navigator.onLine === false || !state.integration.canvas.configured ||
      browserCanvasNeedsLogin.value || state.canvasSync.connecting || state.canvasSync.busy) return;
  if (Date.now() - lastAuto < 60_000) return;
  lastAuto = Date.now();
  return syncCanvas({ force: true, silent: true });
}

if (mobile) {
  window.addEventListener("polyflow-mobile-refresh", async e => {
    if (e.detail?.login) await phoneLogin(true);
    else await loadStatus();
    await Promise.all([refreshPersonalSchedule(), refreshPersonalTasks()]);
  });
  window.addEventListener("online", refreshPhoneCourses);
  document.addEventListener("visibilitychange", refreshPhoneCourses);
  document.addEventListener("click", e => {
    const link = e.target.closest?.("a[target='_blank'][href]");
    if (!link || e.defaultPrevented) return;
    e.preventDefault();
    openPhoneLink(link.href);
  });
}

loadStatus().then(() => {
  if (mobile) return refreshPhoneCourses();
  if (!privateServer || state.route !== "settings") return;
  const url = new URL(location.href);
  const connected = url.searchParams.get("connected");
  if (connected !== "canvas" && connected !== "outlook") return;
  url.searchParams.delete("connected");
  history.replaceState(history.state, "", url);
  if (!state.integration.reachable) return;
  if (connected === "canvas" && state.integration.canvas.source === "oauth" && !state.integration.canvas.oauthNeedsLogin) {
    toast("学校 Canvas 已授权");
  } else if (connected === "outlook" && state.integration.outlook.source === "graph" && !state.integration.outlook.needsLogin) {
    toast("学校 Outlook 已授权");
  }
});

document.addEventListener("click", () => (state.profileMenu = false));
setInterval(() => {
  if (mobile) return refreshPhoneCourses();
  if (desktop && state.canvasSync.connecting) return;
  if (privateServer) return loadStatus();
  if (state.integration.canvas.configured && !state.canvasSync.connecting && !needsLogin.value) syncCanvas({ silent: true });
  if (state.integration.outlook.configured && !state.mailSync.connecting && !outlookNeedsLogin.value) syncOutlook({ silent: true });
}, (mobile ? 15 : 5) * 60 * 1000);

if (!desktop && "serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
}
