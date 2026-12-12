import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import Icon from "./Icon.js";
import StudyMemory, { memoryPath } from "./StudyMemory.js";
import { memoryCommand, selectMemory } from "../studyMemory.js";
import { state, privateServer, desktop, mobile as phone, go, open, openMail, requestAi } from "../store.js";
import { api } from "../utils.js";
import { addPersonalTask, personalTasks, taskBusy } from "../personalTasks.js";
import { addPersonalSchedule, personalSchedule, scheduleBusy } from "../personalSchedule.js";
import { makeTranslator } from "../i18n.js";
import { createConversation, projectLocalContext, safeMaterialHref, scopeOptions, sourceKinds } from "../workspaceCopilot.js";

const notices = {
  stopped: phone ? "已忽略回答，请求可能仍会计费。" : "已停止生成，可以编辑后再问。", cleared: "对话记录已清空。", added: "已加入我的待办。", scheduleAdded: "已加入我的日程。"
};
const failures = {
  load: "暂时无法载入对话记录。", settings: "更改未能保存，请重新载入。",
  conflict: desktop ? "对话已更新，请重试。" : "另一台设备更新了对话。请使用最新记录重试。", login: "登录已过期，请重新登录。",
  ask: "这次回答未能完成，可以重试上一问。", limit: "请求较多，请稍后重试。",
  save: desktop ? "回答未能保存，请重试。" : "回答已保留在这里，尚未同步到其他设备。", task: "待办同步未完成，可以安全重试。", schedule: "日程同步未完成，可以安全重试。",
  aiKey: "请在连接与设置中检查 DeepSeek 密钥。", aiDenied: "DeepSeek 拒绝了请求，请检查密钥和权限。",
  aiBalance: "DeepSeek 账号余额不足。", aiOffline: "无法连接 DeepSeek，请检查网络后重试。",
  unconfigured: "请在连接与设置中配置 DeepSeek。"
};
const quickPrompts = [
  ["flag", "梳理近期截止作业与今天最该做的事"],
  ["calendar", "帮我定制今天几点到几点的详细学习日程"],
  ["folder", "帮我在课程资料里找讲义或大纲"],
  ["mail", "结合邮件与课程，这周有哪些待处理事项？"]
];
const routeLabels = {
  home: "今日概览", assignments: "作业与测验", materials: "课程资料", calendar: "日程日历", grades: "成绩与算分",
  inbox: "重点邮件", "mail-reader": "邮件轻读", settings: "连接与设置"
};

// Render a small, text-only subset of Markdown. Document links come exclusively
// from authenticated source chips, never from markup in an AI answer.
export function answerLines(text) {
  return text.split(/\r?\n/).map(raw => {
    const trimmed = raw.trim();
    const heading = /^#{1,4}\s+/.exec(trimmed);
    const bullet = /^(?:[-*•]\s+|\d{1,3}[.)、]\s*)/.exec(trimmed);
    const content = trimmed.slice((heading || bullet)?.[0].length || 0);
    return { heading: !!heading, bullet: bullet?.[0].trim() || "", parts: content.split(/(\*\*[^*]+\*\*)/g)
      .filter(Boolean).map(part => part.startsWith("**") && part.endsWith("**")
        ? { text: part.slice(2, -2), bold: true } : { text: part, bold: false }) };
  });
}

export default {
  name: "WorkspaceCopilot", components: { Icon, StudyMemory },
  props: { visible: Boolean }, emits: ["close"],
  setup(props, { emit }) {
    const panel = ref(null), input = ref(null), thread = ref(null), confirmClear = ref(false);
    const translate = makeTranslator(state);
    const media = window.matchMedia?.("(max-width: 700px)");
    const mobile = ref(!!media?.matches);
    const changeDisplay = event => { mobile.value = event.matches; };
    const uncheckedSchedule = reactive(new Set());
    const conversation = createConversation({
      request: (path, options) => path.endsWith("/ask") ? requestAi(path, options) : api(path, options),
      route: () => state.route, language: () => state.preferences.language === "en" ? "en" : "zh",
      context: phone ? () => ({ completed: [...state.completed], saved: [...state.saved] })
        : privateServer ? null : scope => projectLocalContext(state, personalTasks.value, scope, personalSchedule.value),
      addTask: addPersonalTask, addSchedule: addPersonalSchedule
    });
    const { model } = conversation;
    const aiReady = computed(() => state.integration.loading || !!state.integration.deepseek.configured);
    const locked = computed(() => model.revision < 0 || !!model.busy || !!model.pending);
    const memoryOpen = ref(false), initialMemory = ref(""), book = ref(null);
    const memoryFailed = ref(false), useMemory = ref(false);
    const command = computed(() => memoryCommand(model.draft));
    const memoryCount = computed(() => !book.value || command.value ? 0 :
      selectMemory(book.value, state.courses, { memory:book.value, scope:model.scope, question:model.draft }).length);
    let generation = 0;
    async function reloadMemory() {
      const token = ++generation;
      book.value = null;
      memoryFailed.value = useMemory.value = false;
      if (!props.visible || !desktop) return;
      try {
        const current = await api(memoryPath);
        if (token === generation) book.value = current;
      } catch { if (token === generation) memoryFailed.value = true; }
    }
    watch([() => props.visible, () => state.integration.canvas.connectionId, () => state.integration.canvas.configured], () => {
      initialMemory.value = "";
      memoryOpen.value = false;
      reloadMemory();
    }, { immediate:true });
    watch([() => model.scope, () => model.draft], () => { useMemory.value = false; }, {flush:"sync"});
    function editMemory(text = "") {
      initialMemory.value = text;
      useMemory.value = confirmClear.value = false;
      memoryOpen.value = true;
    }
    function backToChat() {
      memoryOpen.value = false;
      initialMemory.value = "";
      scrollBottom();
    }
    function submit() {
      if (model.busy || model.pending) return;
      if (desktop && command.value) {
        editMemory(model.draft.trim().slice(command.value.length).trim());
        model.draft = "";
        return;
      }
      if (aiReady.value) return conversation.ask(model.draft, useMemory.value && memoryCount.value ? book.value : null);
    }
    const messages = computed(() => {
      if (!model.pending) return model.messages;
      return [...model.messages, model.pending.user, ...(model.pending.reply ? [model.pending.reply] : [])];
    });
    const suggestions = computed(() => quickPrompts.map(([icon, label], i) => ({
      icon, text: i === 2 && state.materials.length
        ? translate("帮我在 {0} 份课件里找某门课的讲义或大纲", state.materials.length) : translate(label)
    })));
    const scheduleKey = (m, i) => m.id + ":" + i;
    const pendingScheduleIndices = m => (m.suggestedSchedule || []).map((_, i) => i).filter(i => !m.suggestedSchedule[i].added);
    const isScheduleChecked = (m, i) => !m.suggestedSchedule?.[i]?.added && !uncheckedSchedule.has(scheduleKey(m, i));
    const selectedScheduleIndices = m => pendingScheduleIndices(m).filter(i => !uncheckedSchedule.has(scheduleKey(m, i)));
    function toggleSchedulePick(m, i) {
      const k = scheduleKey(m, i);
      if (uncheckedSchedule.has(k)) uncheckedSchedule.delete(k);
      else uncheckedSchedule.add(k);
    }
    function toggleAllSchedule(m) {
      const pending = pendingScheduleIndices(m);
      const allChecked = pending.every(i => !uncheckedSchedule.has(scheduleKey(m, i)));
      for (const i of pending) {
        const k = scheduleKey(m, i);
        if (allChecked) uncheckedSchedule.add(k);
        else uncheckedSchedule.delete(k);
      }
    }
    function openAddedSchedule() {
      const date = model.lastScheduleDate;
      if (mobile.value) close(false);
      go("calendar", date ? { date } : {});
    }
    function close(restoreFocus = true) { emit("close", { restoreFocus }); }
    async function scrollBottom() {
      await nextTick();
      if (thread.value) thread.value.scrollTop = thread.value.scrollHeight;
    }
    watch(() => props.visible, async show => {
      if (!show) { confirmClear.value = false; return; }
      await nextTick();
      (mobile.value ? panel.value : input.value)?.focus({ preventScroll: true });
      await conversation.load();
      if (props.visible) await scrollBottom();
    }, { immediate: true });
    watch(() => [model.pending?.user.id, model.pending?.reply?.id], () => {
      if (props.visible && model.pending) scrollBottom();
    });
    function trapFocus(event) {
      if (!mobile.value || event.key !== "Tab") return;
      const targets = [...panel.value.querySelectorAll('button:not(:disabled),a[href],select:not(:disabled),input:not(:disabled),textarea:not(:disabled),summary')]
        .filter(el => el.getClientRects().length);
      const first = targets[0], last = targets.at(-1);
      if (!first) return;
      if (event.shiftKey && [first, panel.value].includes(document.activeElement)) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    }
    function chooseScope(event) {
      const value = event.target.value;
      event.target.value = model.scope;
      conversation.setScope(value);
    }
    function keySend(event) {
      if (!event.isComposing && (event.metaKey || event.ctrlKey) && event.key === "Enter" && (aiReady.value || command.value)) {
        event.preventDefault(); submit();
      }
    }
    function materialLink(source) {
      if (desktop) return "";
      if (source.kind === "material" && source.recordId && state.materials.some(m => m.id === source.recordId)) return "";
      return source.kind === "material" ? safeMaterialHref(source.href, state.integration.canvas.baseUrl) : "";
    }
    function follow(source) {
      const id = source.recordId;
      if (!id || !Object.hasOwn(sourceKinds, source.kind)) return;
      close(false);
      if (source.kind === "assignment") open("assignment", id);
      else if (source.kind === "course") go("assignments", { course: source.courseId || id, filter: "all" });
      else if (source.kind === "material") {
        if (state.materials.some(m => m.id === id)) open("material", id);
        else go("materials", source.courseId ? { course: source.courseId } : { query: source.title });
      }
      else if (source.kind === "mail") {
        if (source.route === "mail-reader") go("mail-reader", { mail: id });
        else if (state.mails.some(m => m.id === id)) openMail(id);
        else go("inbox");
      } else if (source.kind === "task") go("home", { task: id });
      else go("calendar", source.date ? { date: source.date } : {});
    }
    const shortcut = /Mac|iPhone|iPad/.test(navigator.platform || "") ? "⌘" : "Ctrl";
    async function clearHistory() { confirmClear.value = false; await conversation.clear(); input.value?.focus(); }
    function configure() { close(false); if (phone) open("deepseek"); else go("settings"); }
    onMounted(() => media?.addEventListener("change", changeDisplay));
    onBeforeUnmount(() => { media?.removeEventListener("change", changeDisplay); conversation.stop(); });
    return {
      memoryOpen, initialMemory, book, memoryFailed, useMemory, memoryCount, command, editMemory, reloadMemory, backToChat, submit,
      ...conversation, scopeOptions, sourceKinds, answerLines, safeKind: s => sourceKinds[s.kind] || ["来源", "file"],
      panel, input, thread, confirmClear, messages, suggestions, aiReady, locked, mobile, shortcut, taskBusy, scheduleBusy,
      currentPage: computed(() => routeLabels[state.route] || routeLabels.home),
      activeIcon: computed(() => scopeOptions.find(o => o.id === model.scope)?.icon || "layers"),
      desktop, phone, notices, failures, chooseScope, materialLink, follow, close, keySend, trapFocus, configure, clearHistory,
      pendingScheduleIndices, isScheduleChecked, selectedScheduleIndices, toggleSchedulePick, toggleAllSchedule, openAddedSchedule
    };
  },
  template: `
    <Transition name="copilot-slide">
      <aside v-if="visible" id="workspace-copilot" ref="panel" role="dialog" :aria-modal="mobile ? 'true' : 'false'"
        aria-labelledby="copilot-title" tabindex="-1" class="copilot-panel" @keydown="trapFocus">
        <header class="copilot-head">
          <span class="copilot-mark"><Icon name="sparkles" :size="25"/></span>
          <div class="copilot-heading"><h2 id="copilot-title">{{ $t('问问工作台助手') }}</h2>
            <span><i></i>{{ $t('当前页面') }} · {{ $t(currentPage) }}</span></div>
          <button type="button" class="copilot-icon-btn" :title="$t('关闭助手')" :aria-label="$t('关闭助手')" @click="close()"><Icon name="close" :size="19"/></button>
        </header>
        <StudyMemory v-if="memoryOpen" :book="book" :failed="memoryFailed" :initial="initialMemory"
          @changed="book = $event" @reload="reloadMemory" @back="backToChat" />
        <template v-else>
        <div class="copilot-toolbar">
          <label><span>{{ $t('参考范围') }}</span><span class="copilot-scope-wrap"><Icon :name="activeIcon" :size="14"/>
            <select class="copilot-scope" :aria-label="$t('参考范围')" :value="model.scope" :disabled="locked"
              @change="chooseScope">
              <option v-for="s in scopeOptions" :key="s.id" :value="s.id">{{ $t(s.label) }}</option>
            </select><Icon name="chevron" :size="12"/></span></label>
          <button type="button" class="copilot-quiet" :disabled="!!model.busy || !messages.length" :aria-expanded="confirmClear"
            @click="confirmClear = !confirmClear"><Icon name="trash" :size="14"/>{{ $t('清空对话') }}</button>
        </div>
        <div v-if="desktop" class="copilot-memory-bar">
          <button type="button" class="copilot-quiet" @click="editMemory()"><Icon name="book" :size="14"/>{{ $t('学习记忆') }}<span v-if="book?.items.length">{{ book.items.length }}</span></button>
          <label v-if="memoryCount"><input type="checkbox" v-model="useMemory" :disabled="locked">{{ $t('本次向 DeepSeek 附上 {0} 条记忆', memoryCount) }}</label>
          <small v-else-if="model.scope === 'life'">{{ $t('此范围不使用学习记忆') }}</small>
          <small v-else>{{ $t('输入“记住…”可在本机保存') }}</small>
        </div>
        <div v-if="confirmClear" class="copilot-confirm" role="group" :aria-label="$t('确认清空对话')">
          <strong>{{ $t(desktop ? '清空这段对话？' : '清空所有设备上的这段对话？') }}</strong>
          <div><button type="button" @click="confirmClear=false">{{ $t('取消') }}</button>
            <button class="copilot-confirm-clear" type="button" @click="clearHistory">{{ $t('确认清空') }}</button></div>
        </div>
        <div class="copilot-thread" ref="thread" role="log" :aria-label="$t('工作台对话')" aria-live="polite">
          <div v-if="!messages.length && model.revision < 0 && model.busy === 'load'" class="copilot-loading"><Icon name="refresh" :size="16" class="spin"/>{{ $t('正在载入对话…') }}</div>
          <div v-else-if="!messages.length" class="copilot-welcome">
            <span class="copilot-welcome-icon"><Icon name="sparkles" :size="30"/></span>
            <h3>{{ $t('今天想先理清什么？') }}</h3>
            <p>{{ $t('从课程、待办和邮件中查找答案，并回到原始记录。') }}</p>
            <div class="copilot-prompts"><button v-for="s in suggestions" type="button" :key="s.icon"
              :disabled="locked || !aiReady" @click="ask(s.text)"><Icon :name="s.icon" :size="16"/><span>{{ s.text }}</span><Icon name="chevron" :size="13"/></button></div>
          </div>
          <div v-else class="copilot-transcript">
            <article v-for="m in messages" :key="m.id" class="copilot-message" :class="'copilot-'+m.role">
              <template v-if="m.role === 'user'">
                <p class="copilot-question">{{ m.content }}</p>
                <button v-if="desktop" type="button" class="copilot-quiet" @click="editMemory(m.content)">{{ $t('记住这条') }}</button>
              </template>
              <template v-else>
                <div class="copilot-byline"><span><Icon name="sparkles" :size="13"/></span>PolyFlow <small v-if="m.memoryUsed">{{ $t('已参考学习记忆') }}</small></div>
                <div class="copilot-answer"><p v-for="(line,n) in answerLines(m.content)" :key="n" :class="{heading:line.heading,spacer:!line.parts.length,bullet:line.bullet}">
                  <span v-if="line.bullet" class="copilot-bullet">{{ ['-','*','•'].includes(line.bullet) ? '•' : line.bullet }}</span><span>
                    <component v-for="(part,p) in line.parts" :key="p" :is="part.bold ? 'strong' : 'span'">{{ part.text }}</component></span>
                </p></div>
                <section v-if="m.sources?.length" class="copilot-citations"><h4><Icon name="link" :size="13"/>{{ $t('参考来源') }}<small>{{ m.sources.length }}</small></h4>
                  <div><component v-for="s in m.sources" :key="s.id" class="copilot-source" :is="materialLink(s)?'a':'button'"
                    :type="materialLink(s)?null:'button'" :href="materialLink(s)||null" :target="materialLink(s)?'_blank':null"
                    :rel="materialLink(s)?'noopener noreferrer':null" :title="[s.title,s.subtitle,s.course].filter(Boolean).join(' · ')"
                    @click="!materialLink(s) && follow(s)"><Icon :name="safeKind(s)[1]" :size="14"/>
                    <span class="copilot-source-kind">{{ $t(safeKind(s)[0]) }}</span><span class="copilot-source-title">{{ $t(s.title) }}</span><Icon :name="materialLink(s)?'external':'chevron'" :size="11"/></component></div>
                </section>
                <section v-if="m.suggestedSchedule?.length" class="copilot-actions copilot-schedule-section">
                  <div class="copilot-section-head">
                    <h4><Icon name="calendar" :size="13"/>{{ $t('建议日程') }}<small>{{ m.suggestedSchedule.length }}</small></h4>
                    <div v-if="pendingScheduleIndices(m).length" class="copilot-schedule-tools">
                      <button type="button" class="copilot-select-toggle" :disabled="locked || scheduleBusy" @click="toggleAllSchedule(m)">{{ $t(selectedScheduleIndices(m).length === pendingScheduleIndices(m).length ? '取消全选' : '全选') }}</button>
                      <button type="button" class="copilot-batch-schedule" :disabled="locked || scheduleBusy || !selectedScheduleIndices(m).length" @click="addScheduleSuggestions(m, selectedScheduleIndices(m))"><Icon name="plus" :size="12"/>{{ $t('加入所选 ({0})', selectedScheduleIndices(m).length) }}</button>
                    </div>
                  </div>
                  <div class="copilot-suggestion copilot-schedule-card" v-for="(slot,i) in m.suggestedSchedule" :key="i" :class="{added:slot.added}">
                    <label class="work-check copilot-sched-check"><input type="checkbox" :checked="slot.added || isScheduleChecked(m,i)" :disabled="locked || scheduleBusy || !!slot.added" :aria-label="$t('选择日程 '+slot.title)" @change="toggleSchedulePick(m,i)"><span><Icon name="check" :size="12"/></span></label>
                    <div class="copilot-task-text">
                      <div class="copilot-sched-meta"><span class="copilot-sched-time"><Icon name="clock" :size="11"/>{{ slot.start }}–{{ slot.end }}</span><small>{{ slot.date }}<template v-if="slot.course"> · {{ $t(slot.course) }}</template></small></div>
                      <strong>{{ slot.title }}</strong>
                      <p v-if="slot.note" class="copilot-sched-note">{{ slot.note }}</p>
                    </div>
                    <button type="button" class="copilot-add-task" :aria-pressed="!!slot.added" :disabled="locked || scheduleBusy || !!slot.added" @click="addScheduleSuggestions(m,[i])">
                      <Icon :name="slot.added?'check':'plus'" :size="13"/>{{ $t(slot.added?'已加日程':'加入日程') }}</button>
                  </div>
                </section>
                <section v-if="m.suggestedTasks?.length" class="copilot-actions"><h4>{{ $t('建议待办') }}</h4>
                  <div class="copilot-suggestion" v-for="(task,i) in m.suggestedTasks" :key="i">
                    <div class="copilot-task-text"><strong>{{ task.title }}</strong>
                      <small><template v-if="task.date">{{ task.date }} · </template>{{ $t(task.priority==='high'?'紧急':task.priority==='normal'?'重要':'普通') }}<template v-if="task.course"> · {{ $t(task.course) }}</template></small></div>
                    <button type="button" class="copilot-add-task" :aria-pressed="!!task.added" :disabled="locked || taskBusy || task.added" @click="addSuggestion(m,i)">
                      <Icon :name="task.added?'check':'plus'" :size="13"/>{{ $t(task.added?'已添加':'加入待办') }}</button>
                  </div>
                </section>
              </template>
            </article>
            <p v-if="model.busy === 'ask'" class="copilot-thinking"><Icon name="sparkles" :size="14"/>{{ $t('正在查找相关记录…') }}<i></i></p>
          </div>
        </div>
        <footer class="copilot-bottom">
          <div v-if="model.failure" class="copilot-feedback error" role="alert"><span>{{ $t(failures[model.failure]) }}</span><div>
            <button v-if="model.failure === 'login'" type="button" @click="configure">{{ $t('连接与设置') }}</button>
            <button v-else type="button" :disabled="!!model.busy" @click="retry">{{ $t(model.failure === 'conflict' && model.pending ? '以最新记录重新提问' : model.failure === 'save' ? '重试保存' : model.pending ? '重试上一问' : '重新载入') }}</button>
            <button v-if="model.pending" type="button" :disabled="!!model.busy" @click="dismissPending">{{ $t('返回编辑') }}</button></div></div>
          <div v-else-if="!aiReady" class="copilot-feedback" role="status"><span>{{ $t('请在连接与设置中配置 DeepSeek。') }}</span><button type="button" @click="configure">{{ $t('连接与设置') }}</button></div>
          <div v-else-if="model.notice" class="copilot-feedback" role="status"><span>{{ $t(notices[model.notice]) }}</span><button v-if="model.notice === 'scheduleAdded'" type="button" @click="openAddedSchedule">{{ $t('查看日历') }} →</button></div>
          <details v-if="messages.length && !model.pending" class="copilot-more-prompts"><summary><Icon name="sparkles" :size="13"/>{{ $t('快捷提问') }}</summary>
            <div class="copilot-prompts"><button v-for="s in suggestions" :key="s.icon" type="button" :disabled="locked || !aiReady"
              @click="$event.currentTarget.closest('details').open=false;ask(s.text)"><Icon :name="s.icon" :size="14"/>{{ s.text }}</button></div></details>
          <small v-if="phone">{{ $t('提问会将问题、近期对话和相关标题、时间与状态发送给 DeepSeek，按你的账号计费。') }}</small>
          <form class="copilot-composer" @submit.prevent="submit">
            <textarea ref="input" rows="2" maxlength="3000" :readonly="!!model.pending" v-model="model.draft"
              :aria-label="$t('向工作台助手提问')" :placeholder="$t('问问课程、截止日期，或让我按时间段定制日程…')" @keydown="keySend"></textarea>
            <div><small v-if="!phone">{{ shortcut }} + Enter</small>
              <button v-if="model.busy === 'ask'" class="copilot-stop" type="button" @click="stop"><i></i>{{ $t(phone ? '忽略本次回答' : '停止生成') }}</button>
              <button v-else class="copilot-send" type="submit" :disabled="locked || (!aiReady && !(desktop && command)) || !model.draft.trim()"><Icon name="arrow" :size="15"/>{{ $t(desktop && command ? '确认记忆' : '发送') }}</button></div>
          </form>
        </footer>
        </template>
      </aside>
    </Transition>`
};
