<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { http, errorMessage } from '@/shared/api'
import { UiButton } from '@/shared/ui'
import { formatDateTimeRu } from '@/shared/lib/date'
import type { Expense } from '@shared/operations'

const props = defineProps<{ id: string; editable: boolean }>()
const endpoint = '/operations/expenses/' + encodeURIComponent(props.id)
const items = ref<Expense[]>([])
const currency = ref('RUB')
const amount = ref<number>()
const note = ref('')
const busy = ref(true)
const error = ref('')
const totals = computed(() => {
  const sums: Record<string, number> = {}
  for (const i of items.value) sums[i.currency] = (sums[i.currency] ?? 0) + Math.round(i.amount * 100)
  return sums
})
function money(value: number, code: string) {
  return value.toLocaleString('ru-RU', { style: 'currency', currency: code })
}
onMounted(async () => {
  try {
    items.value = (await http.get<{ items: Expense[] }>(endpoint)).items
  } catch (e) {
    error.value = errorMessage(e, 'Не удалось открыть историю')
  } finally {
    busy.value = false
  }
})
async function add() {
  busy.value = true
  error.value = ''
  try {
    const { item } = await http.post<{ item: Expense }>(endpoint, {
      amount: amount.value,
      currency: currency.value,
      note: note.value,
    })
    items.value.unshift(item)
    note.value = ''
    amount.value = undefined
  } catch (e) {
    error.value = errorMessage(e, 'Не удалось записать расход')
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <div class="expenses">
    <strong v-for="(total, code) in totals" :key="code">Всего · {{ money(total / 100, code) }}</strong>
    <form v-if="editable" @submit.prevent="add">
      <label
        >Сумма<input class="ui-control" v-model.number="amount" type="number" required min="0.01" step="0.01"
      /></label>
      <label
        >Валюта<select v-model="currency" class="ui-control">
          <option v-for="c in ['RUB', 'KZT', 'USD', 'EUR', 'CNY']" :key="c">{{ c }}</option>
        </select></label
      >
      <label class="wide"
        >Статья расхода<input
          v-model.trim="note"
          class="ui-control"
          maxlength="500"
          required
          placeholder="Например, замена фильтра"
      /></label>
      <UiButton type="submit" :disabled="busy || !note" variant="primary">Записать расход</UiButton>
    </form>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="!items.length && !busy">Расходы ещё не записаны</p>
    <article v-for="i in items" :key="i.id">
      <strong>{{ money(i.amount, i.currency) }} · {{ i.note }}</strong>
      <p>{{ formatDateTimeRu(i.at) }} · {{ i.actor }}</p>
    </article>
  </div>
</template>
<style scoped>
.expenses,
form {
  display: grid;
  gap: 12px;
  overflow-wrap: anywhere;
}
form {
  grid-template-columns: minmax(0, 1fr) 100px;
}
.wide,
button {
  grid-column: 1/-1;
}
article {
  border-top: 1px solid var(--border);
  padding-top: 8px;
}
</style>
