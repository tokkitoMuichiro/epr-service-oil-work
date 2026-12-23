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

type Detector = new (config: { formats: string[] }) => {
  detect(source: ImageBitmap): Promise<{ rawValue: string }[]>
}
const Reader = (window as Window & { BarcodeDetector?: Detector }).BarcodeDetector
async function readPhoto(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!Reader || !file) return
  try {
    const picture = await createImageBitmap(file)
    try {
      const codes = await new Reader({ formats: ['qr_code'] }).detect(picture)
      if (codes.length === 1 && codes[0]) record(codes[0].rawValue)
      else result.value = 'На снимке должен быть один читаемый QR-код.'
    } finally {
      picture.close()
    }
  } catch {
    result.value = 'Код не прочитан. Введите номер вручную.'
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
  <button type="button" class="launch" @click="open = true">Сверка</button>
  <UiDialog :open="open" title="Сверка имущества" @close="open = false">
    <div class="inventory">
      <p>
        Отмечено {{ found }} из {{ items.length }} позиций. Сверяются карточки выбранной категории и быстрого фильтра.
        Впишите количество в каждой отмеченной партии.
      </p>
      <p>Неотмеченные позиции будут записаны с нулевым фактом. Учётные остатки не меняются.</p>
      <form @submit.prevent="record(input)">
        <input v-model="input" class="ui-control" aria-label="Код имущества" placeholder="Номер или ссылка с QR-кода" />
        <UiButton type="submit" variant="primary">Отметить</UiButton>
      </form>
      <label v-if="Reader"
        >Фото QR-кода <input type="file" accept="image/*" capture="environment" @change="readPhoto"
      /></label>
      <p role="status">{{ result }}</p>
      <UiButton @click="download">Скачать результат JSON</UiButton>
      <UiButton v-if="scanned.length" @click="undo">Отменить последнюю отметку</UiButton>
      <label v-for="item in items.filter((i) => scanned.includes(i.id))" :key="item.id">
        {{ assetDisplayName(item) }} · по учёту {{ item.quantity }} · факт
        <input class="ui-control" type="number" min="0" step="1" v-model.number="quantities[item.id]" />
      </label>
      <UiButton :disabled="busy || !found" variant="primary" @click="save">Сохранить сверку</UiButton>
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
      <strong>Осталось проверить · {{ missing.length }}</strong>
      <p v-for="item in missing" :key="item.id">{{ assetDisplayName(item) }} · {{ identityLabel(item) }}</p>
    </div>
  </UiDialog>
</template>
<style scoped>
.launch {
  border: 1px solid var(--border-strong);
  background: var(--surface-card);
  color: var(--text-link);
  border-radius: 6px;
  padding: 8px;
  cursor: pointer;
}
.inventory {
  display: grid;
  gap: 12px;
}
form {
  display: flex;
  gap: 8px;
}
</style>
