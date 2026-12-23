<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { canCreateFor, positionsLabel, useEquipmentStore } from '@/entities/equipment'
import { EquipmentFormDialog } from '@/features/equipment-form'
import { shortFullName } from '@shared/person-name'
import { IconChevronsLeft, IconPersonnel, UiButton, UiState } from '@/shared/ui'
import { EquipmentBoard } from '@/widgets/equipment-board'
import { addLabel, useRouteCategory } from '../model/category'
import CategoryTabs from './CategoryTabs.vue'
import EquipmentExportMenu from './EquipmentExportMenu.vue'

const PEOPLE_COLLAPSED_KEY = 'erp-equipment-people-collapsed'

const store = useEquipmentStore()
const route = useRoute()
const router = useRouter()
const category = useRouteCategory()
const isCreateOpen = ref(false)
const search = ref('')
const isPeopleCollapsed = ref(localStorage.getItem(PEOPLE_COLLAPSED_KEY) === '1')
const peopleList = ref<HTMLElement | null>(null)

const people = computed(() => {
  const q = search.value.trim().toLowerCase()
  return store.people.filter((p) => {
    if (store.itemsOfUser(p.id).length === 0) return false
    return !q || p.fullName.toLowerCase().includes(q)
  })
})

const userId = computed(() => {
  const fromQuery = typeof route.query.userId === 'string' ? route.query.userId : ''
  if (people.value.some((p) => p.id === fromQuery)) return fromQuery
  return people.value.find((p) => p.id !== store.persona.id)?.id ?? people.value[0]?.id ?? ''
})

const person = computed(() => people.value.find((p) => p.id === userId.value) ?? null)
const items = computed(() => (userId.value ? store.itemsOfUser(userId.value) : []))

const canAddHere = computed(() =>
  canCreateFor(store.auth, { condition: 'OK', ownerType: 'USER', ownerUserId: userId.value, ownerWarehouseId: '' }),
)

watch(isPeopleCollapsed, (collapsed) => {
  localStorage.setItem(PEOPLE_COLLAPSED_KEY, collapsed ? '1' : '0')
})

watch(userId, async (id) => {
  if (!id || isPeopleCollapsed.value) return
  await nextTick()
  peopleList.value
    ?.querySelector<HTMLElement>('.people__item--active')
    ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
})

function select(id: string) {
  void router.replace({ query: { ...route.query, userId: id } })
}

function personLabel(id: string, fullName: string, short = false) {
  const name = short ? shortFullName(fullName) : fullName
  return `${name}${id === store.persona.id ? ' (вы)' : ''}`
}
</script>

<template>
  <div class="layout ui-fill-page" :class="{ 'layout--collapsed': isPeopleCollapsed }">
    <label v-if="people.length" class="picker ui-fill-chrome">
      <span class="ui-overline">Сотрудник</span>
      <select class="ui-control" :value="userId" @change="select(($event.target as HTMLSelectElement).value)">
        <option v-for="p in people" :key="p.id" :value="p.id">
          {{ personLabel(p.id, p.fullName, true) }} — {{ positionsLabel(store.itemsOfUser(p.id).length) }}
        </option>
      </select>
    </label>

    <div class="page__bar ui-fill-chrome">
      <CategoryTabs :active="category" :items="items" />
      <div class="page__actions">
        <UiButton v-if="canAddHere" variant="primary" @click="isCreateOpen = true">
          <span class="ui-hide-mobile">{{ addLabel(category) }}</span>
          <span class="page__add-short">Добавить</span>
        </UiButton>
        <EquipmentExportMenu />
      </div>
    </div>

    <div class="layout__body">
      <aside class="people" :class="{ 'people--collapsed': isPeopleCollapsed }" aria-label="Сотрудники">
        <button
          type="button"
          class="people__toggle"
          :aria-label="isPeopleCollapsed ? 'Развернуть список сотрудников' : 'Свернуть список сотрудников'"
          :title="isPeopleCollapsed ? 'Развернуть список' : 'Свернуть список'"
          :aria-expanded="!isPeopleCollapsed"
          @click="isPeopleCollapsed = !isPeopleCollapsed"
        >
          <IconChevronsLeft class="people__toggle-icon" :size="18" />
          <span v-if="!isPeopleCollapsed" class="people__toggle-label">Свернуть</span>
        </button>

        <div v-show="!isPeopleCollapsed" ref="peopleList" class="people__list">
          <input
            v-model="search"
            class="people__search ui-control"
            type="search"
            placeholder="Поиск сотрудника"
            aria-label="Поиск сотрудника"
          />
          <button
            v-for="p in people"
            :key="p.id"
            type="button"
            class="people__item"
            :class="{ 'people__item--active': p.id === userId }"
            :title="personLabel(p.id, p.fullName)"
            @click="select(p.id)"
          >
            <strong>{{ personLabel(p.id, p.fullName, true) }}</strong>
            <span class="num">{{ positionsLabel(store.itemsOfUser(p.id).length) }}</span>
          </button>
          <p v-if="!people.length" class="muted">Никого не найдено</p>
        </div>
      </aside>

      <UiState
        v-if="!person"
        :title="search.trim() ? 'Никого не найдено' : 'За сотрудниками ничего не числится'"
        :icon="IconPersonnel"
        :text="search.trim() ? 'Измените поиск.' : 'Сотрудник появится здесь, когда примет оборудование.'"
      />
      <div v-else class="panel">
        <EquipmentBoard :items="items" :category="category" empty-text="За сотрудником ничего не числится.">
          <template #sticky>
            <div class="person-head">
              <h2 class="panel__title">{{ person.fullName }}</h2>
              <p class="panel__text">Позиции, которые числятся за сотрудником.</p>
            </div>
          </template>
        </EquipmentBoard>
      </div>
    </div>

    <EquipmentFormDialog
      :open="isCreateOpen"
      :category="category"
      :owner="{ ownerType: 'USER', ownerUserId: userId }"
      @close="isCreateOpen = false"
    />
  </div>
</template>

<style scoped src="./panel.css"></style>

<style scoped>
.layout {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  width: 100%;
  min-width: 0;
}

.layout :deep(.page__bar),
.page__bar {
  width: 100%;
  flex: 0 0 auto;
}

.layout__body {
  display: grid;
  grid-template-columns: minmax(220px, 260px) minmax(0, 1fr);
  gap: var(--space-4);
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  min-height: 0;
  align-items: stretch;
}

.layout--collapsed .layout__body {
  grid-template-columns: var(--control-height) minmax(0, 1fr);
  gap: var(--space-3);
}

.people {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  align-items: stretch;
  min-width: 0;
  min-height: 0;
  padding: 2px;
  overflow: hidden;
}

.people__list {
  display: grid;
  gap: var(--space-2);
  align-content: start;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
}

.people__search {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--surface-app);
}

.people--collapsed {
  overflow: visible;
}

.people__toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  flex: 0 0 auto;
  width: 100%;
  min-height: var(--control-height);
  padding: 0 var(--space-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
  font-weight: 600;
  cursor: pointer;
}

.people--collapsed .people__toggle {
  width: var(--control-height);
  height: var(--control-height);
  padding: 0;
}

.people--collapsed .people__toggle-icon {
  transform: rotate(180deg);
}

.people__toggle-label {
  flex: 1;
  text-align: left;
}

.people__item {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  min-height: calc(var(--control-height) + var(--space-3));
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  background: var(--surface-card);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease;
}

.people__item strong,
.people__item .num {
  display: block;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: var(--line-height-base);
}

.people__item strong {
  font-size: var(--font-size-sm);
  font-weight: 600;
  color: var(--text-primary);
}

.people__item .num {
  font-size: var(--font-size-xs);
  color: var(--text-secondary);
}

.people__item--active {
  border-color: var(--accent);
  background: var(--accent-subtle);
  color: var(--text-primary);
  box-shadow: inset 3px 0 0 var(--accent);
}

@media (hover: hover) and (pointer: fine) {
  .people__toggle:hover,
  .people__item:not(.people__item--active):hover {
    border-color: var(--border-strong);
  }
}

.picker {
  display: none;
}

.person-head .panel__title {
  margin-bottom: 0;
}

.person-head .panel__text {
  margin: var(--space-1) 0 0;
}

.layout__body > .panel {
  min-height: 0;
}

@media (max-width: 860px) {
  .layout,
  .layout--collapsed {
    gap: var(--space-3);
  }

  .layout__body,
  .layout--collapsed .layout__body {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-3);
  }

  .picker {
    display: grid;
    gap: var(--space-1);
  }

  .people {
    display: none;
  }

  .person-head {
    display: none;
  }
}
</style>
