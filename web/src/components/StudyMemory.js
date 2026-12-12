import { computed, nextTick, ref } from "vue";
import { api, randomId } from "../utils.js";
import { state } from "../store.js";
import { memoryKinds, memoryLimit } from "../studyMemory.js";

const labels = { preference: "学习偏好", goal: "学习目标", note: "复习笔记" };
export const memoryPath = "./api/copilot/memory";

export default {
  name: "StudyMemory",
  props: { book: Object, initial: String, failed: Boolean },
  emits: ["changed", "reload", "back"],
  setup(props, { emit }) {
    const fresh = (text = "") => ({ id: "", text, courseId: "", kind: "preference", share: false });
    const draft = ref(fresh(props.initial)), editor = ref(null), removing = ref("");
    const busy = ref(false), error = ref(""), notice = ref("");
    const courses = computed(() => state.courses);
    const course = id => courses.value.find(c => String(c.id) === id);
    const canSave = computed(() => draft.value.text.trim() && draft.value.text.length <= 400 &&
      (draft.value.id || props.book.items.length < memoryLimit) &&
      (!draft.value.courseId || course(draft.value.courseId)));
    async function edit(item) {
      draft.value = item ? { ...item } : fresh();
      removing.value = error.value = notice.value = "";
      await nextTick();
      editor.value?.focus();
    }
    async function update(action, item) {
      if (busy.value || !props.book || (action === "save" && !canSave.value)) return;
      busy.value = true;
      error.value = notice.value = "";
      try {
        const { owner, revision } = props.book;
        const body = { owner, revision, action, id: item.id || randomId() };
        if (action === "save") Object.assign(body, { text:item.text, share:item.share, kind:item.kind, courseId:item.courseId });
        const next = await api(memoryPath, { method:"PUT", body });
        if (owner !== props.book?.owner) return;
        emit("changed", next);
        if (action === "save" || draft.value.id === item.id) draft.value = fresh();
        removing.value = "";
        notice.value = action === "save" ? "已保存在本机。" : "已删除这条记忆。";
      } catch (e) {
        error.value = e.status === 409 ? "账号或记忆已变更，请重新载入。" : "未能保存，请稍后重试。";
      } finally { busy.value = false; }
    }
    return { draft, busy, error, notice, editor, removing, edit, update, labels, courses, course, canSave, memoryKinds, memoryLimit };
  },
  template: `
    <section class="copilot-thread study-memory" :aria-label="$t('学习记忆')">
      <header><h3>{{ $t('学习记忆') }}</h3><button type="button" :disabled="busy" class="copilot-add-task" @click="$emit('back')">{{ $t('返回对话') }}</button></header>
      <p v-if="failed || error" role="alert">{{ $t(error || '无法载入学习记忆。') }}
        <button type="button" class="copilot-add-task" @click="$emit('reload')">{{ $t('重新载入') }}</button></p>
      <p v-else-if="!book">{{ $t('正在载入…') }}</p>
      <template v-if="book">
        <p>{{ $t('仅保存在本机，不随配对同步。每条记忆需单独授权，提问时再次勾选才会发给 DeepSeek。') }}</p>
        <p>{{ $t('课程记忆只在问题明确提及课名或唯一课号时使用。删除记忆不会清除旧对话。') }}</p>
        <form @submit.prevent="update('save', draft)">
          <div class="memory-options">
            <select v-model="draft.kind" :disabled="busy" :aria-label="$t('记忆类型')"><option v-for="kind in memoryKinds" :key="kind" :value="kind">{{ $t(labels[kind]) }}</option></select>
            <select v-model="draft.courseId" :disabled="busy" :aria-label="$t('关联课程')">
              <option value="">{{ $t('不限课程') }}</option>
              <option v-for="c in courses" :key="c.id" :value="String(c.id)">{{ c.code }} · {{ c.name }}</option>
            </select>
          </div>
          <textarea ref="editor" rows="3" maxlength="400" v-model="draft.text" :disabled="busy"
            :aria-label="$t('记忆内容')" :placeholder="$t('例如：每次复习 25 分钟，先练错题。')"></textarea>
          <label><input type="checkbox" :disabled="busy" v-model="draft.share">{{ $t('允许发给 DeepSeek') }}</label>
          <div class="memory-actions">
            <small>{{ draft.text.length }}/400</small>
            <button type="button" v-if="draft.id" @click="edit()" :disabled="busy">{{ $t('取消') }}</button>
            <button type="submit" class="copilot-send" :disabled="busy || !canSave">{{ $t(draft.id ? '保存修改' : '保存记忆') }}</button>
          </div>
        </form>
        <p role="status">{{ $t(notice) }} {{ book.items.length }}/{{ memoryLimit }}</p>
        <article v-for="item in book.items" :key="item.id">
          <small>{{ $t(labels[item.kind]) }} · {{ item.courseId ? (course(item.courseId)?.code || $t('课程不可用')) : $t('不限课程') }} · {{ $t(item.share ? '已授权' : '仅本机') }}</small>
          <p>{{ item.text }}</p>
          <div class="memory-actions" v-if="removing === item.id">
            <button type="button" :disabled="busy" @click="removing=''">{{ $t('取消') }}</button>
            <button type="button" :disabled="busy" @click="update('remove', item)">{{ $t('确认删除') }}</button>
          </div>
          <div class="memory-actions" v-else>
            <button type="button" :disabled="busy" @click="edit(item)">{{ $t('编辑') }}</button>
            <button type="button" :disabled="busy" @click="removing=item.id">{{ $t('删除') }}</button>
          </div>
        </article>
      </template>
    </section>`
};
