<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { todayIso } from '@shared/dates'
import { maintenanceDue, isIncomingFor, canConfirmFill, ownsItem, canCreate, canViewAllList, useEquipmentStore } from '@/entities/equipment'
import { EquipmentFormDialog } from '@/features/equipment-form'
import { UiButton, UiState } from '@/shared/ui'
import { EquipmentBoard } from '@/widgets/equipment-board'
import { addLabel, useRouteCategory } from '../model/category'
import InventoryDialog from './InventoryDialog.vue'
import CategoryTabs from './CategoryTabs.vue'
import EquipmentExportMenu from './EquipmentExportMenu.vue'

const store = useEquipmentStore()
const route = useRoute()
const category = useRouteCategory()
const isCreateOpen = ref(false)

const isAll = computed(() => route.meta.scope === 'all')
const hasAccess = computed(() => !isAll.value || canViewAllList(store.auth))
const filters = [
  ['', 'Все'], ['incoming', 'К приёмке'], ['repair', 'Требуют ремонта'], ['service', 'В ремонте'], ['due', 'ТО и поверка ≤ 30 дней'],
  ['review', 'На проверке'], ['fix', 'Исправить'], ['user', 'У сотрудников'], ['base', 'На базах'],
] as const
const quick = computed(() => String(route.query.filter ?? ''))
const items = computed(() => (isAll.value ? store.items : store.myItems).filter(item => {
  switch (quick.value) {
    case 'incoming': return isIncomingFor(store.auth, item, store.transfers)
    case 'review': return item.fillStatus === 'PENDING_REVIEW' && canConfirmFill(store.auth, item)
    case 'fix': return item.fillStatus === 'NEEDS_FIX' && ownsItem(store.auth, item)
    case 'repair': return item.condition === 'NEEDS_REPAIR'
    case 'service': return item.condition === 'IN_REPAIR'
    case 'due': return !!maintenanceDue(item, todayIso())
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
        <EquipmentExportMenu />
      </div>
    </div>
    <nav class="quick-links ui-fill-chrome" aria-label="Быстрые фильтры оборудования">
      <InventoryDialog :items="inventory" />
      <RouterLink v-for="[key,label] in filters" :key="key" :class="{ chosen: key === quick }"
        :to="{ query: { filter: key || undefined } }">{{ label }}</RouterLink>
    </nav>
    <div class="panel ui-fill-panel">
      <EquipmentBoard
        :items="items"
        :category="category"
        :empty-text="isAll ? 'В учёте пока нет позиций этой категории.' : 'За вами пока ничего не числится.'"
      />
    </div>
    <EquipmentFormDialog :open="isCreateOpen" :category="category" @close="isCreateOpen = false" />
  </div>
</template>

<style scoped src="./panel.css"></style>
