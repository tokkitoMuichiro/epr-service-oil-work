<script setup lang="ts">
import { computed, ref } from 'vue'
import { TRANSFER_STATUS_LABEL, pluralRu, useEquipmentStore, type TransferStatus } from '@/entities/equipment'
import { formatDateTimeRu } from '@/shared/lib/date'
import { useScrollList } from '@/shared/lib/pagination'
import { compareLocale, compareNumber, useColumnSort } from '@/shared/lib/sort'
import { IconArrowUp, IconEquipment, UiClipText, UiPagination, UiState } from '@/shared/ui'
import TransferPhotos from './TransferPhotos.vue'
import EquipmentExportMenu from './EquipmentExportMenu.vue'

const store = useEquipmentStore()
const selected = ref('')
const transfer = computed(()=>store.transfers.find(t=>t.id===selected.value))

type HistorySortKey = 'date' | 'name' | 'from' | 'to' | 'qty' | 'actor' | 'status'

const query = ref('')
const actor = ref('')
const status = ref<'' | TransferStatus>('')
const { sortKey, sortDirection, toggleSort, ariaSort, arrow } = useColumnSort<HistorySortKey>('date', 'desc')

const actors = computed(() => [...new Set(store.transfers.map((t) => t.actorName))].sort((a, b) => a.localeCompare(b, 'ru')))

const rows = computed(() => {
  const q = query.value.trim().toLowerCase()
  const list = store.transfers.filter((t) => {
    if (actor.value && t.actorName !== actor.value) return false
    if (status.value && t.status !== status.value) return false
    if (!q) return true
    return [t.equipmentName, t.factoryNumber, t.fromLabel, t.toLabel].some((v) => v?.toLowerCase().includes(q))
  })
  return list.sort((a, b) => {
    if (sortKey.value === 'qty') return compareNumber(a.quantity, b.quantity, sortDirection.value) || compareLocale(a.equipmentName, b.equipmentName, 'asc')
    if (sortKey.value === 'status') return compareLocale(TRANSFER_STATUS_LABEL[a.status], TRANSFER_STATUS_LABEL[b.status], sortDirection.value)
    if (sortKey.value === 'name') return compareLocale(a.equipmentName, b.equipmentName, sortDirection.value)
    if (sortKey.value === 'from') return compareLocale(a.fromLabel, b.fromLabel, sortDirection.value)
    if (sortKey.value === 'to') return compareLocale(a.toLabel, b.toLabel, sortDirection.value)
    if (sortKey.value === 'actor') return compareLocale(a.actorName, b.actorName, sortDirection.value)
    return compareLocale(a.createdAt, b.createdAt, sortDirection.value)
  })
})

const list = useScrollList(rows, { resetOn: [query, actor, status, sortKey, sortDirection] })

function tone(value: TransferStatus) {
  if (value === 'PENDING') return 'warn'
  if (value === 'COMPLETED') return 'ok'
  return 'bad'
}

function nameTip(t: { equipmentName: string; factoryNumber?: string | null }) {
  return t.factoryNumber ? `${t.equipmentName} · ${t.factoryNumber}` : t.equipmentName
}
</script>

<template>
  <div class="page ui-fill-page">
    <TransferPhotos v-if="transfer" :key="transfer.id" :id="transfer.id" :name="nameTip(transfer)"
      :editable="store.auth.can('edit_all') || [transfer.fromUserId,transfer.toUserId,transfer.actorUserId].includes(store.persona.id)"
      @close="selected = ''"/>
    <div class="panel ui-fill-panel">
      <div class="filters ui-fill-chrome">
        <input v-model="query" class="ui-control" type="search" placeholder="Поиск: позиция, откуда, куда" aria-label="Поиск" />
        <select v-model="actor" class="ui-control" aria-label="Кто передал">
          <option value="">Автор</option>
          <option v-for="name in actors" :key="name" :value="name">{{ name }}</option>
        </select>
        <select v-model="status" class="ui-control" aria-label="Статус">
          <option value="">Статус</option>
          <option v-for="(label, value) in TRANSFER_STATUS_LABEL" :key="value" :value="value">{{ label }}</option>
        </select>
        <div class="filters__export">
          <EquipmentExportMenu />
        </div>
      </div>

      <p class="count muted ui-fill-chrome">{{ rows.length }} {{ pluralRu(rows.length, 'передача', 'передачи', 'передач') }}</p>

      <UiState v-if="!rows.length" title="Передач нет" :icon="IconEquipment" text="Измените фильтры или дождитесь первых передач." />

      <div v-else class="ui-rows history-rows">
        <div class="ui-rows__head">
          <span class="ui-rows__cell cell--date" :aria-sort="ariaSort('date')">
            <button type="button" class="ui-sort" :class="{ 'ui-sort--active': sortKey === 'date' }" @click="toggleSort('date')">
              Дата<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('date') }}</span>
            </button>
          </span>
          <span class="ui-rows__cell ui-rows__cell--name cell--name" :aria-sort="ariaSort('name')">
            <button type="button" class="ui-sort" :class="{ 'ui-sort--active': sortKey === 'name' }" @click="toggleSort('name')">
              Позиция<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('name') }}</span>
            </button>
          </span>
          <span class="ui-rows__cell cell--from" :aria-sort="ariaSort('from')">
            <button type="button" class="ui-sort" :class="{ 'ui-sort--active': sortKey === 'from' }" @click="toggleSort('from')">
              Откуда<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('from') }}</span>
            </button>
          </span>
          <span class="ui-rows__cell cell--to" :aria-sort="ariaSort('to')">
            <button type="button" class="ui-sort" :class="{ 'ui-sort--active': sortKey === 'to' }" @click="toggleSort('to')">
              Куда<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('to') }}</span>
            </button>
          </span>
          <span class="ui-rows__cell cell--qty" :aria-sort="ariaSort('qty')">
            <button type="button" class="ui-sort" :class="{ 'ui-sort--active': sortKey === 'qty' }" @click="toggleSort('qty')">
              Кол-во<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('qty') }}</span>
            </button>
          </span>
          <span class="ui-rows__cell cell--actor" :aria-sort="ariaSort('actor')">
            <button type="button" class="ui-sort" :class="{ 'ui-sort--active': sortKey === 'actor' }" @click="toggleSort('actor')">
              Кто<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('actor') }}</span>
            </button>
          </span>
          <span class="ui-rows__cell cell--status" :aria-sort="ariaSort('status')">
            <button type="button" class="ui-sort" :class="{ 'ui-sort--active': sortKey === 'status' }" @click="toggleSort('status')">
              Статус<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('status') }}</span>
            </button>
          </span>
        </div>
        <div :ref="list.bindList" class="ui-rows__body ui-fill-scroll" @scroll.passive="list.onListScroll">
          <ul class="ui-rows__list" aria-label="История передач">
            <li v-for="t in list.pageItems" :key="t.id" class="ui-rows__item">
              <span class="ui-rows__cell cell--date">
                <UiClipText :text="formatDateTimeRu(t.createdAt)" />
              </span>
              <span class="ui-rows__cell ui-rows__cell--name cell--name">
                <button class="photos" type="button" :title="nameTip(t)" @click="selected = t.id">{{ t.equipmentName }} · Фото</button>
                <UiClipText v-if="t.factoryNumber" class="muted" :text="t.factoryNumber" />
              </span>
              <span class="ui-rows__cell cell--from">
                <UiClipText :text="t.fromLabel" />
              </span>
              <span class="ui-rows__cell cell--to">
                <UiClipText :text="t.toLabel" />
              </span>
              <span class="ui-rows__cell cell--route">
                <UiClipText :text="`${t.fromLabel} → ${t.toLabel}`" />
              </span>
              <span class="ui-rows__cell cell--qty">
                <UiClipText :text="String(t.quantity)" />
              </span>
              <span class="ui-rows__cell cell--actor">
                <UiClipText :text="t.actorName" />
              </span>
              <span class="ui-rows__cell cell--status">
                <span class="ui-badge" :class="`ui-badge--${tone(t.status)}`" :data-tone="tone(t.status)">{{
                  TRANSFER_STATUS_LABEL[t.status]
                }}</span>
              </span>
            </li>
          </ul>
          <div v-if="list.infinite.hasMore" :ref="list.bindSentinel" class="ui-rows__sentinel" aria-hidden="true" />
        </div>
      </div>
      <UiPagination
        v-if="!list.isMobile && list.pager.isPaged"
        v-model:page="list.pager.page"
        class="pager ui-fill-chrome"
        :total="list.pager.total"
        :page-size="list.pager.pageSize"
      />
      <button
        v-if="list.isMobile && list.showScrollTop"
        type="button"
        class="ui-scroll-top"
        aria-label="Наверх"
        @click="list.scrollToTop"
      >
        <IconArrowUp :size="20" />
      </button>
    </div>
  </div>
</template>

<style scoped src="./panel.css"></style>

<style scoped>
.photos { color: var(--text-link); background:none; border:0; cursor:pointer; font-weight:600; padding:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:100%; text-align:left; }
.filters {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) repeat(2, minmax(140px, 0.7fr)) auto;
  gap: var(--space-2);
  align-items: center;
}

.filters input,
.filters select {
  width: 100%;
}

.filters__export {
  justify-self: end;
}

.count {
  margin: var(--space-3) 0;
  font-size: var(--font-size-xs);
  font-variant-numeric: tabular-nums;
}

.history-rows {
  --ui-rows-columns:
    minmax(0, 8rem)
    minmax(0, 1.5fr)
    minmax(0, 1fr)
    minmax(0, 1fr)
    minmax(0, 3.5rem)
    minmax(0, 0.9fr)
    8rem;
  font-size: var(--font-size-xs);
}

.history-rows .ui-rows__head,
.history-rows .ui-rows__item {
  min-height: var(--control-height-sm);
  max-height: var(--control-height-sm);
}

.history-rows .ui-rows__cell {
  min-width: 0;
}

.cell--date {
  min-width: 0;
  max-width: 8rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}

.cell--name {
  min-width: 0;
  max-width: none;
}

.cell--name .muted {
  flex: 0 1 4.5rem;
  min-width: 0;
  max-width: 5.5rem;
  color: var(--text-secondary);
  font-size: var(--font-size-2xs);
}

.cell--from,
.cell--to,
.cell--actor {
  min-width: 0;
  max-width: none;
}

.cell--qty {
  justify-content: center;
  min-width: 0;
  max-width: none;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.cell--qty :deep(.ui-sort) {
  justify-content: center;
}

.cell--status {
  flex: none;
  justify-content: flex-end;
  min-width: 8rem;
  max-width: 8rem;
  overflow: visible;
}

.cell--status .ui-badge {
  flex: none;
}

.cell--route {
  display: none;
}

.muted {
  color: var(--text-secondary);
}

@media (max-width: 860px) {
  .filters {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  }

  .filters input {
    grid-column: 1 / -1;
  }

  .filters__export {
    justify-self: end;
  }

  .count {
    margin: var(--space-2) 0;
    font-size: var(--font-size-2xs);
  }

  .history-rows .ui-rows__item {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: 'name name' 'route status';
    max-height: none;
    height: auto;
    gap: var(--space-1) var(--space-2);
    padding-block: var(--space-2);
  }

  .photos, .cell--route :deep(.clip-text__label) {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .cell--name {
    grid-area: name;
  }

  .cell--name .muted {
    display: none;
  }

  .cell--route {
    display: flex;
    grid-area: route;
    min-width: 0;
    max-width: none;
    color: var(--text-secondary);
  }

  .cell--status {
    grid-area: status;
    min-width: 0;
    max-width: none;
  }

  .cell--date,
  .cell--from,
  .cell--to,
  .cell--qty,
  .cell--actor {
    display: none;
  }

  .pager {
    margin-top: var(--space-2);
  }
}
</style>
