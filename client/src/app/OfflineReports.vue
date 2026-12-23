<script setup lang="ts">
import { computed, ref } from 'vue'
import { cached, enqueue, type DailyReportDraft } from '@/entities/daily-report'
import { ReportForm } from '@/features/report-form'
const cache = cached()
const selected = ref('')
const note = ref('')
const obj = computed(() => cache?.objects.find((o) => o.id === selected.value))
function save(d: DailyReportDraft) {
  if (!cache || cached()?.id !== cache.id) {
    note.value = 'Срок доверия истёк. Подключитесь к сети и войдите снова.'
    return
  }
  try {
    enqueue(cache.id, d)
    note.value = 'Смена добавлена в очередь. Отправка после проверки входа.'
    selected.value = ''
  } catch (e) {
    note.value = String(e)
  }
}
</script>
<template>
  <main v-if="cache" class="offline">
    <h1>Отчёты без сети</h1>
    <p>Доступны объекты из последней загрузки. Архив, назначения и остатки требуют связи.</p>
    <p role="status">{{ note }}</p>
    <select v-model="selected" class="ui-control" aria-label="Объект">
      <option value="">Выберите объект</option>
      <option v-for="o in cache.objects" :key="o.id" :value="o.id">{{ o.name }} · {{ o.location }}</option>
    </select>
    <ReportForm
      v-if="obj"
      :key="obj.id"
      :offline-id="cache.id"
      :object-id="obj.id"
      :object-title="obj.name"
      :works="obj.works"
      :reports="[]"
      @submit="save"
      @cancel="selected = ''"
    />
    <button @click="$emit('retry')">Проверить подключение</button>
  </main>
</template>
<style scoped>
.offline {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100dvh;
  max-width: 720px;
  margin: auto;
  padding: 16px;
}
button {
  min-height: 44px;
}
</style>
