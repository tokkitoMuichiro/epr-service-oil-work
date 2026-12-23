<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { CONDITION_OPTIONS, isIncomingFor, canConfirmFill, ownsItem, canCreate, canViewAllList, useEquipmentStore } from '@/entities/equipment'
import { EquipmentFormDialog } from '@/features/equipment-form'
import { UiButton, UiState } from '@/shared/ui'
import { EquipmentBoard } from '@/widgets/equipment-board'
import { addLabel, useRouteCategory } from '../model/category'
import InventoryDialog from './InventoryDialog.vue'
import CategoryTabs from './CategoryTabs.vue'
import EquipmentExportMenu from './EquipmentExportMenu.vue'

const store = useEquipmentStore()
const route = useRoute()
const router = useRouter()
const category = useRouteCategory()
const isCreateOpen = ref(false)

const isAll = computed(() => route.meta.scope === 'all')
const hasAccess = computed(() => !isAll.value || canViewAllList(store.auth))
const workflowFilters = [
  ['incoming', 'К приёмке'], ['review', 'На проверке'], ['fix', 'Исправить'],
] as const
const conditions = CONDITION_OPTIONS.map(({value, label}) => ({
  value: value === 'NEEDS_REPAIR' ? 'repair' : value === 'IN_REPAIR' ? 'service' : value,
  condition: value,
  label: value === 'NEEDS_REPAIR' ? 'Требуют ремонта' : label,
}))
const currentFilter = computed({
  get: () => typeof route.query.filter === 'string' && route.query.filter !== 'due' ? route.query.filter : '',
  set: (filter: string) => { void router.push({ query: { ...route.query, filter: filter || undefined } }) },
})
const condition = computed(() => conditions.find(option => option.value === currentFilter.value)?.condition)
const items = computed(() => (isAll.value ? store.items : store.myItems).filter(item => {
  if (condition.value) return item.condition === condition.value
  switch (currentFilter.value) {
    case 'incoming': return isIncomingFor(store.auth, item, store.transfers)
    case 'review': return item.fillStatus === 'PENDING_REVIEW' && canConfirmFill(store.auth, item)
    case 'fix': return item.fillStatus === 'NEEDS_FIX' && ownsItem(store.auth, item)
    case 'user': return item.ownerType === 'USER'
    case 'base': return item.ownerType === 'WAREHOUSE'
    default: return true
  }
}))
const inventory = computed(() => items.value.filter(i => i.category === category.value))
</script>

<template>
  <UiState v-if="!hasAccess" title="Нет доступа" text="Полный список доступен ролям с правом «Видеть всё»." />
  <div v-else class="page ui-fill-page">
    <div class="page__bar ui-fill-chrome">
      <CategoryTabs :active="category" :items="items" />
      <div class="page__actions">
        <UiButton v-if="canCreate(store.auth)" variant="primary" @click="isCreateOpen = true">
          <span class="ui-hide-mobile">{{ addLabel(category) }}</span>
          <span class="page__add-short">Добавить</span>
        </UiButton>
        <InventoryDialog :items="inventory" />
        <EquipmentExportMenu />
      </div>
    </div>
    <div class="panel ui-fill-panel">
      <EquipmentBoard
        :items="items"
        :category="category"
        :hide-condition-filter="true"
        :empty-text="isAll ? 'В учёте пока нет позиций этой категории.' : 'За вами пока ничего не числится.'"
      >
        <template #filter>
          <select v-model="currentFilter" class="ui-control equipment-filter" aria-label="Фильтр оборудования">
            <option value="">Все позиции</option>
            <optgroup label="Состояние">
              <option v-for="option in conditions" :key="option.value" :value="option.value">{{ option.label }}</option>
            </optgroup>
            <optgroup label="Действия">
              <option v-for="[key, label] in workflowFilters" :key="key" :value="key">{{ label }}</option>
            </optgroup>
            <optgroup label="Местонахождение">
              <option value="user">У сотрудников</option>
              <option value="base">На базах</option>
            </optgroup>
          </select>
        </template>
      </EquipmentBoard>
    </div>
    <EquipmentFormDialog :open="isCreateOpen" :category="category" @close="isCreateOpen = false" />
  </div>
</template>

<style scoped src="./panel.css"></style>
<style scoped>
.equipment-filter { min-width: 0; width: 100%; }
.page__actions :deep(.menu), .page__actions .btn { order: 0; }
@media (max-width: 560px) {
  .page__bar { flex-wrap: wrap; }
  .page__bar > :first-child { flex: 1 0 100%; }
  .page__actions { flex-wrap: wrap; justify-content: flex-start; margin-left: 0; }
}
</style>
