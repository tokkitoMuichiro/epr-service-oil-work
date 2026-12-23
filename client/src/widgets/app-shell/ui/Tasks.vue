<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoleStore, useAccessStore } from '@/entities/role'
import { http, errorMessage } from '@/shared/api'
import { UiButton } from '@/shared/ui'
import { todayIso } from '@shared/dates'
import type { WorkTask } from '@shared/operations'
const props = defineProps<{ objectId?: string; lead?: string }>()
const user = useRoleStore()
const access = useAccessStore()
const data = ref<{ items: WorkTask[]; people: { id: string; name: string }[] }>({ items: [], people: [] })
const owner = ref(props.lead || user.user?.id)
const deadline = ref(todayIso())
const title = ref('')
const notes = ref<Record<string, string>>({})
const error = ref('')
const busy = ref(false)
const done = ref(false)
const tasks = computed(() =>
  data.value.items
    .filter(
      (t) => (!props.objectId || t.objectId === props.objectId) && (t.events.at(-1)?.state === 'Готово') === done.value,
    )
    .sort((a, b) => a.deadline.localeCompare(b.deadline)),
)
async function load() {
  data.value = await http.get('/operations/tasks')
}
async function update(task?: WorkTask, state = '') {
  busy.value = true
  error.value = ''
  try {
    if (task)
      await http.post('/operations/tasks/' + task.id, {
        state,
        note: notes.value[task.id],
        version: task.events.length,
      })
    else
      await http.post('/operations/tasks', {
        title: title.value,
        owner: owner.value,
        deadline: deadline.value,
        objectId: props.objectId,
      })
    if (task) notes.value[task.id] = ''
    else title.value = ''
    await load()
  } catch (e) {
    error.value = errorMessage(e, 'Не удалось обновить поручение')
  } finally {
    busy.value = false
  }
}
onMounted(() =>
  load().catch((e) => {
    error.value = errorMessage(e, 'Поручения недоступны')
  }),
)
</script>
<template>
  <details class="jobs" :open="!!objectId">
    <summary>Поручения · {{ tasks.length }}</summary>
    <form @submit.prevent="update()">
      <input v-model="title" aria-label="Поручение" placeholder="Что нужно сделать" required maxlength="200" />
      <select v-if="data.people.length" v-model="owner" aria-label="Исполнитель">
        <option v-for="p in data.people" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <input type="date" aria-label="Срок поручения" v-model="deadline" required />
      <UiButton type="submit" :disabled="busy">Создать поручение</UiButton>
    </form>
    <p role="alert" v-if="error">{{ error }}</p>
    <label><input v-model="done" type="checkbox" /> Выполненные</label>
    <article v-for="t in tasks" :key="t.id">
      <strong>{{ t.title }}</strong>
      <p>
        {{ t.ownerName }} · {{ t.deadline }} · {{ t.events.at(-1)?.state }}
        <b v-if="!done && t.deadline < todayIso()">Просрочено</b>
      </p>
      <RouterLink
        v-if="!objectId && t.objectId && access.canView('contracts')"
        :to="{ path: '/contracts', query: { object: t.objectId } }"
        >К объекту →</RouterLink
      >
      <details>
        <summary>История</summary>
        <p v-for="(e, i) in t.events" :key="i">
          {{ new Date(e.at).toLocaleString('ru-RU') }} · {{ e.actor }} · {{ e.state }} {{ e.note }}
        </p>
      </details>
      <div class="actions">
        <input placeholder="Комментарий" aria-label="Комментарий" v-model="notes[t.id]" />
        <UiButton
          v-for="s in done ? ['Возвращено'] : ['В работе', 'Готово']"
          :disabled="busy"
          :key="s"
          @click="update(t, s)"
          >{{ s }}</UiButton
        >
      </div>
    </article>
  </details>
</template>
<style scoped>
.jobs {
  background: var(--surface-card);
  padding: 10px 14px;
  border: 1px solid var(--border-subtle);
  overflow-wrap: anywhere;
}
summary,
a {
  color: var(--text-link);
  cursor: pointer;
  font-weight: 600;
}
article {
  border-top: 1px solid var(--border-subtle);
  margin-top: 12px;
  padding: 12px 0;
}
form,
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 10px 0;
}
input:not([type='checkbox']),
select {
  background: var(--surface-card);
  color: var(--text-primary);
  padding: 8px;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  min-height: 40px;
  max-width: 100%;
}
b {
  color: var(--status-bad-fg);
}
</style>
