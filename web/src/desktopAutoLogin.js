import { computed, onBeforeUnmount, ref, watch } from "vue";
import { api } from "./utils.js";
import { browserCanvasNeedsLogin, desktop, mobile, loadStatus, state } from "./store.js";
import { gradebook } from "./gradebook.js";

// Keep this guard outside the Settings view. Changing pages or refreshing
// status after a failed attempt must never submit the same password again.
export const autoLoginError = ref("");
export const autoLoginPaused = computed(() => Boolean(autoLoginError.value || state.integration.canvas.autoLoginPaused));
export const autoLoginCompleted = ref(0);
export const autoLoginArmed = computed(() => desktop && !mobile &&
  state.integration.canvas.source === "browser" && state.integration.canvas.credentialsSaved === true &&
  state.integration.canvas.autoLoginEnabled === true && !autoLoginPaused.value);
export const autoLoginBusy = computed(() => ["auto", "auto-refresh"].includes(state.canvasSync.connecting));
const failure = "自动登录未完成。请手动登录理大 Canvas。";

export function watchDesktopAutoLogin() {
  if (!desktop || mobile) return;
  const ig = state.integration;
  const cs = state.canvasSync;
  const online = ref(globalThis.navigator?.onLine !== false);
  const network = event => { online.value = event.type === "online"; };
  window.addEventListener("online", network);
  window.addEventListener("offline", network);
  onBeforeUnmount(() => {
    window.removeEventListener("online", network);
    window.removeEventListener("offline", network);
  });

  watch(() => online.value && ig.reachable && !ig.loading &&
    autoLoginArmed.value && browserCanvasNeedsLogin.value && !cs.requestLogin &&
    !cs.connecting && !cs.busy && !gradebook.syncingCanvas && !state.mailSync.connecting && !state.mailSync.busy,
  async ready => {
    if (!ready) return;
    cs.connecting = "auto";
    cs.error = cs.errorCode = null;
    try {
      // Only the desktop process can read the saved credentials. It opens
      // the school view if verification needs the user's attention.
      await api("./api/desktop/canvas/auto", { method: "POST" });
    } catch (error) {
      autoLoginError.value = error.message || failure;
    } finally {
      cs.connecting = "auto-refresh";
      try {
        await loadStatus();
        // A missing status or an unchanged expired session is not success.
        if (!ig.reachable || browserCanvasNeedsLogin.value || ig.canvas.source !== "browser") {
          autoLoginError.value ||= failure;
        } else if (!autoLoginPaused.value) autoLoginCompleted.value++;
      } finally {
        cs.connecting = false;
      }
    }
  }, { immediate: true, flush: "post" });
}
