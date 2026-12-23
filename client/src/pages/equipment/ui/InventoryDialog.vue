<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { http, errorMessage } from '@/shared/api'
import { formatDateTimeRu } from '@/shared/lib/date'
import type { CountSheet } from '@shared/operations'
import { assetDisplayName, identityLabel, type EquipmentItem } from '@/entities/equipment'
import { UiDialog, UiButton } from '@/shared/ui'

const props = defineProps<{ items: EquipmentItem[] }>()
const open = ref(false)
const input = ref('')
const result = ref('')
const scanned = ref<string[]>([])
const quantities = ref<Record<string, number>>({})
const history = ref<CountSheet[]>([])
const busy = ref(false)
const scanInput = ref<HTMLInputElement>()
const scanning = ref(false)
let scanRequest = 0
watch(open, () => { scanRequest += 1; scanning.value = false })
const rows = computed(() =>
  props.items.map((item) => ({ id: item.id, expected: item.quantity, actual: quantities.value[item.id] ?? 0 })),
)
watch(open, async (visible) => {
  if (!visible) return
  try {
    history.value = (await http.get<{ items: CountSheet[] }>('/operations/counts')).items
  } catch (e) {
    result.value = errorMessage(e, 'Не удалось открыть историю')
  }
})
async function save() {
  busy.value = true
  try {
    const data = await http.post<{ item: CountSheet }>('/operations/counts', { rows: rows.value })
    history.value.unshift(data.item)
    result.value = 'Сверка сохранена. Учётные остатки не изменились.'
  } catch (e) {
    result.value = errorMessage(e, 'Не удалось сохранить сверку')
  } finally {
    busy.value = false
  }
}
function undo() {
  const id = scanned.value.pop()
  if (id) delete quantities.value[id]
  result.value = ''
}
const missing = computed(() => props.items.filter((i) => !scanned.value.includes(i.id)))
const found = computed(() => props.items.length - missing.value.length)
watch(
  () => props.items,
  () => {
    scanRequest += 1
    scanning.value = false
    scanned.value = []
    quantities.value = {}
    result.value = ''
    input.value = ''
  },
)

function record(value: string) {
  let code = value.trim()
  input.value = ''
  if (!code) return
  if (/^https?:/i.test(code)) {
    try {
      const url = new URL(code)
      code = url.origin === location.origin && url.pathname === '/equipment' ? (url.searchParams.get('item') ?? '') : ''
    } catch {
      code = ''
    }
  }
  const matches = props.items.filter((i) => i.id === code || (code && identityLabel(i) === code))
  const item = matches[0]
  if (!item || matches.length !== 1) {
    result.value = item ? 'Номер неоднозначен. Сканируйте QR-код.' : 'Позиция не найдена в текущей выборке'
    return
  }
  const duplicate = scanned.value.includes(item.id)
  if (!duplicate) {
    scanned.value.push(item.id)
    quantities.value[item.id] = 1
  }
  result.value = (duplicate ? 'Уже отмечено · ' : 'Отмечено · ') + assetDisplayName(item)
}

async function readPhoto(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!file) return
  if (file.size > 20 * 1024 * 1024) {
    result.value = 'Выберите фото размером до 20 МБ.'
    return
  }

  const request = ++scanRequest
  scanning.value = true
  result.value = ''
  try {
    const { default: readQr } = await import('jsqr')
    const picture = await createImageBitmap(file)
    try {
      const scale = Math.min(1, 1600 / Math.max(picture.width, picture.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(picture.width * scale))
      canvas.height = Math.max(1, Math.round(picture.height * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Canvas unavailable')
      context.drawImage(picture, 0, 0, canvas.width, canvas.height)
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
      const code = readQr(pixels.data, pixels.width, pixels.height)
      if (request !== scanRequest) return
      if (code?.data) record(code.data)
      else result.value = 'QR-код не найден. Сделайте снимок ближе или введите номер.'
    } finally {
      picture.close()
    }
  } catch {
    if (request === scanRequest) result.value = 'Не удалось прочитать фото. Попробуйте снова или введите номер.'
  } finally {
    if (request === scanRequest) scanning.value = false
  }
}
function download() {
  const rows = props.items.map((item) => ({
    id: item.id,
    name: assetDisplayName(item),
    number: identityLabel(item),
    expectedQuantity: item.quantity,
    actualQuantity: quantities.value[item.id] ?? 0,
    observed: scanned.value.includes(item.id),
  }))
  const link = document.createElement('a')
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify({ at: new Date(), rows }, null, 2)], { type: 'application/json' }),
  )
  link.download = 'inventory.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
</script>
<template>
  <UiButton variant="ghost" @click="open = true">Сверка</UiButton>
  <UiDialog :open="open" title="Сверка имущества" @close="open = false">
    <div class="inventory">
      <p>Отметьте найденное имущество из выбранной категории и фильтра. Сверка сравнит количество по учёту с фактом и сохранит расхождения в истории.</p>
      <strong>Найдено {{ found }} из {{ items.length }}</strong>
      <div class="scan">
        <UiButton :disabled="scanning || !items.length" @click="scanInput?.click()">
          {{ scanning ? 'Читаем QR…' : 'Сканировать QR' }}
        </UiButton>
        <input ref="scanInput" hidden type="file" accept="image/*" capture="environment" aria-label="Фото QR-кода" @change="readPhoto" />
        <small>Сделайте снимок QR-кода или выберите фото.</small>
      </div>
      <form @submit.prevent="record(input)">
        <input v-model="input" class="ui-control" aria-label="Код имущества" placeholder="Номер или ссылка" />
        <UiButton type="submit" variant="ghost">Отметить</UiButton>
      </form>
      <p v-if="result" role="status">{{ result }}</p>
      <label v-for="item in items.filter((i) => scanned.includes(i.id))" :key="item.id">
        {{ assetDisplayName(item) }} · по учёту {{ item.quantity }} · факт
        <input class="ui-control" type="number" min="0" step="1" v-model.number="quantities[item.id]" />
      </label>
      <p v-if="missing.length" class="hint">Неотмеченные позиции попадут в сверку с количеством 0. Учётные остатки останутся прежними.</p>
      <div class="actions">
        <UiButton :disabled="busy || scanning || !found" variant="primary" @click="save">Сохранить сверку</UiButton>
        <UiButton v-if="scanned.length" @click="undo">Отменить отметку</UiButton>
        <UiButton :disabled="!items.length" @click="download">Скачать результат JSON</UiButton>
      </div>
      <details>
        <summary>История сверок · {{ history.length }}</summary>
        <details v-for="sheet in history" :key="sheet.id">
          <summary>
            {{ formatDateTimeRu(sheet.at) }} · {{ sheet.actor }} · расхождений
            {{ sheet.rows.filter((r) => r.expected !== r.actual).length }}
          </summary>
          <p v-for="row in sheet.rows" :key="row.id">
            {{ row.name }} · учёт {{ row.expected }} · факт {{ row.actual }} · разница {{ row.actual - row.expected }}
          </p>
        </details>
      </details>
      <details v-if="missing.length">
        <summary>Осталось проверить · {{ missing.length }}</summary>
        <ul>
          <li v-for="item in missing" :key="item.id">{{ assetDisplayName(item) }} · {{ identityLabel(item) }}</li>
        </ul>
      </details>
    </div>
  </UiDialog>
</template>
<style scoped>
.inventory {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: minmax(0, 1fr);
  overflow-wrap: anywhere;
}
.inventory p { margin: 0; }
.scan, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.hint, .scan small { color: var(--text-secondary); }
form input { width: 100%; min-width: 0; }
form {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
}
</style>
