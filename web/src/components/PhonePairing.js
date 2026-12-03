import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { state } from "../store.js";
import { api } from "../utils.js";
import Icon from "./Icon.js";

export default {
  components: { Icon },
  setup() {
    const t = (zh, en) => state.preferences.language === "en" ? en : zh;
    const expanded = ref(false);
    const info = ref({});
    const address = ref("");
    const busy = ref(false);
    const failed = ref(false);
    const ended = ref(false);
    const phase = computed(() => info.value.state);
    const buttonLabel = computed(() => {
      if (failed.value) return t("检查手机连接", "Check phone connection");
      if (phase.value === "paired") return t("手机已连接", "Phone connected");
      if (phase.value === "pending") return t("确认手机连接", "Confirm phone");
      if (phase.value === "waiting") return t("等待手机扫码", "Waiting for scan");
      return t("连接手机", "Connect phone");
    });
    const expires = computed(() => info.value.expiresAt
      ? new Date(info.value.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : "");

    let timer, request;
    async function update(body) {
      if (busy.value) return;
      // An older status check must never restore an invitation after Stop.
      clearTimeout(timer);
      request?.abort();
      const current = request = new AbortController();
      busy.value = Boolean(body);
      try {
        const next = await api("./api/desktop/phone", {
          method: body ? "POST" : "GET", body, signal: current.signal
        });
        if (current.signal.aborted) return;
        if (!["off", "waiting", "pending", "paired"].includes(next.state)) throw new Error();
        if (next.state === "pending" && !/^\d{6}$/.test(next.code)) throw new Error();
        if (next.state === "waiting" && !next.qr?.startsWith("data:image/svg+xml;base64,")) throw new Error();

        failed.value = false;
        if (next.state === "pending" && next.code !== info.value.code) expanded.value = true;
        if (next.state !== "off" || body) ended.value = false;
        if (next.state === "off" && !body && phase.value && phase.value !== "off") ended.value = true;
        if (!next.addresses?.includes(address.value)) address.value = next.addresses?.[0] || "";
        info.value = next;
        if (next.state !== "off") {
          timer = setTimeout(() => update(), next.state === "paired" ? 5000 : 1500);
        }
      } catch {
        if (!current.signal.aborted) failed.value = true;
      } finally {
        if (!current.signal.aborted) busy.value = false;
      }
    }

    function toggle() {
      expanded.value = !expanded.value;
      if (expanded.value) update();
    }

    onMounted(() => update());
    onBeforeUnmount(() => {
      clearTimeout(timer);
      request?.abort();
    });
    return { t, expanded, buttonLabel, toggle, info, phase, address, busy, failed, ended, expires, update };
  },
  template: /* html */ `
    <section id="phone-link" v-if="expanded" class="dash-panel phone-link" aria-labelledby="phone-title">
      <header>
        <h2 id="phone-title">{{ t('连接自己的手机', 'Connect your own phone') }}</h2>
        <button type="button" class="link" @click="toggle">
          {{ phase === 'off' || !phase ? t('收起', 'Hide') : t('收起并保持连接', 'Hide and keep active') }}
        </button>
      </header>
      <p class="phone-link-scope">{{ t('配对后，两端可增删和修改个人日程及待办（含课程和备注）。手机可接收电脑的邮件副本，在手机上改动副本不会影响电脑。', 'Both devices can add, edit and delete personal events and tasks, including course labels and notes. Your phone can receive copies of mail. Changes to the copies stay on the phone.') }}</p>

      <div v-if="failed" role="alert">
        <p>{{ t('未能确认连接状态。请重试，或退出 PolyFlow 以停止共享。', 'Could not confirm connection status. Try again or quit PolyFlow to stop sharing.') }}</p>
        <div class="phone-link-actions">
          <button type="button" class="btn ghost" :disabled="busy" @click="update()">{{ t('重试', 'Retry') }}</button>
          <button type="button" class="btn danger phone-link-stop" :disabled="busy" @click="update({ action: 'stop' })">{{ t('停止共享', 'Stop sharing') }}</button>
        </div>
      </div>
      <p v-else-if="!phase" role="status">{{ t('正在检查网络…', 'Checking network…') }}</p>
      <div v-else-if="phase === 'off'">
        <p v-if="ended" role="status">{{ t('共享已结束。重新扫码即可连接。', 'Sharing ended. Scan a new code to reconnect.') }}</p>
        <p>{{ t('把手机和电脑连到同一家庭 Wi-Fi 或个人热点，保持 PolyFlow 开启。', 'Connect both devices to the same home Wi-Fi or personal hotspot. Keep PolyFlow open.') }}</p>
        <p class="phone-link-caution"><Icon name="alert" :size="15" />
          {{ t('只在可信的私人网络开启共享。请勿使用校园网或公共 Wi-Fi。', 'Share only on a trusted private network. Avoid campus and public Wi-Fi.') }}
        </p>
        <p v-if="!address" role="status">{{ t('没有找到可用的局域网。联网后请刷新。', 'No private network found. Connect and refresh.') }}</p>
        <div class="phone-link-actions">
          <label v-if="info.addresses?.length > 1">{{ t('电脑网络地址', 'Computer address') }}
            <select v-model="address" :disabled="busy">
              <option v-for="ip in info.addresses" :key="ip" :value="ip">{{ ip }}</option>
            </select>
          </label>
          <button v-if="address" type="button" class="btn primary phone-link-start" :disabled="busy" @click="update({ action: 'start', address })">
            {{ t('网络可信，显示二维码', 'I trust this network · Show QR code') }}
          </button>
          <button type="button" class="btn ghost" :disabled="busy" @click="update()">{{ t('刷新网络', 'Refresh networks') }}</button>
        </div>
      </div>
      <div v-else class="phone-link-active">
        <img v-if="phase === 'waiting'" class="phone-link-qr" :src="info.qr" :alt="t('手机配对二维码', 'QR code to pair your phone')" />
        <div>
          <template v-if="phase === 'waiting'">
            <h3 role="status">{{ t('打开手机上的 PolyFlow 扫码', 'Scan with PolyFlow on your phone') }}</h3>
            <p>{{ t('手机扫码前，可勾选同步课件学习记录，也可单独申请账号代填或 DeepSeek 密钥。日程、待办和邮件无需勾选。', 'Before scanning, you can opt in to study sync, school sign-in or your DeepSeek key. All are optional for events, tasks and mail.') }}</p>
            <p>{{ t('请勿分享二维码。邀请 5 分钟内有效。', 'Keep the QR code private. The invitation lasts 5 minutes.') }}</p>
            <details>
              <summary>{{ t('手机连不上？', 'Trouble connecting?') }}</summary>
              <p>{{ t('确认两台设备连到同一网络，电脑允许 PolyFlow 访问专用网络。也可取消邀请，换一个电脑网络地址或个人热点重试。', 'Check that both devices are on the same network and PolyFlow has permission to use the private network. You can also cancel and try another address or a personal hotspot.') }}</p>
            </details>
          </template>
          <template v-else-if="phase === 'pending'">
            <h3 role="status">{{ t('核对手机上的六位数字', 'Compare the six digits on your phone') }}</h3>
            <strong class="phone-link-code">{{ info.code }}</strong>
            <p>{{ t('核对自己的手机后，在电脑确认框中选择允许发送的项目。学校账号密码仅用于一次登录。DeepSeek 密钥由手机确认后保存，使用费用由你的账号承担。两项均加密传送一次，不同步后续更改或登录状态。', 'Match the digits on your own phone, then choose what to send in the computer’s confirmation dialog. School credentials are for one sign-in. Your phone confirms before storing the DeepSeek key. Usage is billed to your account. Both transfers are encrypted and one-time. Later changes and login sessions stay separate.') }}</p>
          </template>
          <template v-else>
            <h3 role="status">{{ t('手机已连接', 'Phone connected') }}</h3>
            <p>{{ info.study ? t('已允许同步课件学习记录，进度和冲突请在手机上查看。', 'Study sync allowed. Check progress and conflicts on your phone.') : t('这次没有共享课件学习记录。', 'Study records are private for this connection.') }}</p>
            <p>{{ t('个人日程与待办可双向同步。请保持同网并打开 PolyFlow。连接最长 1 小时。', 'Personal events and tasks sync both ways. Stay on the same network and keep PolyFlow open. Access lasts up to 1 hour.') }}</p>
          </template>
          <p v-if="expires" class="phone-link-time"><Icon name="clock" :size="14" />{{ t('到期时间（电脑本地时间）', 'Expires at computer local time') }} {{ expires }}</p>
          <div class="phone-link-actions">
            <button v-if="phase === 'pending'" type="button" class="btn primary phone-link-approve" :disabled="busy" @click="update({ action: 'approve', code: info.code })">
              {{ t('数字一致，允许连接', 'Digits match · Allow') }}
            </button>
            <button type="button" class="btn danger phone-link-stop" :disabled="busy" @click="update({ action: 'stop' })">
              {{ phase === 'waiting' ? t('取消邀请', 'Cancel invitation') : phase === 'pending' ? t('拒绝连接', 'Decline') : t('断开手机', 'Disconnect phone') }}
            </button>
          </div>
        </div>
      </div>
    </section>
  `
};
