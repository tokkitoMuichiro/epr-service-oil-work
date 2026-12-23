<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useEquipmentRouteName } from '@/shared/lib/equipment-routes'
import { REPAIR_STALE_MARKER, canStockWarehouse, useEquipmentStore } from '@/entities/equipment'
import { EquipmentFormDialog } from '@/features/equipment-form'
import { shortFullName } from '@shared/person-name'
import { IconChevron, IconEquipment, UiButton, UiState } from '@/shared/ui'
import { EquipmentBoard } from '@/widgets/equipment-board'
import { useRouteCategory } from '../model/category'
import CategoryTabs from './CategoryTabs.vue'
import EquipmentExportMenu from './EquipmentExportMenu.vue'

const store = useEquipmentStore()
const route = useRoute()
const { nameOf } = useEquipmentRouteName()
const category = useRouteCategory()
const isCreateOpen = ref(false)

const warehouseId = computed(() => String(route.params.id ?? ''))
const warehouse = computed(() => store.warehouses.find((w) => w.id === warehouseId.value) ?? null)
const isRepair = computed(() => warehouse.value?.id === store.repairWarehouse?.id)
const items = computed(() => store.itemsOnWarehouse(warehouseId.value))
const keepers = computed(() => {
  const names = warehouse.value?.keeperIds.map((id) => shortFullName(store.personName(id))) ?? []
  return names.length ? names.join(', ') : 'не назначены'
})
const hasKeepers = computed(() =>
  Boolean(warehouse.value?.keeperIds.some((id) => store.people.some((p) => p.id === id))),
)
const canStock = computed(() => !isRepair.value && canStockWarehouse(store.auth, warehouseId.value))
</script>

<template>
  <UiState v-if="!warehouse" title="База не найдена" :icon="IconEquipment" text="Возможно, её удалили.">
    <RouterLink class="back" :to="{ name: nameOf('equipment-warehouses') }">К списку баз</RouterLink>
  </UiState>

  <div v-else class="page ui-fill-page">
    <RouterLink class="back ui-fill-chrome" :to="{ name: nameOf('equipment-warehouses') }"><IconChevron class="back__icon" :size="18" />Все базы</RouterLink>

    <div class="panel head ui-fill-chrome">
      <div>
        <h2 class="panel__title">{{ warehouse.name }}</h2>
        <p class="panel__text">
          <template v-if="warehouse.address">{{ warehouse.address }} · </template>Кладовщики: {{ keepers }}
        </p>
        <p v-if="isRepair" class="panel__text">
          Здесь только два состояния: «В ремонте» и «Отремонтировано». Поступление всегда в «В ремонте»; передать
          позицию дальше можно только после «Отремонтировано». В колонке владельца видно, кто отправил в ремонт.
          Позиции дольше 7 дней в ремонте помечаются «{{ REPAIR_STALE_MARKER }}».
        </p>
        <p v-if="!hasKeepers" class="notice" role="status">
          Кладовщики не назначены — уведомления {{ isRepair ? 'о поступлении и долгом ремонте' : 'о передачах на эту базу' }}
          никто не получит. Назначьте их в списке баз.
        </p>
      </div>
    </div>

    <div class="page__bar ui-fill-chrome">
      <CategoryTabs :active="category" :items="items" />
      <div class="page__actions">
        <UiButton v-if="canStock" variant="primary" @click="isCreateOpen = true">
          <span class="ui-hide-mobile">Внести на базу</span>
          <span class="page__add-short">Добавить</span>
        </UiButton>
        <EquipmentExportMenu />
      </div>
    </div>

    <div class="panel">
      <EquipmentBoard
        :items="items"
        :category="category"
        :show-repair-sender="isRepair"
        empty-title="На базе пусто"
        empty-text="Передайте оборудование на эту базу или внесите новую позицию."
      />
    </div>

    <EquipmentFormDialog
      :open="isCreateOpen"
      :category="category"
      :owner="{ ownerType: 'WAREHOUSE', ownerWarehouseId: warehouse.id }"
      @close="isCreateOpen = false"
    />
  </div>
</template>

<style scoped src="./panel.css"></style>

<style scoped>
.back {
  justify-self: start;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-height: var(--tap-size);
  color: var(--text-link);
  font-size: var(--font-size-sm);
  font-weight: 600;
  text-decoration: none;
}

.back__icon {
  transform: rotate(90deg);
}

@media (hover: hover) and (pointer: fine) {
  .back:hover {
    text-decoration: underline;
  }
}

.head .panel__text:last-child {
  margin-bottom: 0;
}

.notice {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--status-warn-border);
  border-radius: var(--radius);
  background: var(--status-warn-bg);
  color: var(--status-warn-fg);
  font-size: var(--font-size-sm);
}
</style>