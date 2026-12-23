<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  CONDITION_LABEL,
  CARD_KIND_OPTIONS,
  ConditionBadge,
  DEFAULT_CONDITION_OPTIONS,
  DocumentsMark,
  REPAIR_LEAVE_BLOCK_MESSAGE,
  REPAIR_STALE_MARKER,
  REPAIR_WAREHOUSE_CONDITION_OPTIONS,
  VEHICLE_KIND_OPTIONS,
  canAcceptTransfer,
  canCancelPendingTransfer,
  canTransferItem,
  identityLabel,
  isPendingAccept,
  isRepairStaleRow,
  matchesEquipmentQuery,
  pendingOfferLabel,
  positionsLabel,
  repairOrigin,
  showRepairTransferHint,
  sortEquipmentBy,
  useEquipmentStore,
  type AssetCategory,
  type EquipmentItem,
  type EquipmentSortKey,
} from '@/entities/equipment'
import { EquipmentFormDialog } from '@/features/equipment-form'
import { FillRemarkDialog } from '@/features/equipment-fill-review'
import { TransferDialog } from '@/features/equipment-transfer'
import { shortFullName } from '@shared/person-name'
import { useIsMobile } from '@/shared/lib/media'
import { useFitPagination, useInfiniteWindow } from '@/shared/lib/pagination'
import { useColumnSort } from '@/shared/lib/sort'
import { IconArrowUp, IconClose, UiButton, UiClipText, UiPagination, UiState } from '@/shared/ui'
import EquipmentCardDialog from './EquipmentCardDialog.vue'

const props = withDefaults(
  defineProps<{
    items: EquipmentItem[]
    category: AssetCategory
    emptyTitle?: string
    emptyText?: string
    hideConditionFilter?: boolean
    showOwner?: boolean
    showRepairSender?: boolean
  }>(),
  {
    emptyTitle: 'Здесь пока пусто',
    emptyText: 'Позиции появятся после создания или передачи.',
    showOwner: true,
    showRepairSender: false,
  },
)

const store = useEquipmentStore()
const isMobile = useIsMobile()

const query = ref('')
const kindFilter = ref('')
const selectedIds = ref<string[]>([])
const detailId = ref<string | null>(null)
const route = useRoute()
const router = useRouter()
watch(() => [route.query.item, props.items] as const, ([id,items]) => {
  if (typeof id === 'string' && items.some(i => i.id === id)) {
    detailId.value = id
    void router.replace({ query: { ...route.query, item: undefined } })
  }
}, { immediate: true })
const transferItems = ref<EquipmentItem[]>([])
const isTransferOpen = ref(false)
const editItem = ref<EquipmentItem | null>(null)
const remarkItem = ref<EquipmentItem | null>(null)
const listRef = ref<HTMLElement | null>(null)
const sentinelEl = ref<HTMLElement | null>(null)
const showScrollTop = ref(false)

const auth = computed(() => store.auth)
const transfers = computed(() => store.transfers)
const isCard = computed(() => props.category === 'CARD')

const kindOptions = computed(() => {
  if (props.category === 'VEHICLE') return VEHICLE_KIND_OPTIONS
  if (props.category === 'CARD') return CARD_KIND_OPTIONS
  return props.showRepairSender ? REPAIR_WAREHOUSE_CONDITION_OPTIONS : DEFAULT_CONDITION_OPTIONS
})

const kindPlaceholder = computed(() => {
  if (props.category === 'VEHICLE') return 'Все виды ТС'
  if (props.category === 'CARD') return 'Все типы карт'
  return 'Все состояния'
})

const searchPlaceholder = computed(() => {
  if (props.category === 'VEHICLE') return 'Поиск: марка, госномер'
  if (props.category === 'CARD') return 'Поиск: название, номер'
  return 'Название или номер'
})

const { sortKey, sortDirection, toggleSort, ariaSort, arrow } = useColumnSort<EquipmentSortKey>('name')

function origin(item: EquipmentItem) {
  return repairOrigin(item, transfers.value)
}

function ownerText(item: EquipmentItem) {
  const label = store.labelForOwner(item)
  return item.ownerType === 'USER' ? shortFullName(label) : label
}

function ownerTip(item: EquipmentItem) {
  const label = store.labelForOwner(item)
  const sent = props.showRepairSender ? origin(item) : null
  return sent ? `${label} · отправил: ${sent.by} (${sent.from})` : label
}

function idText(item: EquipmentItem) {
  return item.type === 'CONSUMABLE' ? `${item.quantity} шт.` : identityLabel(item)
}

const inCategory = computed(() => props.items.filter((i) => i.category === props.category))

const visible = computed(() =>
  sortEquipmentBy(
    inCategory.value.filter((item) => {
      if (!matchesEquipmentQuery(item, query.value)) return false
      if (!kindFilter.value) return true
      if (props.category === 'VEHICLE') return item.vehicleKind === kindFilter.value
      if (props.category === 'CARD') return item.cardKind === kindFilter.value
      return item.condition === kindFilter.value
    }),
    sortKey.value,
    sortDirection.value,
    { owner: ownerText, identity: idText },
  ),
)

/** Page and scroll reset when the user opens another list, not when a background refresh brings new data. */
const listScope = computed(() => [route.path, route.query.filter, route.query.userId].join('|'))
const resetOn = [query, kindFilter, sortKey, sortDirection, () => props.category, listScope]
const pager = useFitPagination(visible, { resetOn })
const infinite = useInfiniteWindow(visible, { enabled: isMobile, resetOn })
const pageItems = computed(() => (isMobile.value ? infinite.pageItems : pager.pageItems))

const selectable = computed(() =>
  visible.value.filter((i) => canTransferItem(auth.value, i, transfers.value, store.warehouses)),
)
const selectedItems = computed(() => store.items.filter((i) => selectedIds.value.includes(i.id)))
const isAllSelected = computed(
  () => selectable.value.length > 0 && selectable.value.every((i) => selectedIds.value.includes(i.id)),
)
const isAnyDialogOpen = computed(
  () => Boolean(detailId.value || isTransferOpen.value || editItem.value || remarkItem.value),
)

let observer: IntersectionObserver | null = null

function bindList(el: unknown) {
  const node = el instanceof HTMLElement ? el : null
  listRef.value = node
  pager.bindFit(isMobile.value ? null : node)
}

function bindSentinel(el: unknown) {
  sentinelEl.value = el instanceof HTMLElement ? el : null
}

function observeSentinel() {
  observer?.disconnect()
  observer = null
  const root = listRef.value
  const target = sentinelEl.value
  if (!root || !target || !infinite.hasMore) return
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) infinite.loadMore()
    },
    { root, rootMargin: '160px' },
  )
  observer.observe(target)
}

function onListScroll() {
  const el = listRef.value
  showScrollTop.value = Boolean(isMobile.value && el && el.scrollTop > 240)
}

function scrollToTop() {
  listRef.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

watch([listRef, sentinelEl, () => infinite.hasMore, isMobile], observeSentinel, { flush: 'post' })

watch(isMobile, () => {
  pager.bindFit(isMobile.value ? null : listRef.value)
  showScrollTop.value = false
})

watch([query, kindFilter, () => props.category, listScope], () => {
  if (listRef.value) listRef.value.scrollTop = 0
  showScrollTop.value = false
})

onBeforeUnmount(() => observer?.disconnect())

watch(
  () => [props.category, props.items] as const,
  () => {
    const allowed = new Set(selectable.value.map((i) => i.id))
    selectedIds.value = selectedIds.value.filter((id) => allowed.has(id))
  },
)

watch(
  () => props.category,
  () => {
    kindFilter.value = ''
  },
)

function isSelected(item: EquipmentItem) {
  return selectedIds.value.includes(item.id)
}

function canTransferRow(item: EquipmentItem) {
  return canTransferItem(auth.value, item, transfers.value, store.warehouses)
}

function transferHint(item: EquipmentItem) {
  return showRepairTransferHint(auth.value, item, transfers.value, store.warehouses)
}

function staleRow(item: EquipmentItem) {
  return isRepairStaleRow(item, transfers.value, store.warehouses)
}

function toggle(item: EquipmentItem) {
  if (!canTransferRow(item)) return
  selectedIds.value = isSelected(item)
    ? selectedIds.value.filter((id) => id !== item.id)
    : [...selectedIds.value, item.id]
}

function toggleAll() {
  selectedIds.value = isAllSelected.value ? [] : selectable.value.map((i) => i.id)
}

function rowState(item: EquipmentItem) {
  if (item.fillStatus === 'NEEDS_FIX') return 'fix'
  if (item.fillStatus === 'PENDING_REVIEW') return 'review'
  if (isPendingAccept(item, transfers.value)) return 'pending'
  return ''
}

function openTransfer(items: EquipmentItem[]) {
  transferItems.value = items
  isTransferOpen.value = true
}

function onTransferred() {
  selectedIds.value = []
}
</script>

<template>
  <div class="board ui-fill-panel">
    <div class="board__chrome ui-fill-chrome">
      <slot name="sticky" />
      <div class="toolbar" :class="{ 'toolbar--extra': $slots.filter && (!hideConditionFilter || category !== 'EQUIPMENT') }">
        <input v-model="query" class="toolbar__search ui-control" type="search" :placeholder="searchPlaceholder" aria-label="Поиск" />
        <slot name="filter" />
        <select v-if="!hideConditionFilter || category !== 'EQUIPMENT'" v-model="kindFilter" class="toolbar__select ui-control" :aria-label="kindPlaceholder">
          <option value="">{{ kindPlaceholder }}</option>
          <option v-for="opt in kindOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
        <span class="toolbar__count">{{ positionsLabel(visible.length) }}</span>
      </div>
    </div>

    <p v-if="store.actionError && !isAnyDialogOpen" class="alert" role="alert">
      {{ store.actionError }}
      <button type="button" aria-label="Скрыть" @click="store.clearActionError()"><IconClose :size="16" /></button>
    </p>

    <div v-if="selectedIds.length" class="selection" role="region" aria-label="Выбранные позиции">
      <span>Выбрано: <strong>{{ positionsLabel(selectedIds.length) }}</strong></span>
      <div class="selection__actions">
        <UiButton size="sm" variant="primary" @click="openTransfer(selectedItems)">Передать выбранные</UiButton>
        <UiButton size="sm" variant="ghost" @click="selectedIds = []">Снять выбор</UiButton>
      </div>
    </div>

    <UiState
      v-if="!visible.length"
      :title="inCategory.length ? 'Ничего не найдено' : emptyTitle"
      :text="inCategory.length ? 'Измените поиск или фильтр.' : emptyText"
    />

    <template v-else>
      <div class="rows" :class="{ 'rows--no-owner': !showOwner }">
        <div class="rows__head">
          <span class="cell cell--check">
            <input
              type="checkbox"
              :checked="isAllSelected"
              :disabled="!selectable.length"
              aria-label="Выбрать все доступные для передачи"
              @change="toggleAll"
            />
          </span>
          <span class="cell cell--name" :aria-sort="ariaSort('name')">
            <button type="button" class="ui-sort" :class="{ 'ui-sort--active': sortKey === 'name' }" @click="toggleSort('name')">
              Наименование<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('name') }}</span>
            </button>
          </span>
          <span class="cell cell--id" :aria-sort="ariaSort('identity')">
            <button type="button" class="ui-sort" :class="{ 'ui-sort--active': sortKey === 'identity' }" @click="toggleSort('identity')">
              № / кол-во<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('identity') }}</span>
            </button>
          </span>
          <span class="cell cell--condition" :aria-sort="ariaSort('condition')">
            <button
              type="button"
              class="ui-sort"
              :class="{ 'ui-sort--active': sortKey === 'condition' }"
              title="Состояние"
              aria-label="Состояние"
              @click="toggleSort('condition')"
            >
              Состояние<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('condition') }}</span>
            </button>
          </span>
          <span class="cell cell--docs" :aria-sort="ariaSort('documents')">
            <button
              type="button"
              class="ui-sort"
              :class="{ 'ui-sort--active': sortKey === 'documents' }"
              title="Документы"
              aria-label="Документы"
              @click="toggleSort('documents')"
            >
              Файлы<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('documents') }}</span>
            </button>
          </span>
          <span v-if="showOwner" class="cell cell--owner" :aria-sort="ariaSort('owner')">
            <button type="button" class="ui-sort" :class="{ 'ui-sort--active': sortKey === 'owner' }" @click="toggleSort('owner')">
              Владелец<span class="ui-sort__arrow" aria-hidden="true">{{ arrow('owner') }}</span>
            </button>
          </span>
          <span class="cell cell--actions" />
        </div>
        <div :ref="bindList" class="rows__body list ui-fill-scroll" @scroll.passive="onListScroll">
          <ul class="rows__list">
            <li
              v-for="item in pageItems"
              :key="item.id"
              class="rows__item rows__item--wrap"
              :class="{ 'rows__item--selected': isSelected(item) }"
              :data-state="rowState(item)"
              tabindex="0"
              @keydown.enter.self.prevent="detailId = item.id"
              @click="detailId = item.id"
            >
              <span class="cell cell--check" @click.stop>
                <input
                  type="checkbox"
                  :checked="isSelected(item)"
                  :disabled="!canTransferRow(item)"
                  :aria-label="`Выбрать ${item.name}`"
                  @change="toggle(item)"
                />
              </span>
              <span class="cell cell--name">
                <UiClipText tag="strong" class="name" :text="item.name" />
                <span class="id-inline mono">{{ idText(item) }}</span>
                <span
                  v-if="showRepairSender && staleRow(item)"
                  class="stale ui-badge ui-badge--warn"
                  :title="REPAIR_STALE_MARKER"
                >
                  {{ REPAIR_STALE_MARKER }}
                </span>
                <UiClipText
                  v-if="pendingOfferLabel(item, transfers)"
                  class="pending"
                  :text="pendingOfferLabel(item, transfers)"
                />
              </span>
              <span class="cell cell--id">
                <UiClipText class="mono" :text="idText(item)" />
              </span>
              <span class="cell cell--condition">
                <span v-if="!isCard" class="condition-text"><ConditionBadge compact :condition="item.condition" /> {{ CONDITION_LABEL[item.condition] }}</span>
                <span v-else class="muted">—</span>
              </span>
              <span class="cell cell--docs">
                <DocumentsMark :has-documents="item.hasDocuments" />
              </span>
              <span v-if="showOwner" class="cell cell--owner">
                <UiClipText :text="ownerText(item)" :tip="ownerTip(item)" />
              </span>
              <span class="cell cell--actions" @click.stop>
                <button
                  v-if="canAcceptTransfer(auth, item, transfers)"
                  type="button"
                  class="link link--accent"
                  :disabled="store.busy"
                  @click="store.acceptTransfer(item.id)"
                >
                  Принять
                </button>
                <button
                  v-else-if="canCancelPendingTransfer(auth, item, transfers)"
                  type="button"
                  class="link"
                  :disabled="store.busy"
                  @click="store.cancelTransfer(item.id)"
                >
                  Отменить
                </button>
                <button
                  v-else
                  type="button"
                  class="link"
                  :disabled="!canTransferRow(item)"
                  :title="transferHint(item) ? REPAIR_LEAVE_BLOCK_MESSAGE : undefined"
                  @click="openTransfer([item])"
                >
                  Передать
                </button>
              </span>
            </li>
          </ul>
          <div v-if="infinite.hasMore" :ref="bindSentinel" class="list__sentinel" aria-hidden="true" />
        </div>
      </div>
      <UiPagination
        v-if="!isMobile && pager.isPaged"
        v-model:page="pager.page"
        class="ui-fill-chrome"
        :total="pager.total"
        :page-size="pager.pageSize"
      />
      <button
        v-if="isMobile && showScrollTop"
        type="button"
        class="scroll-top"
        aria-label="Наверх"
        @click="scrollToTop"
      >
        <IconArrowUp :size="20" />
      </button>
    </template>

    <EquipmentCardDialog
      :item-id="detailId"
      @close="detailId = null"
      @transfer="openTransfer([$event])"
      @edit="editItem = $event"
      @remark="remarkItem = $event"
    />
    <TransferDialog :open="isTransferOpen" :items="transferItems" @close="isTransferOpen = false" @saved="onTransferred" />
    <EquipmentFormDialog
      :open="Boolean(editItem)"
      :category="editItem?.category ?? category"
      :item="editItem"
      @close="editItem = null"
    />
    <FillRemarkDialog :open="Boolean(remarkItem)" :item="remarkItem" @close="remarkItem = null" />
  </div>
</template>

<style scoped>
.condition-text {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  font-size: var(--font-size-xs);
  line-height: var(--line-height-tight);
  white-space: nowrap;
}

.board {
  gap: var(--space-3);
  min-width: 0;
  max-width: 100%;
  overflow-x: clip;
}

.board__chrome {
  display: grid;
  gap: var(--space-2);
}

.toolbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 10rem) auto;
  gap: var(--space-2);
  align-items: center;
  min-width: 0;
}

.toolbar--extra {
  grid-template-columns: minmax(0, 1fr) minmax(0, 12rem) minmax(0, 10rem) auto;
}

.toolbar__search,
.toolbar__select {
  width: 100%;
  min-width: 0;
}

.toolbar__count {
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.selection {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius);
  background: var(--surface-inverse);
  color: var(--text-on-inverse);
  font-size: var(--font-size-sm);
  box-shadow: var(--shadow-raised);
  outline: 1px solid var(--border-inverse-edge);
  outline-offset: -1px;
}

.selection__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  max-width: 100%;
}

.selection__actions :deep(.btn--ghost) {
  border-color: var(--border-inverse-strong);
  background: transparent;
  color: var(--text-on-inverse);
}

.list {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  max-width: 100%;
  overflow-x: clip;
}

.rows {
  --check-col: var(--tap-size);
  --name-col: minmax(0, 2.65fr);
  --id-col: minmax(0, 0.9fr);
  --condition-col: 9.5rem;
  --docs-col: 3.5rem;
  --owner-col: minmax(0, 1.05fr);
  --actions-col: var(--ui-rows-actions);
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  min-height: 0;
  max-width: 100%;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  background: var(--surface-card);
  overflow: hidden;
}

.rows__head,
.rows__item {
  display: grid;
  grid-template-columns:
    var(--check-col)
    var(--name-col)
    var(--id-col)
    var(--condition-col)
    var(--docs-col)
    var(--owner-col)
    var(--actions-col);
  align-items: center;
  gap: var(--space-2);
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  min-height: var(--control-height-sm);
  max-height: var(--control-height-sm);
  padding: 0 var(--space-3);
  overflow: hidden;
}

.rows--no-owner .rows__head,
.rows--no-owner .rows__item {
  grid-template-columns:
    var(--check-col)
    var(--name-col)
    var(--id-col)
    var(--condition-col)
    var(--docs-col)
    var(--actions-col);
}

.rows__head {
  flex: 0 0 auto;
  min-height: var(--control-height-sm);
  max-height: var(--control-height-sm);
  overflow: hidden;
  scrollbar-gutter: stable;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--table-head-bg);
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
  font-weight: 700;
}

.rows__body {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  scrollbar-gutter: stable;
}

.rows__list {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.rows__item {
  min-height: var(--control-height-sm);
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-card);
  cursor: pointer;
}

.rows__list .rows__item:first-child {
  border-top: 0;
}

.rows__item[data-state='pending'] {
  box-shadow: inset 3px 0 0 var(--status-warn-solid);
}

.rows__item[data-state='fix'] {
  background: var(--status-bad-bg);
  box-shadow: inset 3px 0 0 var(--status-bad-solid);
}

.rows__item[data-state='review'] {
  box-shadow: inset 3px 0 0 var(--accent);
}

.rows__item--selected:not([data-state='fix']) {
  background: var(--row-selected-bg);
}

.cell {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  max-width: 100%;
  max-height: 100%;
  overflow: hidden;
}

.cell--name {
  min-width: 0;
  max-width: 100%;
}

.rows__head .cell {
  white-space: nowrap;
}

.cell--id {
  min-width: 0;
}

.cell--condition {
  justify-content: flex-start;
  min-width: 0;
}

.cell--docs {
  justify-content: center;
  min-width: 0;
}

.cell--owner {
  min-width: 0;
}

.cell--check {
  justify-content: center;
  min-width: var(--check-col);
  max-width: var(--check-col);
}

.cell--actions {
  justify-content: flex-end;
  box-sizing: border-box;
  min-width: var(--actions-col);
  width: var(--actions-col);
  max-width: var(--actions-col);
}

.cell--check input {
  width: 20px;
  height: 20px;
  margin: 0;
  accent-color: var(--accent-strong);
  cursor: pointer;
}

.cell--check input:disabled {
  cursor: not-allowed;
}

.id-inline {
  display: none;
}

.name {
  flex: 1 1 auto;
  min-width: 0;
  font-weight: 600;
}

.pending {
  flex: 0 1 8rem;
  min-width: 0;
  max-width: 8rem;
  color: var(--status-warn-fg);
  font-size: var(--font-size-xs);
  font-weight: 600;
}

.stale {
  flex: none;
  font-size: var(--font-size-2xs);
  font-weight: 700;
  letter-spacing: 0;
  white-space: nowrap;
}

.mono {
  font-variant-numeric: tabular-nums;
}

.muted {
  color: var(--text-secondary);
}

.link {
  max-width: 100%;
  min-height: calc(var(--control-height-sm) - 4px);
  height: calc(var(--control-height-sm) - 4px);
  padding: 0 var(--space-2);
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-link);
  font-size: var(--font-size-sm);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.link--accent {
  background: var(--accent-strong);
  color: var(--text-on-accent);
}

.link:disabled {
  color: var(--text-disabled);
  cursor: not-allowed;
}

.link--accent:disabled {
  background: var(--surface-sunken);
}

.list__sentinel {
  height: 1px;
}

.scroll-top {
  position: fixed;
  right: calc(var(--space-4) + var(--safe-right));
  bottom: calc(var(--header-height) + var(--space-3) + var(--safe-bottom));
  z-index: var(--z-header);
  display: grid;
  place-items: center;
  width: var(--tap-size);
  height: var(--tap-size);
  padding: 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  background: var(--surface-raised);
  color: var(--text-primary);
  box-shadow: var(--shadow-raised);
  cursor: pointer;
}

@media (hover: hover) and (pointer: fine) {
  .rows__item:hover {
    z-index: 2;
    outline: 1px solid var(--border-strong);
    outline-offset: -1px;
  }

  .rows__item:hover:not([data-state='fix']):not(.rows__item--selected) {
    background: var(--row-hover-bg);
  }

  .link:not(:disabled):hover {
    background: var(--accent-subtle);
  }

  .link--accent:not(:disabled):hover {
    background: var(--accent-strong-hover);
  }

  .selection__actions :deep(.btn--ghost:hover) {
    background: var(--surface-inverse-hover);
    color: var(--text-on-inverse);
  }

  .scroll-top:hover {
    border-color: var(--border-strong);
  }
}

@media (max-width: 860px) {
  .board__chrome {
    gap: var(--space-1);
  }

  .toolbar {
    grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
    gap: var(--space-2);
  }

  .toolbar--extra .toolbar__search {
    grid-column: 1 / -1;
  }

  .toolbar__count {
    display: none;
  }

  .rows {
    --condition-col: 5.8rem;
    --docs-col: 1.5rem;
    --owner-col: minmax(0, 1.05fr);
    --actions-col: 5.75rem;
    border: 0;
    background: none;
    overflow: visible;
  }

  .rows__head {
    display: none;
  }

  .rows__head,
  .rows__item {
    gap: var(--space-1);
    padding: 0 var(--space-2);
  }

  .rows .rows__item {
    grid-template-columns: var(--check-col) minmax(0, 1fr) auto;
    grid-template-areas:
      'check name name'
      'check condition action'
      'check owner docs';
    align-items: center;
    max-height: none;
    height: auto;
    margin-bottom: var(--space-1);
    padding: var(--space-2);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    background: var(--surface-card);
  }

  .rows--no-owner .rows__item {
    grid-template-columns: var(--check-col) minmax(0, 1fr) auto;
    grid-template-areas:
      'check name name'
      'check condition action'
      'check docs action';
  }

  .rows__body {
    scrollbar-gutter: auto;
  }

  .cell--check {
    grid-area: check;
    align-self: stretch;
  }

  .cell--name {
    grid-area: name;
    flex-direction: column;
    align-items: flex-start;
    gap: 0;
    min-width: 0;
    max-width: none;
    max-height: none;
    overflow: visible;
  }

  .name {
    flex: 0 0 auto;
    width: 100%;
  }

  .name :deep(.clip-text__label) {
    white-space: normal;
    overflow: visible;
    text-overflow: unset;
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  .id-inline {
    display: block;
    width: 100%;
    color: var(--text-secondary);
    font-size: var(--font-size-sm);
    font-weight: 500;
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  .cell--id {
    display: none;
  }

  .cell--condition {
    grid-area: condition;
    min-width: 0;
    overflow-wrap: anywhere;
    line-height: 1.2;
    overflow: visible;
    justify-content: flex-start;
  }

  .cell--docs {
    grid-area: docs;
    justify-self: end;
    min-width: 1.5rem;
    max-width: 1.5rem;
    margin-right: var(--space-2);
  }

  .cell--owner {
    grid-area: owner;
    min-width: 0;
    max-width: none;
    justify-content: flex-start;
    color: var(--text-secondary);
    font-size: var(--font-size-sm);
  }

  .cell--owner :deep(.clip-text__label) {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .cell--actions {
    grid-area: action;
    align-self: stretch;
    align-items: center;
    width: auto;
    min-width: 0;
    max-width: none;
  }

  .rows__list .rows__item:first-child {
    border-top: 1px solid var(--border-subtle);
  }

  .rows__head {
    padding-left: var(--space-2);
    background: var(--surface-app);
  }

  .pending,
  .cell--condition .muted {
    display: none;
  }

  .cell--actions :deep(.btn),
  .link {
    min-height: var(--tap-size);
    height: auto;
  }
}

@media (max-width: 560px) {
  .rows {
    --actions-col: 5.5rem;
  }

  .selection {
    padding: var(--space-2) var(--space-3);
  }

  .selection__actions {
    width: 100%;
  }

  .selection__actions :deep(.btn) {
    flex: 1 1 auto;
    min-height: var(--tap-size);
  }
}

@media (max-width: 360px) {
  .toolbar { grid-template-columns: minmax(0, 1fr); }
}

@media (forced-colors: active) {
  .selection {
    border: 1px solid CanvasText;
  }
}
</style>
