<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter, type RouteLocationRaw } from 'vue-router'
import { useAccessStore, useRoleStore } from '@/entities/role'
import { http } from '@/shared/api'
const access = useAccessStore()
const session = useRoleStore()
const page = ref(1)
const total = ref(0)
const router = useRouter()
const dialog = ref<HTMLDialogElement>()
const query = ref('')
const loading = ref(false)
const incomplete = ref(false)
interface Hit {
  label: string
  to: RouteLocationRaw
}
const hits = ref<Hit[]>([])
let generation = 0
let timer: ReturnType<typeof setTimeout>
function reset() {
  clearTimeout(timer)
  generation++
  hits.value = []
  total.value = 0
  page.value = 1
  query.value = ''
}
watch(
  () => [session.user?.id, session.currentRole, access.permissions],
  () => {
    dialog.value?.close()
    reset()
  },
)
function go(hit: Hit) {
  dialog.value?.close()
  void router.push(hit.to)
}
function open() {
  if (dialog.value?.open) return
  reset()
  dialog.value?.showModal()
}
watch(query, () => {
  page.value = 1
})
watch([query, page], ([value, n]) => {
  clearTimeout(timer)
  const id = ++generation
  incomplete.value = false
  hits.value = []
  loading.value = !!value.trim()
  if (!loading.value) return
  timer = setTimeout(async () => {
    try {
      const r = await http.get<{ items: Hit[]; total: number }>('/operations/search', { q: value, page: String(n) })
      if (generation !== id) return
      hits.value = r.items
      total.value = r.total
    } catch {
      if (generation === id) incomplete.value = true
    } finally {
      if (generation === id) loading.value = false
    }
  }, 200)
})
onUnmounted(reset)
function keydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') {
    e.preventDefault()
    void open()
  }
}
onMounted(() => window.addEventListener('keydown', keydown))
onUnmounted(() => window.removeEventListener('keydown', keydown))
defineExpose({ open })
</script>
<template>
  <dialog ref="dialog" aria-label="Поиск по ERP" @close="reset">
    <form method="dialog">
      <input
        autofocus
        v-model="query"
        class="ui-control"
        placeholder="Сотрудник, объект, имущество, отчёт"
        aria-label="Поиск по ERP"
        @keydown.enter.prevent="hits[0] && go(hits[0])"
      />
      <button>Закрыть</button>
    </form>
    <p v-if="loading">Загрузка…</p>
    <template v-else>
      <p v-if="incomplete">Часть разделов недоступна</p>
      <p v-else-if="query.trim() && !hits.length">Совпадений нет</p>
      <button
        v-for="(hit, index) in hits"
        :key="index"
        class="hit"
        @click="go(hit)"
      >
        {{ hit.label }}
      </button>
      <nav v-if="total > 25">
        <button :disabled="page === 1" @click="page--">Назад</button>
        {{ page }} из {{ Math.ceil(total / 25) }}
        <button :disabled="page * 25 >= total" @click="page++">Далее</button>
      </nav>
    </template>
  </dialog>
</template>
<style scoped>
dialog {
  margin: auto;
  width: min(92vw, 660px);
  max-height: 75dvh;
  background: var(--surface-card);
  color: var(--text-primary);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  padding: 16px;
}
dialog::backdrop {
  background: var(--surface-overlay);
}
form {
  display: flex;
  gap: 12px;
}
button {
  background: transparent;
  border: 0;
  cursor: pointer;
  color: var(--text-link);
  min-height: 44px;
}
.hit {
  display: block;
  width: 100%;
  text-align: left;
  border-bottom: 1px solid var(--border-subtle);
}
.hit:hover {
  background: var(--surface-app);
}
</style>
