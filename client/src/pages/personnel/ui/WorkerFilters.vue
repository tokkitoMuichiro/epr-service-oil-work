<script setup lang="ts">
import { ref } from 'vue'
import type { Brigade } from '@/entities/brigade'
import {
  EMPLOYMENT_STATUS_LABEL,
  WORKER_STATUS_LABEL,
  type EmploymentStatus,
  type WorkerStatus,
} from '@/entities/personnel'
import { IconFilter, UiButton, UiDialog } from '@/shared/ui'
import { NO_BRIGADE, TESTING_FILTER_OPTIONS, type TestingFilter } from '../model/use-worker-list'

defineProps<{ brigades: Brigade[]; activeCount: number; showTesting?: boolean }>()
const emit = defineEmits<{ reset: [] }>()

const employment = defineModel<'' | EmploymentStatus>('employment', { required: true })
const status = defineModel<'' | WorkerStatus>('status', { required: true })
const documents = defineModel<'' | 'expired' | 'expiring'>('documents', { required: true })
const brigade = defineModel<string>('brigade', { required: true })
const testing = defineModel<TestingFilter>('testing', { default: '' })
const isOpen = ref(false)
</script>

<template>
  <UiButton :variant="activeCount ? 'primary' : 'ghost'" aria-haspopup="dialog" @click="isOpen = true">
    <IconFilter :size="16" />
    Фильтры<span v-if="activeCount" class="count"> · {{ activeCount }}</span>
  </UiButton>
  <UiDialog :open="isOpen" title="Фильтры сотрудников" @close="isOpen = false">
    <div class="fields">
      <label class="field">
        <span>Статус в компании</span>
        <select class="ui-control" v-model="employment">
          <option value="">Все</option>
          <option v-for="(label, value) in EMPLOYMENT_STATUS_LABEL" :key="value" :value="value">{{ label }}</option>
        </select>
      </label>
      <label class="field">
        <span>Занятость на объектах</span>
        <select class="ui-control" v-model="status">
          <option value="">Все</option>
          <option v-for="(label, value) in WORKER_STATUS_LABEL" :key="value" :value="value">{{ label }}</option>
        </select>
      </label>
      <label class="field">
        <span>Сроки документов</span>
        <select class="ui-control" v-model="documents">
          <option value="">Все</option>
          <option value="expired">Просрочены</option>
          <option value="expiring">Истекают</option>
        </select>
      </label>
      <label class="field">
        <span>Бригада</span>
        <select class="ui-control" v-model="brigade">
          <option value="">Все</option>
          <option :value="NO_BRIGADE">Без бригады</option>
          <option v-for="b in brigades" :key="b.id" :value="b.id">{{ b.name }}</option>
        </select>
      </label>
      <label v-if="showTesting" class="field">
        <span>Проверка знаний</span>
        <select class="ui-control" v-model="testing">
          <option value="">Все</option>
          <option v-for="o in TESTING_FILTER_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
      </label>
    </div>
    <template #footer>
      <UiButton :disabled="!activeCount" variant="ghost" @click="emit('reset')">Сбросить фильтры</UiButton>
      <UiButton variant="primary" @click="isOpen = false">Готово</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.fields, .field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-2);
}
.fields { gap: var(--space-4); }
.field > span { font-size: var(--font-size-sm); font-weight: 600; }
.count { font-variant-numeric: tabular-nums; }
</style>
