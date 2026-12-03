import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import Icon from "./Icon.js";
import DesktopPdf from "./DesktopPdf.js";
import { CourseTag } from "./ui.js";
import { materialType } from "./MaterialCard.js";
import { autoLoginArmed, autoLoginBusy, autoLoginCompleted } from "../desktopAutoLogin.js";
import { close, desktop, mobile, open, requestAi, state, syncCanvas, toast, toggleSaved } from "../store.js";
import { saveSchoolLoginCredentials, schoolLoginState } from "../schoolLogin.js";
import { api } from "../utils.js";

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (!n) return "";
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  return Math.max(1, Math.round(n / 1024)) + " KB";
}

// Keep unsaved drafts across closing/reopening the reader in the same app
// session. They never enter the AI request or the sync data until saved.
const drafts = new Map();
const ownerOf = () => state.integration.canvas.connectionId || "";
function makeDraft(id, note = "") {
  const owner = ownerOf(), key = JSON.stringify([owner,id]);
  return drafts.get(key) || reactive({ owner, id, key, text: note, base: note, remote: null, saving: false, error: "", saved: false });
}
function retainDraft(draft) {
  if (!desktop) return;
  if (draft.saving || draft.remote !== null || draft.text !== draft.base) drafts.set(draft.key, draft);
  else if (drafts.get(draft.key) === draft) drafts.delete(draft.key);
}
function acceptNote(draft, note) {
  if (draft.saving) return;
  if ((draft.text === draft.base && draft.remote === null) || draft.text === note) {
    draft.text = draft.base = note;
    draft.remote = null;
    draft.error = "";
  } else if (draft.base !== note) {
    draft.remote = note;
    draft.error = "";
  } else draft.remote = null;
  retainDraft(draft);
}

export default {
  name: "MaterialReaderModal",
  components: { Icon, CourseTag, DesktopPdf },
  props: { id: { type: String, required: true } },
  setup(props) {
    const m = computed(() => state.materials.find(item => item.id === props.id) || { id: props.id, title: "课程资料", course: "" });
    const saved = computed(() => state.saved.has(props.id));
    const t = (zh, en) => state.preferences.language === "en" ? en : zh;
    const downloading = ref(false);
    const question = ref(""), asking = ref(false);
    const chat = computed(() => (doc.value?.chat || []).slice(-8));
    const language = computed(() => state.preferences.language === "en" ? "en" : "zh");
    const studyBody = () => ({ id: props.id, language: language.value,
      ...(desktop && doc.value?.version ? {version: doc.value.version} : {}) });
    const studyChanged = ref(0);
    const studyLoading = ref(false);
    const answerSaving = ref(false);
    const studyBusy = computed(() => loading.value || studyLoading.value || note.value.saving ||
      aiLoading.value || quizLoading.value || asking.value || answerSaving.value);
    const studyLanguage = ref(language.value);
    const canEditStudy = computed(() => !studyBusy.value && (!desktop || studyLanguage.value === language.value));
    function stillHere() {
      const ctrl = inspectAbort, id = props.id, lang = language.value, version = doc.value?.version;
      return () => id === props.id && ctrl === inspectAbort && !ctrl?.signal.aborted &&
        doc.value?.version === version && lang === language.value;
    }
    async function askMaterial() {
      const text = question.value.trim();
      if (!desktop || !canEditStudy.value || !text) return;
      const current = stillHere();
      asking.value = true;
      try {
        const result = await requestAi("./api/materials/ask", {method:"POST",
          body:{...studyBody(),question:text}});
        if (!current()) return;
        doc.value.chat = (result.chat || [...chat.value, {question:text, answer:result.answer}]).slice(-8);
        if (question.value.trim() === text) question.value = "";
      } catch (e) {
        if (current()) {
          if (e.status === 409) studyChanged.value++;
          toast(e.message);
        }
      } finally { asking.value = false; }
    }
    async function saveToPhone() {
      if (downloading.value) return;
      downloading.value = true;
      try { await api("./api/materials/save", {method:"POST",body:{id:props.id}}); }
      catch (e) { toast(e.message); }
      finally { downloading.value = false; }
    }
    const kind = computed(() => materialType(m.value));
    const loading = ref(true);
    const error = ref("");
    const errorCode = ref("");
    const doc = ref(null);
    const tab = ref("parsed");
    const searchTerm = ref("");
    const aiLoading = ref(false);
    const aiError = ref("");
    const quizLoading = ref(false);
    const quizError = ref("");
    const userAnswers = reactive({});
    const note = ref(makeDraft(props.id));
    const noteText = computed({get: () => note.value.text, set: value => { note.value.text = value; }});
    const noteDirty = computed(() => note.value.text !== note.value.base || note.value.remote !== null);
    const schoolUsername = ref("");
    const schoolPassword = ref("");
    const isNarrow = window.matchMedia?.("(max-width: 720px)")?.matches || false;
    let inspectAbort = null;
    let aiAbort = null;
    let quizAbort = null;
    let noteTimer = null;

    const needsSchoolAuth = computed(() => desktop ? errorCode.value === "CANVAS_BROWSER_LOGIN_REQUIRED" :
      ["CANVAS_BROWSER_LOGIN_REQUIRED", "SCHOOL_LOGIN_UNCONFIGURED", "INVALID_SCHOOL_CREDENTIALS", "MATERIAL_SOURCE_UNAVAILABLE"].includes(errorCode.value)
    );

    const needsCourseSync = computed(() => mobile &&
      ["MATERIAL_LOCKED", "MATERIAL_METADATA", "MATERIAL_MISSING", "NOT_FOUND"].includes(errorCode.value));
    async function retry() {
      if (needsCourseSync.value) {
        if (state.canvasSync.busy) return;
        const ctrl = inspectAbort;
        await syncCanvas({ force: true });
        if (ctrl?.signal.aborted) return;
        if (state.integration.canvas.browserNeedsLogin) {
          errorCode.value = "CANVAS_BROWSER_LOGIN_REQUIRED";
          error.value = "请在手机上重新登录理大 Canvas。";
          return;
        }
      }
      await load(true);
    }
    function signIn() {
      state.integration.canvas.browserNeedsLogin = true;
      open("canvas");
    }

    async function submitSchoolLogin() {
      if (desktop || schoolLoginState.saving) return;
      const res = await saveSchoolLoginCredentials(schoolUsername.value.trim(), schoolPassword.value);
      if (res.ok) {
        schoolPassword.value = "";
        await load(true);
      }
    }

    const hasParsedContent = computed(() => {
      const d = doc.value;
      if (!d || (mobile && !d.hasText)) return false;
      return Boolean(d.slides?.length || d.pages?.length || d.blocks?.length);
    });

    const quizQuestions = computed(() => Array.isArray(doc.value?.quiz) ? doc.value.quiz : []);
    const quizScore = computed(() => {
      const qs = quizQuestions.value;
      let answered = 0;
      let correct = 0;
      qs.forEach((q, idx) => {
        if (userAnswers[idx] !== undefined) {
          answered++;
          if (userAnswers[idx] === q.answerIndex) correct++;
        }
      });
      return { total: qs.length, answered, correct };
    });

    const pdfUrl = computed(() => `./api/materials/file?id=${encodeURIComponent(props.id)}`);
    const downloadUrl = computed(() => `./api/materials/file?id=${encodeURIComponent(props.id)}&download=1`);
    const externalHref = computed(() => {
      const candidate = doc.value?.externalUrl || m.value?.source || "";
      try {
        const u = new URL(candidate);
        return u.protocol === "https:" && !u.username && !u.password ? u.href : "";
      } catch {
        return "";
      }
    });

    const sizeLabel = computed(() => formatSize(doc.value?.size));

    const filteredSlides = computed(() => {
      const slides = doc.value?.slides || [];
      const q = searchTerm.value.trim().toLowerCase();
      if (!q) return slides;
      return slides.filter(s =>
        [s.title, ...(s.bullets || []), s.notes || ""].join(" ").toLowerCase().includes(q)
      );
    });

    const filteredPages = computed(() => {
      const pages = doc.value?.pages || [];
      const q = searchTerm.value.trim().toLowerCase();
      if (!q) return pages;
      return pages.filter(p => String(p.text || "").toLowerCase().includes(q));
    });

    const filteredBlocks = computed(() => {
      const blocks = doc.value?.blocks || [];
      const q = searchTerm.value.trim().toLowerCase();
      if (!q) return blocks;
      return blocks.filter(b => {
        if (b.type === "table") return (b.rows || []).some(r => r.join(" ").toLowerCase().includes(q));
        return String(b.text || "").toLowerCase().includes(q);
      });
    });

    function restoreAnswers(answers) {
      for (const k of Object.keys(userAnswers)) delete userAnswers[k];
      quizQuestions.value.forEach((q, i) => {
        const n = answers?.[i];
        if (Number.isInteger(n) && n >= 0 && n < q.options.length) userAnswers[i] = n;
      });
    }
    function studyUrl(id, version = "") {
      return "./api/materials/study?" + new URLSearchParams({id, version, lang: language.value});
    }
    async function loadStudy() {
      if (!desktop || !doc.value || studyBusy.value) return;
      const current = stillHere(), change = studyChanged.value, draft = note.value, base = draft.base;
      studyLoading.value = true;
      try {
        const data = await api(studyUrl(props.id, doc.value.version));
        if (!current()) return;
        if (doc.value.version && data.version !== doc.value.version) {
          throw Error(t("课件版本已更改，请刷新课件。","This material changed. Refresh the file first."));
        }
        // Update only study fields. Keep the mounted PDF and its page position.
        for (const field of ["summary","quiz","answers","chat"]) doc.value[field] = data[field];
        restoreAnswers(data.answers);
        aiError.value = quizError.value = "";
        studyLanguage.value = language.value;
        if (typeof data.note === "string" && draft.base === base) acceptNote(draft, data.note);
        if (change === studyChanged.value) studyChanged.value = 0;
      } catch (e) { if (current()) toast(e.message); }
      finally { studyLoading.value = false; }
    }
    function studyUpdated(event) {
      if (!desktop || event.detail?.id !== props.id) return;
      studyChanged.value++;
      if (!noteDirty.value && !studyBusy.value) return loadStudy();
    }

    // A material can be the first request to reveal an expired session.
    // Verify it once per material, then retry only this still-open reader.
    let checkedExpiry = false;
    let retryAfterLogin = false;
    watch(autoLoginCompleted, () => {
      if (retryAfterLogin && !inspectAbort?.signal.aborted && needsSchoolAuth.value) load(true, true);
    });
    async function load(refresh = false, autoRetry = false) {
      retryAfterLogin = false;
      inspectAbort?.abort();
      const ctrl = new AbortController();
      inspectAbort = ctrl;
      loading.value = true;
      error.value = "";
      errorCode.value = "";
      try {
        const lang = language.value, base = note.value.base, change = studyChanged.value;
        const query = `id=${encodeURIComponent(props.id)}&lang=${lang}${refresh ? "&refresh=1" : ""}`;
        const data = await api(`./api/materials/inspect?${query}`, { signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        if (note.value.owner !== ownerOf() || note.value.id !== props.id) note.value = makeDraft(props.id);
        const preserveTab = doc.value && (autoRetry || noteDirty.value || note.value.saving);
        doc.value = data;
        studyLanguage.value = lang;
        if (change === studyChanged.value) studyChanged.value = lang !== language.value ? 1 : 0;
        restoreAnswers(data.answers);
        if (note.value.base === base || !preserveTab) acceptNote(note.value, data.note || "");
        if (!preserveTab) {
          if (data.canInlinePdf && (desktop || !isNarrow)) tab.value = "pdf";
          else tab.value = "parsed";
        }
      } catch (err) {
        if (ctrl.signal.aborted) return;
        error.value = err?.message || "暂时无法读取这份课件。";
        errorCode.value = err?.code || "";
        if (needsSchoolAuth.value && autoLoginArmed.value && !checkedExpiry) {
          checkedExpiry = retryAfterLogin = true;
          if (!state.canvasSync.connecting && globalThis.navigator?.onLine !== false) {
            await syncCanvas({ force: true, silent: true });
          }
        }
      } finally {
        if (inspectAbort === ctrl) loading.value = false;
      }
    }

    async function summarize() {
      if (!canEditStudy.value) return;
      const current = stillHere();
      aiAbort?.abort();
      const ctrl = new AbortController();
      aiAbort = ctrl;
      aiLoading.value = true;
      aiError.value = "";
      tab.value = "ai";
      try {
        const res = await requestAi("./api/materials/summarize", {
          method: "POST",
          body: studyBody(),
          signal: ctrl.signal
        });
        if (current() && !ctrl.signal.aborted && doc.value && res?.summary) {
          doc.value = { ...doc.value, summary: res.summary };
        }
      } catch (err) {
        if (current() && !ctrl.signal.aborted) {
          if (desktop && err.status === 409) studyChanged.value++;
          aiError.value = err?.message || "重点提炼未能完成，请重试。";
        }
      } finally {
        if (aiAbort === ctrl) aiLoading.value = false;
      }
    }

    async function startQuiz(regenerate = false) {
      if (!canEditStudy.value) return;
      const current = stillHere();
      tab.value = "quiz";
      if (!regenerate && quizQuestions.value.length) return;
      quizAbort?.abort();
      const ctrl = new AbortController();
      quizAbort = ctrl;
      quizLoading.value = true;
      quizError.value = "";
      try {
        const res = await requestAi("./api/materials/quiz", {
          method: "POST",
          body: { ...studyBody(), regenerate, ...(desktop ? { previousAnswers: answerList() } : {}) },
          signal: ctrl.signal
        });
        if (current() && !ctrl.signal.aborted && doc.value && Array.isArray(res?.quiz)) {
          doc.value = { ...doc.value, quiz: res.quiz, answers: res.answers };
          restoreAnswers(res.answers);
        }
      } catch (err) {
        if (current() && !ctrl.signal.aborted) {
          if (desktop && err.status === 409) studyChanged.value++;
          if (quizQuestions.value.length) toast(err.message);
          else quizError.value = err?.message || "自测题生成未能完成，请重试。";
        }
      } finally {
        if (quizAbort === ctrl) quizLoading.value = false;
      }
    }

    const answerList = () => quizQuestions.value.map((q,i) => userAnswers[i] ?? null);
    async function setAnswers(answers) {
      if (!canEditStudy.value) return;
      const previousAnswers = answerList();
      restoreAnswers(answers);
      if (!desktop) return;
      const current = stillHere(), quiz = quizQuestions.value;
      answerSaving.value = true;
      try {
        await api("./api/materials/answers", {method:"PUT", body:{...studyBody(), quiz, previousAnswers, answers}});
        if (current()) doc.value.answers = answers;
      } catch (e) {
        if (current()) {
          restoreAnswers(previousAnswers);
          if (e.status === 409) studyChanged.value++;
          toast(e.message);
        }
      } finally { answerSaving.value = false; }
    }
    function chooseOption(qIdx, optIdx) {
      if (userAnswers[qIdx] !== undefined) return;
      const answers = answerList();
      answers[qIdx] = optIdx;
      return setAnswers(answers);
    }
    function resetAnswers() {
      return setAnswers(quizQuestions.value.map(() => null));
    }

    async function saveDraft(draft) {
      if (draft.saving || draft.remote !== null || draft.base === draft.text || draft.owner !== ownerOf()) return;
      const text = draft.text;
      draft.saving = true;
      draft.error = "";
      retainDraft(draft);
      try {
        await api("./api/materials/note", {
          method:"PUT", body:{id:draft.id, note:text, ...(desktop ? {previous:draft.base} : {})}
        });
        draft.base = text;
        draft.saved = draft.text === text;
      } catch (e) {
        draft.error = e.message || t("笔记未保存。","Note not saved.");
        if (desktop && e.status === 409 && draft.owner === ownerOf()) {
          try {
            const data = await api(studyUrl(draft.id));
            if (typeof data.note === "string" && draft.owner === ownerOf()) {
              draft.remote = data.note;
              draft.error = "";
            }
          } catch { /* Keep the draft. The user can retry the guarded save. */ }
        }
      } finally {
        draft.saving = false;
        retainDraft(draft);
      }
      // Serialize edits made during a save, even if the reader just closed.
      if (!draft.error && draft.remote === null && draft.text !== text) return saveDraft(draft);
    }
    function flushNote() {
      clearTimeout(noteTimer);
      noteTimer = null;
      return saveDraft(note.value);
    }
    function resolveNote(keepMine) {
      const draft = note.value;
      if (draft.remote === null) return;
      draft.base = draft.remote;
      if (!keepMine) draft.text = draft.remote;
      draft.remote = null;
      draft.error = "";
      retainDraft(draft);
      if (keepMine) return flushNote();
    }
    function onNoteInput() {
      note.value.saved = false;
      retainDraft(note.value);
      clearTimeout(noteTimer);
      noteTimer = setTimeout(flushNote, 550);
    }

    function onKeydown(e) {
      if (e.key === "Escape") close();
    }

    watch(() => props.id, () => {
      if (noteTimer) flushNote();
      note.value = makeDraft(props.id);
      aiAbort?.abort();
      quizAbort?.abort();
      searchTerm.value = question.value = quizError.value = aiError.value = "";
      studyChanged.value = 0;
      doc.value = null;
      checkedExpiry = false;
      load(false);
    });

    watch(language, () => {
      if (desktop && doc.value) studyUpdated({detail:{id:props.id}});
    });
    onMounted(() => {
      if (desktop) window.addEventListener?.("polyflow-study-updated", studyUpdated);
      window.addEventListener?.("keydown", onKeydown);
      load(false);
    });
    onBeforeUnmount(() => {
      if (noteTimer) flushNote();
      window.removeEventListener?.("keydown", onKeydown);
      window.removeEventListener?.("polyflow-study-updated", studyUpdated);
      inspectAbort?.abort();
      aiAbort?.abort();
      quizAbort?.abort();
    });

    return {
      m, state, desktop, mobile, t, open, downloading, saveToPhone, question, chat, asking, askMaterial, autoLoginBusy, signIn, retry, needsCourseSync, saved, kind, loading, error, errorCode, doc, tab, searchTerm,
      aiLoading, aiError, quizLoading, quizError, quizQuestions, quizScore, userAnswers,
      noteText, note, noteDirty, resolveNote, studyChanged, studyBusy, canEditStudy, studyLoading, loadStudy, studyUpdated, answerSaving, resetAnswers,
      schoolUsername, schoolPassword, schoolLoginState, needsSchoolAuth,
      hasParsedContent, pdfUrl, downloadUrl, externalHref, sizeLabel,
      filteredSlides, filteredPages, filteredBlocks,
      load, summarize, startQuiz, chooseOption, onNoteInput, flushNote, submitSchoolLogin, toggleSaved, close
    };
  },
  template: /* html */ `
    <div class="scrim mat-scrim" @mousedown.self="close()">
      <div class="sheet mat-reader-sheet" role="dialog" aria-modal="true" :aria-label="$t(m.title)">
        <header class="mat-reader-head">
          <div class="mat-reader-title">
            <div class="mat-reader-badges">
              <CourseTag v-if="m.course" :course="m.course" :code="m.code" />
              <span class="mat-type-pill"><Icon :name="kind[1]" :size="13" />{{ $t(kind[0]) }}</span>
              <small v-if="doc?.pageCount">{{ $t('{0} 页', doc.pageCount) }}</small>
              <small v-if="sizeLabel">{{ sizeLabel }}</small>
              <small v-if="mobile && doc?.cached">{{ t('手机缓存','Cached') }}</small>
            </div>
            <h2>{{ $t(m.title) }}</h2>
          </div>
          <div class="mat-reader-actions">
            <button type="button" class="btn ghost mat-btn-sm" :aria-pressed="saved" @click="toggleSaved(m.id)">
              <Icon name="bookmark" :size="15" /><span>{{ $t(saved ? '已收藏' : '收藏') }}</span>
            </button>
            <button v-if="mobile && doc?.hasBinary" type="button" class="btn ghost mat-btn-sm" :disabled="downloading" @click="saveToPhone"><Icon name="download" :size="15"/>{{ t('存文件','Save file') }}</button>
            <button v-if="mobile && m.live" type="button" class="mat-refresh-btn" :disabled="studyBusy" :aria-label="t('更新课件','Refresh material')" @click="load(true)"><Icon name="refresh" :size="15" :class="{spin:loading}" /></button>
            <a v-if="doc?.hasBinary && !mobile" class="btn primary mat-btn-sm" :href="downloadUrl" download>
              <Icon name="download" :size="15" /><span>{{ $t('直接下载') }}</span>
            </a>
            <a v-if="externalHref && (!desktop || (!error && (doc?.canInlinePdf || hasParsedContent)))" class="btn ghost mat-btn-sm" :href="externalHref" target="_blank" rel="noopener noreferrer" :title="$t(mobile ? '在 Canvas 打开原页面' : desktop ? '在浏览器中打开' : '在 Canvas 打开原页面')">
              <Icon name="external" :size="14" /><span>{{ desktop && !mobile ? $t('在浏览器中打开') : 'Canvas' }}</span>
            </a>
            <button class="icon-btn mat-close" type="button" :aria-label="$t('关闭')" @click="close()"><Icon name="close" /></button>
          </div>
        </header>

        <div v-if="doc" class="mat-reader-bar">
          <div class="mat-tabs" role="tablist">
            <button v-if="doc.canInlinePdf" type="button" role="tab" :aria-selected="tab==='pdf'" :class="{on:tab==='pdf'}" @click="tab='pdf'">
              <Icon name="file" :size="14" />{{ mobile ? t('原页','PDF') : $t('原件预览 (PDF)') }}
            </button>
            <button v-if="hasParsedContent" type="button" role="tab" :aria-selected="tab==='parsed'" :class="{on:tab==='parsed'}" @click="tab='parsed'">
              <Icon name="book" :size="14" />{{ $t(desktop ? '正文' : 'Python 精读') }}
            </button>
            <button v-if="hasParsedContent || (desktop && doc.summary)" type="button" role="tab" :aria-selected="tab==='ai'" :class="{on:tab==='ai'}" @click="desktop || doc.summary ? (tab='ai') : summarize()">
              <Icon name="sparkles" :size="14" />{{ mobile ? t('重点','Key points') : $t('重点提炼') }}
            </button>
            <button v-if="hasParsedContent || (desktop && quizQuestions.length)" type="button" role="tab" :aria-selected="tab==='quiz'" :class="{on:tab==='quiz'}" @click="desktop ? (tab='quiz') : startQuiz(false)">
              <Icon name="task" :size="14" />{{ mobile ? t('自测','Quiz') : $t('AI 自测闪卡') }}
            </button>
            <button v-if="desktop && (hasParsedContent || chat.length)" type="button" role="tab" :aria-selected="tab==='ask'" :class="{on:tab==='ask'}" @click="tab='ask'">{{ t('问课件','Ask') }}</button>
            <button type="button" role="tab" :aria-selected="tab==='note'" :class="{on:tab==='note'}" @click="tab='note'">
              <Icon name="edit" :size="14" />{{ mobile ? t('笔记','Notes') : $t('随手笔记') }}<i v-if="noteText.trim()" class="mat-note-dot" aria-hidden="true"></i>
            </button>
          </div>
          <div v-if="!mobile || (tab==='parsed' && hasParsedContent)" class="mat-bar-right">
            <label v-if="tab==='parsed' && hasParsedContent" class="mat-search">
              <Icon name="search" :size="14" />
              <input v-model="searchTerm" type="search" :placeholder="$t('在课件正文中搜索…')" autocomplete="off" />
            </label>
            <button v-if="m.live && !mobile" type="button" class="mat-refresh-btn" :disabled="studyBusy" :title="$t('重新从 Canvas 抓取')" @click="load(true)">
              <Icon name="refresh" :size="14" :class="{spin:loading}" />
            </button>
          </div>
        </div>

        <div v-if="desktop && doc && (studyChanged || (tab !== 'note' && (note.error || note.remote !== null)))" class="mat-study-notice" role="status">
          <template v-if="studyChanged">
            <span>{{ t('学习记录有更新。载入时会保留笔记草稿。','Study records changed. Loading keeps your note draft.') }}</span>
            <button class="link" type="button" :disabled="studyBusy" @click="loadStudy">{{ t('载入更新','Load updates') }}</button>
          </template>
          <button v-if="tab !== 'note' && (note.error || note.remote !== null)" class="link" type="button" @click="tab='note'">{{ t('笔记草稿未保存，查看详情','Review unsaved note') }}</button>
        </div>
        <div class="mat-reader-body">
          <p v-if="mobile && doc?.warning && !loading && !error" class="mat-phone-warning">{{ $t(doc.warning) }}</p>
          <div v-if="autoLoginBusy && needsSchoolAuth" class="mat-state" role="status">
            <span class="mat-spinner"><Icon name="refresh" :size="24" class="spin" /></span>
            <strong>{{ $t('正在自动登录') }}</strong>
          </div>
          <div v-else-if="loading" class="mat-state">
            <span class="mat-spinner"><Icon name="refresh" :size="24" class="spin" /></span>
            <strong>{{ $t(desktop ? '正在读取课程资料…' : '正在通过服务端 Python 抓取并解析课件…') }}</strong>
            <p v-if="!desktop">{{ $t('首次打开会从已登录的课程会话拉取文件并缓存到工作台，之后秒开无需等待。') }}</p>
          </div>

          <div v-else-if="error" class="mat-state mat-error">
            <Icon name="alert" :size="26" />
            <strong>{{ $t(error) }}</strong>
            <small v-if="mobile && errorCode" class="mat-phone-code">{{ t('问题代码','Error code') }} · {{ errorCode }}</small>
            <form v-if="needsSchoolAuth && !desktop" class="mat-login-box" @submit.prevent="submitSchoolLogin">
              <h4><Icon name="lock" :size="15" />{{ $t('学校账号自动登录（Python 直连）') }}</h4>
              <p>{{ $t('填写一次学号 / NetID 与密码（服务端加密保存），Python 将自动完成学校认证并直接打开课件，后续过期也会自动重登。') }}</p>
              <div class="mat-login-fields">
                <input v-model="schoolUsername" name="schoolUsername" autocomplete="off" autocapitalize="none" spellcheck="false" :placeholder="$t('学校账号（NetID / 学号）')" required />
                <input v-model="schoolPassword" name="schoolPassword" type="password" autocomplete="new-password" :placeholder="$t('学校登录密码')" required />
              </div>
              <p v-if="schoolLoginState.error" class="mat-login-err" role="alert">{{ schoolLoginState.error }}</p>
              <button type="submit" class="btn primary" :disabled="schoolLoginState.saving">
                <Icon name="sparkles" :size="15" />{{ $t(schoolLoginState.saving ? 'Python 正在登录验证…' : '保存并用 Python 自动登录读取') }}
              </button>
            </form>
            <div class="mat-state-actions">
              <button v-if="desktop && needsSchoolAuth" type="button" class="btn primary mat-school-login" @click="signIn">{{ $t('重新登录') }}</button>
              <button type="button" class="btn" :class="needsSchoolAuth ? 'ghost' : 'primary'" :disabled="needsCourseSync && state.canvasSync.busy" @click="retry()"><Icon name="refresh" :size="15" />{{ needsCourseSync ? t('同步课程并重试','Sync courses and retry') : $t('重试读取') }}</button>
              <a v-if="!desktop && errorCode==='CANVAS_BROWSER_LOGIN_REQUIRED' && state.app.browserEnabled" class="btn ghost" href="/api/browser/ticket" target="_blank" rel="noopener noreferrer">
                <Icon name="external" :size="14" />{{ $t('打开服务器 Chrome 验证') }}
              </a>
              <a v-if="externalHref" class="btn ghost" :href="externalHref" target="_blank" rel="noopener noreferrer">
                <Icon name="external" :size="14" />{{ $t(mobile ? '在 Canvas 打开原页面' : desktop ? '在浏览器中打开' : '前往 Canvas 原链接') }}
              </a>
            </div>
          </div>

          <div v-else-if="tab === 'note'" class="mat-note-pane">
            <div class="mat-note-card">
              <header class="mat-note-head">
                <div>
                  <h3><Icon name="edit" :size="15" />{{ $t('本篇讲义随手笔记') }}</h3>
                  <p>{{ desktop ? t('笔记和学习记录自动保存在本机，配对时可选择同步。','Notes and study records save on this device. Sync is optional when pairing.') : $t('笔记自动跨手机与电脑加密保存在你的服务器中，复习时随时翻阅。') }}</p>
                </div>
                <span class="mat-note-status">
                  <template v-if="note.saving">{{ $t('正在保存…') }}</template>
                  <template v-else-if="note.saved && !noteDirty">{{ $t(desktop ? '已保存' : '✓ 已同步保存') }}</template>
                  <template v-else>{{ $t('{0} 字', noteText.length) }}</template>
                </span>
              </header>
              <section v-if="note.remote !== null" class="mat-note-conflict" role="alert">
                <strong>{{ t('笔记有两个版本','Two versions of this note') }}</strong>
                <p>{{ t('最新保存的笔记','Latest saved note') }}</p>
                <pre>{{ note.remote || t('（空白）','(Empty)') }}</pre>
                <p>{{ t('下方是你的草稿。可以编辑合并，确认后再保存。','Edit your draft below to merge the changes, then choose which version to keep.') }}</p>
              </section>
              <p v-else-if="note.error" class="mat-study-notice" role="alert">
                {{ $t(note.error) }} <button type="button" class="link" @click="flushNote">{{ t('重试保存','Retry save') }}</button>
              </p>
              <textarea
                v-model="noteText" :aria-label="t('笔记草稿','Note draft')"
                class="mat-note-area"
                maxlength="12000"
                :placeholder="$t('在这里记录本讲核心公式、案例要点、易错陷阱或考前待背清单…')"
                @input="onNoteInput"
                @blur="flushNote"
              ></textarea>
              <div v-if="note.remote !== null" class="mat-note-choices">
                <button class="btn primary" type="button" :disabled="note.saving" @click="resolveNote(true)">{{ t('用草稿替换最新笔记','Save draft over latest note') }}</button>
                <button class="btn ghost" type="button" :disabled="note.saving" @click="resolveNote(false)">{{ t('放弃草稿，使用最新笔记','Discard draft and use latest note') }}</button>
              </div>
            </div>
          </div>

          <div v-else-if="tab==='ask' && desktop" class="mat-phone-chat mat-study-chat">
            <h3>{{ t('问这份课件','Ask about this material') }}</h3>
            <p>{{ t('每次只发送问题和课件正文前 26,000 个字符给 DeepSeek，按你的账号计费。笔记和历史问答不会发送。','DeepSeek receives your question and the first 26,000 characters of the material. Your account is billed. Notes and previous answers are excluded.') }}</p>
            <button v-if="!state.integration.deepseek.configured" type="button" class="btn ghost" @click="open('deepseek')">{{ t('设置 AI 后可提问','Set up AI to ask questions') }}</button>
            <template v-else-if="hasParsedContent">
              <textarea v-model="question" :disabled="asking" rows="3" maxlength="1500" :aria-label="t('你的问题','Your question')" :placeholder="t('你想理解哪一段？','What would you like explained?')"></textarea>
              <button type="button" class="btn primary" :disabled="!canEditStudy || !question.trim()" @click="askMaterial">{{ asking ? t('正在回答…','Answering…') : t('发送问题','Send question') }}</button>
            </template>
            <p>{{ t('本机按课件和语言保留最近 8 条问答，配对时可选择同步。','This device keeps the latest 8 answers per material and language. Sync is optional when pairing.') }}</p>
            <section v-for="(entry,i) in chat.slice().reverse()" :key="i" class="mat-ai-card">
              <h3>{{ entry.question }}</h3><p>{{ entry.answer }}</p>
            </section>
          </div>
          <div v-else-if="tab === 'quiz'" class="mat-ai-pane">
            <div v-if="quizLoading" class="mat-state">
              <span class="mat-spinner"><Icon name="sparkles" :size="24" class="spin" /></span>
              <strong>{{ $t('DeepSeek 正在根据本讲正文出题（单选 + 判断）…') }}</strong>
              <p>{{ $t('基于讲义真实概念与案例生成考前自测闪卡。') }}</p>
            </div>
            <div v-else-if="quizError" class="mat-state mat-error">
              <Icon name="alert" :size="24" />
              <strong>{{ $t(quizError) }}</strong>
              <button type="button" class="btn primary" @click="startQuiz(true)"><Icon name="refresh" :size="15" />{{ $t('重新生成自测题') }}</button>
            </div>
            <div v-else-if="quizQuestions.length" class="mat-quiz-list">
              <header class="mat-quiz-bar">
                <div>
                  <strong>{{ $t('共 {0} 道考前自测题', quizScore.total) }}</strong>
                  <span class="mat-quiz-score">{{ $t('已答 {0}/{1} · 答对 {2} 题', quizScore.answered, quizScore.total, quizScore.correct) }}</span>
                </div>
                <button v-if="desktop" type="button" class="btn ghost mat-btn-sm" :disabled="!canEditStudy || !quizScore.answered" @click="resetAnswers">
                  {{ t('重做这组题','Retake quiz') }}
                </button>
                <button type="button" class="btn ghost mat-btn-sm" :disabled="!canEditStudy || !state.integration.deepseek.configured || !hasParsedContent" @click="startQuiz(true)">
                  <Icon name="refresh" :size="14" />{{ $t('换一组新题') }}
                </button>
              </header>

              <p v-if="desktop" class="mat-answers-hint" role="status">
                {{ answerSaving ? $t('正在保存…') : t('答题进度保存在本机，配对时可选择同步。重做会清空本组答案。','Progress saves on this device. Sync is optional when pairing. Retaking clears these answers.') }}
              </p>
              <article v-for="(q, qi) in quizQuestions" :key="qi" class="mat-quiz-card">
                <div class="mat-quiz-q"><span class="mat-page-tag">Q{{ qi + 1 }}</span><strong>{{ q.question }}</strong></div>
                <div class="mat-quiz-opts">
                  <button
                    v-for="(opt, oi) in q.options"
                    :key="oi"
                    type="button"
                    class="mat-quiz-opt"
                    :class="{
                      correct: userAnswers[qi] !== undefined && oi === q.answerIndex,
                      wrong: userAnswers[qi] === oi && oi !== q.answerIndex,
                      dim: userAnswers[qi] !== undefined && oi !== q.answerIndex && userAnswers[qi] !== oi
                    }"
                    :disabled="!canEditStudy" @click="chooseOption(qi, oi)"
                  >
                    <span>{{ opt }}</span>
                    <b v-if="userAnswers[qi] !== undefined && oi === q.answerIndex">✓</b>
                    <b v-else-if="userAnswers[qi] === oi && oi !== q.answerIndex">✕</b>
                  </button>
                </div>
                <div v-if="userAnswers[qi] !== undefined && q.explanation" class="mat-quiz-exp">
                  <strong>{{ userAnswers[qi] === q.answerIndex ? $t('✅ 回答正确：') : $t('💡 考点解析：') }}</strong>{{ q.explanation }}
                </div>
              </article>
            </div>
            <div v-else class="mat-state">
              <Icon name="task" :size="26" />
              <strong>{{ $t('基于本篇讲义生成考前自测题') }}</strong>
              <p>{{ $t(desktop ? '生成自测题时，课件正文会发送给 DeepSeek。' : '由 AI 结合讲义原文生成 5 道高仿真单选与判断题，点击选项即可即时核对答案与解析。') }}</p>
              <button v-if="mobile && !state.integration.deepseek.configured" type="button" class="btn ghost" @click="open('deepseek')">{{ t('设置手机 AI','Set up AI') }}</button>
              <p v-else-if="desktop && !state.integration.deepseek.configured">{{ $t('请在连接与设置中启用 DeepSeek。') }}</p>
              <button type="button" class="btn primary" :disabled="!canEditStudy || !state.integration.deepseek.configured" @click="startQuiz(true)">
                <Icon name="sparkles" :size="15" />{{ $t('立即生成 5 道自测题') }}
              </button>
            </div>
          </div>

          <div v-else-if="tab !== 'ai' && (doc?.format === 'external' || doc?.format === 'too_large')" class="mat-state">
            <Icon :name="doc.format === 'too_large' ? 'download' : 'globe'" :size="28" />
            <strong>{{ $t(doc.format === 'too_large' ? '该文件体积较大，请直接打开或下载' : '这是一条外部网页或互动工具链接') }}</strong>
            <p>{{ $t(doc.warning || '该条目为外部链接、在线视频或互动课程工具，没有可解析的静态文档正文。') }}</p>
            <div class="mat-state-actions">
              <a v-if="externalHref" class="btn primary" :href="externalHref" target="_blank" rel="noopener noreferrer">
                <Icon name="external" :size="15" />{{ $t(mobile ? '在 Canvas 打开原页面' : desktop ? '在浏览器中打开' : '在新标签页打开') }}
              </a>
            </div>
          </div>

          <template v-else-if="tab === 'pdf' && doc?.canInlinePdf">
            <iframe v-if="!desktop" class="mat-pdf-frame" :src="pdfUrl" :title="m.title"></iframe>
          </template>

          <div v-else-if="tab === 'ai'" class="mat-ai-pane">
            <div v-if="aiLoading" class="mat-state">
              <span class="mat-spinner"><Icon name="sparkles" :size="24" /></span>
              <strong>{{ $t(desktop ? 'DeepSeek 正在提炼重点…' : 'DeepSeek 正在阅读 Python 提取的课件正文并提炼考点…') }}</strong>
            </div>
            <div v-else-if="aiError" class="mat-state mat-error">
              <Icon name="alert" :size="24" />
              <strong>{{ $t(aiError) }}</strong>
              <button type="button" class="btn primary" @click="summarize"><Icon name="sparkles" :size="15" />{{ $t('重新提炼') }}</button>
            </div>
            <div v-else-if="doc?.summary" class="mat-ai-content">
              <section class="mat-ai-card">
                <h3><Icon name="sparkles" :size="16" />{{ $t('核心内容概览') }}</h3>
                <p>{{ doc.summary.overview }}</p>
              </section>
              <section v-if="doc.summary.keyPoints?.length" class="mat-ai-card">
                <h3><Icon name="list" :size="16" />{{ $t('关键知识点') }}</h3>
                <ul><li v-for="(pt, idx) in doc.summary.keyPoints" :key="idx">{{ pt }}</li></ul>
              </section>
              <section v-if="doc.summary.examTips?.length" class="mat-ai-card mat-ai-tips">
                <h3><Icon name="flag" :size="16" />{{ $t('复习与应用提示') }}</h3>
                <ul><li v-for="(tip, idx) in doc.summary.examTips" :key="idx">{{ tip }}</li></ul>
              </section>
            </div>
            <div v-else class="mat-state">
              <Icon name="sparkles" :size="26" />
              <strong>{{ $t('基于课件正文一键提炼重点') }}</strong>
              <p>{{ $t(desktop ? '提炼重点时，课件正文会发送给 DeepSeek。' : '利用 Python 解析出的讲义文本，让 DeepSeek 总结核心框架、关键概念与复习提示。') }}</p>
              <button v-if="mobile && !state.integration.deepseek.configured" type="button" class="btn ghost" @click="open('deepseek')">{{ t('设置手机 AI','Set up AI') }}</button>
              <p v-else-if="desktop && !state.integration.deepseek.configured">{{ $t('请在连接与设置中启用 DeepSeek。') }}</p>
              <button type="button" class="btn primary" :disabled="!canEditStudy || !state.integration.deepseek.configured" @click="summarize">
                <Icon name="sparkles" :size="15" />{{ $t('立即提炼重点') }}
              </button>
            </div>
          </div>

          <div v-else-if="hasParsedContent" class="mat-parsed-pane">
            <template v-if="doc.slides?.length">
              <article v-for="slide in filteredSlides" :key="slide.number" class="mat-slide-card">
                <header><span class="mat-page-tag">Slide {{ slide.number }}</span><h3>{{ slide.title }}</h3></header>
                <ul v-if="slide.bullets?.length"><li v-for="(b, idx) in slide.bullets" :key="idx">{{ b }}</li></ul>
                <div v-for="(tbl, ti) in slide.tables || []" :key="'t'+ti" class="mat-table-wrap">
                  <table><tbody><tr v-for="(row, ri) in tbl" :key="ri"><td v-for="(cell, ci) in row" :key="ci">{{ cell }}</td></tr></tbody></table>
                </div>
                <aside v-if="slide.notes" class="mat-slide-note"><strong>{{ $t('讲者备注') }}：</strong>{{ slide.notes }}</aside>
              </article>
              <p v-if="!filteredSlides.length" class="mat-empty-filter">{{ $t('没有包含该关键词的幻灯片页面。') }}</p>
            </template>

            <template v-else-if="doc.pages?.length">
              <article v-for="page in filteredPages" :key="page.number" class="mat-page-card">
                <header><span class="mat-page-tag">{{ $t('第 {0} 页', page.number) }}</span></header>
                <pre class="mat-page-text">{{ page.text }}</pre>
              </article>
              <p v-if="!filteredPages.length" class="mat-empty-filter">{{ $t('没有包含该关键词的页面。') }}</p>
            </template>

            <template v-else-if="doc.blocks?.length">
              <div class="mat-doc-flow">
                <template v-for="(block, bi) in filteredBlocks" :key="bi">
                  <h3 v-if="block.type === 'heading'" class="mat-doc-h">{{ block.text }}</h3>
                  <div v-else-if="block.type === 'bullet'" class="mat-doc-bullet"><i>•</i><span>{{ block.text }}</span></div>
                  <div v-else-if="block.type === 'table'" class="mat-table-wrap">
                    <table>
                      <tbody>
                        <tr v-for="(row, ri) in block.rows" :key="ri">
                          <component :is="ri === 0 ? 'th' : 'td'" v-for="(cell, ci) in row" :key="ci">{{ cell }}</component>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <p v-else class="mat-doc-p">{{ block.text }}</p>
                </template>
              </div>
              <p v-if="!filteredBlocks.length" class="mat-empty-filter">{{ $t('没有包含该关键词的段落。') }}</p>
            </template>
          </div>

          <div v-else class="mat-state">
            <Icon name="file" :size="28" />
            <strong>{{ mobile ? t('此格式暂不支持预览','Preview unavailable for this format') : $t('已抓取原始文件，可直接下载查看') }}</strong>
            <p>{{ $t('该文件可能是纯图片扫描件或特殊二进制格式，未能提取出纯文本段落。') }}</p>
            <div class="mat-state-actions">
              <a v-if="doc?.hasBinary && !mobile" class="btn primary" :href="downloadUrl" download><Icon name="download" :size="15" />{{ $t('直接下载文件') }}</a>
              <a v-if="externalHref" class="btn ghost" :href="externalHref" target="_blank" rel="noopener noreferrer"><Icon name="external" :size="14" />{{ $t(mobile ? '在 Canvas 打开原页面' : desktop ? '在浏览器中打开' : '前往 Canvas 查看') }}</a>
            </div>
          </div>
          <DesktopPdf v-if="desktop && !loading && !error && doc?.canInlinePdf" v-show="tab === 'pdf'"
            :src="pdfUrl" :title="m.title" @retry="load(true)" @signin="signIn" />
        </div>
      </div>
    </div>`
};
