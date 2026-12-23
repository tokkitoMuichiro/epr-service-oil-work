<script setup lang="ts">
import ExpensePanel from './ExpensePanel.vue'
import qrcode from 'qrcode-generator'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  CATEGORY_LABEL,
  EQUIPMENT_DOCUMENT_MAX_BYTES,
  FILL_STATUS_LABEL,
  HISTORY_ACTION_LABEL,
  REMARK_TEXT_MAX,
  REPAIR_LEAVE_BLOCK_MESSAGE,
  assetDisplayName,
  canAcceptTransfer,
  canCancelPendingTransfer,
  canConfirmFill,
  canCreateRemark,
  canDeleteItem,
  canEditDocuments,
  canEditItem,
  canEditRemark,
  canFlagFill,
  canTransferItem,
  equipmentTypeLabel,
  identityLabel,
  identityTitle,
  normalizeRemarkText,
  pendingOfferLabel,
  repairOrigin,
  showRepairTransferHint,
  useEquipmentStore,
  type EquipmentDocument,
  type EquipmentHistoryEntry,
  type EquipmentItem,
  type EquipmentRemark,
} from '@/entities/equipment'
import { DOCUMENT_UPLOAD_ACCEPT } from '@shared/files'
import { ConditionSelect } from '@/features/equipment-condition'
import { formatDateTimeRu } from '@/shared/lib/date'
import { formatFileSize } from '@/shared/lib/file'
import { useFileViewer } from '@/shared/lib/use-file-viewer'
import {
  FileBusyChip,
  IconClose,
  IconPencil,
  IconTrash,
  UiButton,
  UiDialog,
  UiFileDrop,
  UiFileViewer,
  askConfirm,
} from '@/shared/ui'

const props = defineProps<{ itemId: string | null }>()
const emit = defineEmits<{
  close: []
  transfer: [item: EquipmentItem]
  edit: [item: EquipmentItem]
  remark: [item: EquipmentItem]
}>()

const store = useEquipmentStore()

type CardTab = 'costs' | 'main' | 'documents' | 'history'

const CARD_TABS: { id: CardTab; label: string }[] = [
  { id: 'main', label: 'Основное' },
  { id: 'documents', label: 'Документы' },
  { id: 'costs', label: 'Расходы' },
  { id: 'history', label: 'История' },
]

const activeTab = ref<CardTab>('main')

const history = ref<EquipmentHistoryEntry[]>([])
const historyStatus = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const historyError = ref('')

const remarks = ref<EquipmentRemark[]>([])
const remarksStatus = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const remarksError = ref('')
const remarkDraft = ref('')
const remarkEditId = ref<string | null>(null)
const remarkEditText = ref('')
const remarkBusy = ref(false)
const remarkFormError = ref('')

const item = computed(() => store.findItem(props.itemId))
const qr = computed(() => {
  if (!item.value) return ''
  const url = new URL('/equipment', location.origin)
  url.searchParams.set('item', item.value.id)
  const code = qrcode(0, 'M')
  code.addData(url.href)
  code.make()
  return code.createDataURL(5, 20)
})
const auth = computed(() => store.auth)
const transfers = computed(() => store.transfers)
const visibleTabs = computed(() =>
  item.value?.category === 'CARD' ? CARD_TABS.filter((tab) => tab.id !== 'documents') : CARD_TABS,
)
const currentTab = computed(() =>
  visibleTabs.value.some((tab) => tab.id === activeTab.value) ? activeTab.value : 'main',
)

/** Keep wheel on nested list scrollports inside the dialog body. */
function onNestedWheel(event: WheelEvent) {
  const target = event.currentTarget
  if (!(target instanceof HTMLElement)) return
  const { scrollTop, scrollHeight, clientHeight } = target
  if (scrollHeight <= clientHeight + 1) return
  const delta = event.deltaY
  const atTop = scrollTop <= 0 && delta < 0
  const atBottom = scrollTop + clientHeight >= scrollHeight - 1 && delta > 0
  if (atTop || atBottom) return
  target.scrollTop += delta
  event.preventDefault()
  event.stopPropagation()
}

let nestedScrollEl: HTMLElement | null = null

function bindNestedScroll(el: unknown) {
  if (nestedScrollEl) {
    nestedScrollEl.removeEventListener('wheel', onNestedWheel)
    nestedScrollEl = null
  }
  if (!(el instanceof HTMLElement)) return
  el.addEventListener('wheel', onNestedWheel, { passive: false })
  nestedScrollEl = el
}

onBeforeUnmount(() => bindNestedScroll(null))

const {

  isOpen: viewerOpen,
  isLoading: viewerLoading,
  isDownloadBusy,
  downloadBusyName,
  error: viewerError,
  fileName: viewerFileName,
  mimeType: viewerMimeType,
  objectUrl: viewerObjectUrl,
  previewBlob: viewerBlob,
  openPath: openViewerPath,
  close: closeViewer,
  download: downloadViewer,
  retry: retryViewer,
} = useFileViewer()

async function openDocument(doc: EquipmentDocument) {
  if (!item.value) return
  store.actionError = ''
  const result = await openViewerPath({
    path: `/equipment/${item.value.id}/documents/${doc.id}/file`,
    fileName: doc.fileName,
    mimeType: doc.mimeType,
  })
  if (result.mode === 'error' && !viewerOpen.value) {
    store.actionError = result.message
  }
}

const offer = computed(() => (item.value ? pendingOfferLabel(item.value, transfers.value) : ''))
const origin = computed(() =>
  item.value && item.value.ownerWarehouseId === store.repairWarehouse?.id ? repairOrigin(item.value, transfers.value) : null,
)

const canTransfer = computed(() =>
  item.value ? canTransferItem(auth.value, item.value, transfers.value, store.warehouses) : false,
)
const transferBlockedHint = computed(() =>
  item.value ? showRepairTransferHint(auth.value, item.value, transfers.value, store.warehouses) : false,
)
const canWriteRemark = computed(() =>
  item.value ? canCreateRemark(auth.value, item.value, transfers.value) : false,
)

function historyLabel(action: EquipmentHistoryEntry['action']) {
  return HISTORY_ACTION_LABEL[action]
}

async function loadHistory(id: string) {
  historyStatus.value = 'loading'
  historyError.value = ''
  try {
    history.value = await store.fetchHistory(id)
    historyStatus.value = 'ready'
  } catch (e) {
    history.value = []
    historyStatus.value = 'error'
    historyError.value = e instanceof Error ? e.message : 'Не удалось загрузить историю'
  }
}

async function loadRemarks(id: string) {
  remarksStatus.value = 'loading'
  remarksError.value = ''
  remarkFormError.value = ''
  remarkEditId.value = null
  try {
    remarks.value = await store.fetchRemarks(id)
    remarksStatus.value = 'ready'
  } catch (e) {
    remarks.value = []
    remarksStatus.value = 'error'
    remarksError.value = e instanceof Error ? e.message : 'Не удалось загрузить примечания'
  }
}

watch(
  () => [props.itemId, item.value?.updatedAt] as const,
  ([id], previous) => {
    if (!id) return
    if (id !== previous?.[0]) {
      store.clearActionError()
      activeTab.value = 'main'
      remarkDraft.value = ''
      remarkEditId.value = null
      remarkFormError.value = ''
      history.value = []
      historyStatus.value = 'idle'
      historyError.value = ''
    }
    void loadRemarks(id)
    if (activeTab.value === 'history' || historyStatus.value !== 'idle') void loadHistory(id)
  },
  { immediate: true },
)

watch(currentTab, (tab) => {
  const id = props.itemId
  if (tab === 'history' && id && historyStatus.value === 'idle') void loadHistory(id)
})

watch(item, (current) => {
  if (props.itemId && !current && store.isReady) emit('close')
})

async function remove() {
  const current = item.value
  if (!current) return
  const confirmed = await askConfirm({
    title: `Удалить «${current.name}»?`,
    message: 'Удаление нельзя отменить.',
    confirmText: 'Удалить',
  })
  if (confirmed && (await store.removeItem(current.id))) emit('close')
}

async function submitRemark() {
  const current = item.value
  if (!current) return
  const normalized = normalizeRemarkText(remarkDraft.value)
  if ('error' in normalized) {
    remarkFormError.value = normalized.error
    return
  }
  remarkBusy.value = true
  remarkFormError.value = ''
  try {
    const created = await store.createRemark(current.id, normalized.text)
    remarks.value = [created, ...remarks.value.filter((r) => r.id !== created.id)]
    remarkDraft.value = ''
    void loadHistory(current.id)
  } catch (e) {
    remarkFormError.value = e instanceof Error ? e.message : 'Не удалось добавить примечание'
  } finally {
    remarkBusy.value = false
  }
}

function startEditRemark(remark: EquipmentRemark) {
  remarkEditId.value = remark.id
  remarkEditText.value = remark.text
  remarkFormError.value = ''
}

function cancelEditRemark() {
  remarkEditId.value = null
  remarkEditText.value = ''
}

async function saveEditRemark() {
  const current = item.value
  const remarkId = remarkEditId.value
  if (!current || !remarkId) return
  const normalized = normalizeRemarkText(remarkEditText.value)
  if ('error' in normalized) {
    remarkFormError.value = normalized.error
    return
  }
  remarkBusy.value = true
  remarkFormError.value = ''
  try {
    const updated = await store.updateRemark(current.id, remarkId, normalized.text)
    remarks.value = remarks.value.map((r) => (r.id === updated.id ? updated : r))
    remarkEditId.value = null
    remarkEditText.value = ''
    void loadHistory(current.id)
  } catch (e) {
    remarkFormError.value = e instanceof Error ? e.message : 'Не удалось сохранить примечание'
  } finally {
    remarkBusy.value = false
  }
}

async function deleteRemark(remark: EquipmentRemark) {
  const current = item.value
  if (!current) return
  const confirmed = await askConfirm({
    title: 'Удалить примечание?',
    message: 'Удаление нельзя отменить.',
    confirmText: 'Удалить',
  })
  if (!confirmed) return
  remarkBusy.value = true
  remarkFormError.value = ''
  try {
    await store.removeRemark(current.id, remark.id)
    remarks.value = remarks.value.filter((r) => r.id !== remark.id)
    if (remarkEditId.value === remark.id) cancelEditRemark()
    void loadHistory(current.id)
  } catch (e) {
    remarkFormError.value = e instanceof Error ? e.message : 'Не удалось удалить примечание'
  } finally {
    remarkBusy.value = false
  }
}
</script>

<template>
  <UiDialog :open="Boolean(item)" :title="item ? assetDisplayName(item) : ''" wide @close="emit('close')">
    <template v-if="item" #header-actions>
      <button
        v-if="canEditItem(auth, item)"
        type="button"
        class="ui-icon-button"
        aria-label="Редактировать"
        title="Редактировать"
        @click="emit('edit', item)"
      >
        <IconPencil />
      </button>
      <button
        v-if="canDeleteItem(auth, item, transfers)"
        type="button"
        class="ui-icon-button head-danger"
        aria-label="Удалить"
        title="Удалить"
        :disabled="store.busy"
        @click="remove"
      >
        <IconTrash />
      </button>
    </template>

    <div v-if="item" class="card equipment-card">
      <div class="card__chrome">
        <p v-if="item.fillStatus !== 'OK'" class="fill" :data-status="item.fillStatus" role="status">
          <strong>{{ FILL_STATUS_LABEL[item.fillStatus] }}.</strong>
          <span v-if="item.fillComment"> {{ item.fillComment }}</span>
        </p>

        <details v-if="item.id" class="qr">
          <summary>QR-код карточки</summary>
          <a :href="qr" download="equipment.gif"><img :src="qr" width="170" alt="Скачать QR-код карточки оборудования"></a>
        </details>
        <dl class="facts">
          <div v-if="item.serviceDue"><dt>Следующее ТО</dt><dd>{{ item.serviceDue }}</dd></div>
          <div v-if="item.calibrationDue"><dt>Следующая поверка</dt><dd>{{ item.calibrationDue }}</dd></div>
          <div>
            <dt>Категория</dt>
            <dd>{{ CATEGORY_LABEL[item.category] }} · {{ equipmentTypeLabel(item) }}</dd>
          </div>
          <div>
            <dt>{{ item.type === 'CONSUMABLE' ? 'Количество' : identityTitle(item.category) }}</dt>
            <dd>{{ item.type === 'CONSUMABLE' ? `${item.quantity} шт.` : identityLabel(item) }}</dd>
          </div>
          <div>
            <dt>Владелец</dt>
            <dd>
              {{ store.labelForOwner(item) }}
              <span v-if="offer" class="offer ui-badge ui-badge--warn">{{ offer }}</span>
            </dd>
          </div>
          <div v-if="item.category !== 'CARD'">
            <dt>Состояние</dt>
            <dd><ConditionSelect :item="item" /></dd>
          </div>
          <div v-if="item.conditionNote" class="facts__wide">
            <dt>Пояснение</dt>
            <dd>{{ item.conditionNote }}</dd>
          </div>
          <div v-if="origin" class="facts__wide">
            <dt>Отправил в ремонт</dt>
            <dd>{{ origin.by }} · {{ origin.from }} · {{ formatDateTimeRu(origin.at) }}</dd>
          </div>
        </dl>

        <div class="actions">
          <UiButton v-if="canAcceptTransfer(auth, item, transfers)" size="sm" variant="primary" :disabled="store.busy" @click="store.acceptTransfer(item.id)">
            Принять
          </UiButton>
          <UiButton v-if="canTransfer" size="sm" variant="primary" @click="emit('transfer', item)">
            Передать
          </UiButton>
          <UiButton
            v-else-if="transferBlockedHint"
            size="sm"
            variant="primary"
            disabled
            :title="REPAIR_LEAVE_BLOCK_MESSAGE"
          >
            Передать
          </UiButton>
          <UiButton v-if="canCancelPendingTransfer(auth, item, transfers)" size="sm" variant="ghost" :disabled="store.busy" @click="store.cancelTransfer(item.id)">
            Отменить передачу
          </UiButton>
          <UiButton v-if="canFlagFill(auth, item, transfers)" size="sm" variant="danger" @click="emit('remark', item)">
            Замечание
          </UiButton>
          <UiButton v-if="canConfirmFill(auth, item)" size="sm" variant="primary" :disabled="store.busy" @click="store.confirmFill(item.id)">
            Подтвердить заполнение
          </UiButton>
        </div>
        <p v-if="transferBlockedHint" class="hint" role="status">{{ REPAIR_LEAVE_BLOCK_MESSAGE }}</p>

        <p v-if="store.actionError" class="alert" role="alert">
          {{ store.actionError }}
          <button type="button" aria-label="Скрыть" @click="store.clearActionError()"><IconClose :size="16" /></button>
        </p>

        <div class="tabs-bar">
          <div class="ui-segmented tabs" role="tablist" aria-label="Разделы карточки">
            <button
              v-for="tab in visibleTabs"
              :key="tab.id"
              type="button"
              role="tab"
              :aria-selected="currentTab === tab.id"
              @click="activeTab = tab.id"
            >
              {{ tab.label }}
            </button>
          </div>
        </div>
      </div>

      <section v-if="currentTab === 'main'" class="panel" aria-label="Основное">
        <h3 class="panel__title">Примечания</h3>
        <div :ref="bindNestedScroll" class="panel__scroll">
          <p v-if="remarksStatus === 'loading' && !remarks.length" class="muted">Загрузка…</p>
          <p v-else-if="remarksStatus === 'error'" class="error-text">{{ remarksError }}</p>
          <p v-else-if="!remarks.length" class="muted">Примечаний пока нет</p>
          <ul v-else class="remarks">
            <li v-for="entry in remarks" :key="entry.id">
              <template v-if="remarkEditId === entry.id">
                <label class="remarks__edit">
                  <span class="ui-sr-only">Текст примечания</span>
                  <textarea
                    v-model="remarkEditText"
                    rows="3"
                    :maxlength="REMARK_TEXT_MAX"
                    :disabled="remarkBusy"
                  />
                </label>
                <div class="remarks__edit-actions">
                  <UiButton type="button" size="sm" variant="ghost" :disabled="remarkBusy" @click="cancelEditRemark">
                    Отмена
                  </UiButton>
                  <UiButton type="button" size="sm" variant="primary" :disabled="remarkBusy" @click="saveEditRemark">
                    Сохранить
                  </UiButton>
                </div>
              </template>
              <template v-else>
                <p class="remarks__text">{{ entry.text }}</p>
                <div class="remarks__meta">
                  <time class="muted">{{ formatDateTimeRu(entry.createdAt) }}</time>
                  <span class="muted">{{ entry.authorName }}</span>
                </div>
                <div v-if="canEditRemark(auth, entry, item, transfers)" class="remarks__actions">
                  <button
                    type="button"
                    class="ui-icon-button"
                    aria-label="Изменить примечание"
                    title="Изменить"
                    :disabled="remarkBusy"
                    @click="startEditRemark(entry)"
                  >
                    <IconPencil :size="18" />
                  </button>
                  <button
                    type="button"
                    class="ui-icon-button remarks__danger"
                    aria-label="Удалить примечание"
                    title="Удалить"
                    :disabled="remarkBusy"
                    @click="deleteRemark(entry)"
                  >
                    <IconTrash :size="18" />
                  </button>
                </div>
              </template>
            </li>
          </ul>
        </div>
        <form v-if="canWriteRemark" class="remarks__form panel__foot" @submit.prevent="submitRemark">
          <label>
            <span>Новое примечание</span>
            <textarea
              v-model="remarkDraft"
              rows="3"
              :maxlength="REMARK_TEXT_MAX"
              placeholder="Например: заменили хомуты, нет упаковки"
              :disabled="remarkBusy"
            />
          </label>
          <div class="remarks__form-foot">
            <span class="muted">{{ remarkDraft.trim().length }}/{{ REMARK_TEXT_MAX }}</span>
            <UiButton type="submit" size="sm" variant="primary" :disabled="remarkBusy || !remarkDraft.trim()">
              Добавить
            </UiButton>
          </div>
        </form>
        <p v-if="remarkFormError" class="error-text panel__foot" role="alert">{{ remarkFormError }}</p>
      </section>

      <section v-else-if="currentTab === 'costs'" class="panel" aria-label="Расходы">
        <div :ref="bindNestedScroll" class="panel__scroll">
          <ExpensePanel :key="item.id" :id="item.id" :editable="canEditItem(auth, item)" />
        </div>
      </section>
      <section v-else-if="currentTab === 'documents'" class="panel" aria-label="Документы">
        <div :ref="bindNestedScroll" class="panel__scroll">
          <p v-if="!item.documents.length" class="muted">Документов нет</p>
          <ul v-else class="docs">
            <li v-for="doc in item.documents" :key="doc.id">
              <button type="button" class="docs__name" :title="`Открыть ${doc.fileName}`" @click="openDocument(doc)">
                {{ doc.fileName }}
              </button>
              <span class="muted">
                {{ [formatFileSize(doc.size), formatDateTimeRu(doc.addedAt), doc.addedBy].filter(Boolean).join(' · ') }}
              </span>
              <code>{{ doc.storagePath }}</code>
              <button
                v-if="canEditDocuments(auth, item)"
                type="button"
                class="docs__remove"
                :aria-label="`Удалить ${doc.fileName}`"
                :disabled="store.busy"
                @click="store.removeDocument(item.id, doc.id)"
              >
                <IconClose :size="18" />
              </button>
            </li>
          </ul>
        </div>
        <div v-if="canEditDocuments(auth, item)" class="panel__foot">
          <UiFileDrop
            :max-bytes="EQUIPMENT_DOCUMENT_MAX_BYTES"
            :accept="DOCUMENT_UPLOAD_ACCEPT"
            hint="PDF, JPG, PNG, DOCX"
            :disabled="store.busy"
            compact
            @pick="store.addDocuments(item.id, $event)"
          />
        </div>
      </section>

      <section v-else class="panel" aria-label="История">
        <div :ref="bindNestedScroll" class="panel__scroll">
          <p v-if="historyStatus === 'loading' && !history.length" class="muted">Загрузка…</p>
          <p v-else-if="historyStatus === 'error'" class="error-text">{{ historyError }}</p>
          <p v-else-if="!history.length" class="muted">Операций нет</p>
          <ol v-else class="history">
            <li v-for="entry in history" :key="entry.id">
              <div class="history__head">
                <strong>{{ historyLabel(entry.action) }}</strong>
                <time class="muted">{{ formatDateTimeRu(entry.createdAt) }}</time>
              </div>
              <div>{{ entry.details }}</div>
              <div class="muted">{{ entry.actorName }}</div>
            </li>
          </ol>
        </div>
      </section>
    </div>
  </UiDialog>

  <UiFileViewer
    :open="viewerOpen"
    :file-name="viewerFileName"
    :mime-type="viewerMimeType"
    :object-url="viewerObjectUrl"
    :blob="viewerBlob"
    :loading="viewerLoading"
    :error="viewerError"
    @close="closeViewer"
    @download="downloadViewer"
    @retry="retryViewer"
  />
  <FileBusyChip :open="isDownloadBusy" :file-name="downloadBusyName" />
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  gap: var(--space-5);
}

.card__chrome {
  display: grid;
  flex: 0 0 auto;
  gap: var(--space-5);
  min-width: 0;
}

.fill {
  margin: 0;
  padding: var(--space-3) var(--space-4);
  border: 1px solid;
  border-radius: var(--radius);
  font-size: var(--font-size-sm);
  line-height: var(--line-height-base);
}

.fill[data-status='NEEDS_FIX'] {
  border-color: var(--status-bad-border);
  background: var(--status-bad-bg);
  color: var(--status-bad-fg);
}

.fill[data-status='PENDING_REVIEW'] {
  border-color: var(--status-info-border);
  background: var(--status-info-bg);
  color: var(--status-info-fg);
}

.facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4) var(--space-5);
  margin: 0;
}

.facts__wide {
  grid-column: 1 / -1;
}

.facts dt {
  font-size: var(--font-size-xs);
  font-weight: 600;
  color: var(--text-secondary);
}

.facts dd {
  margin: var(--space-1) 0 0;
  font-size: var(--font-size-base);
  font-variant-numeric: tabular-nums;
}

.offer {
  margin-left: 6px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.actions:empty {
  display: none;
}

.hint {
  margin: calc(var(--space-2) * -1) 0 0;
  font-size: var(--font-size-xs);
  color: var(--text-secondary);
}

@media (hover: hover) and (pointer: fine) {
  .head-danger:hover:not(:disabled) {
    background: var(--status-bad-bg);
    color: var(--status-bad-fg);
  }

  .remarks__danger:hover:not(:disabled) {
    background: var(--status-bad-bg);
    color: var(--status-bad-fg);
  }
}

.head-danger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.tabs-bar {
  display: flex;
  min-width: 0;
}

.tabs {
  width: 100%;
  max-width: 28rem;
}

.tabs > button {
  flex: 1 1 0;
  min-width: 0;
}

.panel {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.panel__title {
  flex: 0 0 auto;
  margin: 0;
  font-size: var(--font-size-xs);
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.panel__scroll {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

.panel__foot {
  flex: 0 0 auto;
  min-width: 0;
  width: 100%;
}

.panel__scroll > .muted,
.panel__scroll > .error-text {
  margin: 0;
  font-size: var(--font-size-sm);
}

.docs,
.history,
.remarks {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--font-size-sm);
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  align-content: start;
  justify-items: stretch;
}

.docs li {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  height: max-content;
  padding: var(--space-2) 52px var(--space-2) var(--space-3);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
}

.docs__name {
  justify-self: start;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-link);
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  word-break: break-word;
}

.docs .muted {
  font-size: var(--font-size-xs);
}

.docs code {
  font-size: var(--font-size-xs);
  color: var(--text-secondary);
  word-break: break-all;
}

.docs__remove {
  position: absolute;
  top: 50%;
  right: var(--space-1);
  display: inline-grid;
  place-items: center;
  width: var(--tap-size);
  height: var(--tap-size);
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transform: translateY(-50%);
}

@media (hover: hover) and (pointer: fine) {
  .docs__name:hover {
    text-decoration: underline;
  }

  .docs__remove:hover {
    background: var(--status-bad-bg);
    color: var(--status-bad-fg);
  }
}

.remarks li {
  position: relative;
  display: grid;
  gap: var(--space-1);
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: var(--space-3);
  padding-right: calc(var(--tap-size) * 2 + var(--space-2));
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  background: var(--surface-sunken);
}

.remarks__text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  line-height: var(--line-height-base);
}

.remarks__meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  font-size: var(--font-size-xs);
  font-variant-numeric: tabular-nums;
}

.remarks__actions {
  position: absolute;
  top: var(--space-1);
  right: var(--space-1);
  display: flex;
}

.remarks__edit {
  display: grid;
  gap: var(--space-1);
}

.remarks__edit textarea,
.remarks__form textarea {
  width: 100%;
  min-height: 5.5rem;
  resize: vertical;
  box-sizing: border-box;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  background: var(--surface-card);
  color: var(--text-primary);
  font: inherit;
  font-size: var(--font-size-base);
  line-height: var(--line-height-base);
}

.remarks__edit textarea:focus,
.remarks__form textarea:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--focus-ring);
}

.remarks__edit-actions,
.remarks__form-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}

.remarks__form {
  display: grid;
  gap: var(--space-2);
}

.remarks__form label {
  display: grid;
  gap: var(--space-1);
}

.remarks__form label > span {
  font-size: var(--font-size-xs);
  font-weight: 600;
  color: var(--text-secondary);
}

.remarks__form-foot {
  justify-content: space-between;
}

.history li {
  display: grid;
  gap: 2px;
  width: 100%;
  min-width: 0;
  min-height: 3.5rem;
  box-sizing: border-box;
  padding: var(--space-1) var(--space-3) var(--space-1) var(--space-3);
  border-left: 2px solid var(--border-subtle);
}

.history__head {
  display: flex;
  justify-content: space-between;
  gap: var(--space-2);
}

.history__head strong {
  font-weight: 600;
}

.history time {
  font-size: var(--font-size-xs);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.muted {
  color: var(--text-secondary);
}

.error-text {
  color: var(--status-bad-fg);
}

.ui-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

@media (max-width: 860px) {
  .card {
    flex: none;
    min-height: auto;
  }

  .panel {
    flex: none;
    overflow: visible;
    min-height: auto;
  }

  .panel__scroll {
    flex: none;
    overflow: visible;
    min-height: auto;
  }

  .facts {
    grid-template-columns: minmax(0, 1fr);
  }

  .remarks li {
    padding-right: var(--space-3);
    padding-bottom: calc(var(--tap-size) + var(--space-2));
  }

  .remarks__actions {
    top: auto;
    bottom: var(--space-1);
    right: var(--space-1);
  }
}

@media (max-width: 560px) {
  .actions :deep(.btn) {
    flex: 1 1 40%;
    min-height: var(--tap-size);
  }
}
</style>

<style>
/* Desktop: fixed full-height card; scroll only in tab panels. */
@media (min-width: 861px) {
  .ui-dialog.ui-sheet--wide:has(.equipment-card) {
    height: calc(100dvh - 2rem);
    max-height: calc(100dvh - 2rem);
  }

  .ui-dialog:has(.equipment-card) > .ui-sheet__body {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
}

/* Mobile: body scroll as before. */
@media (max-width: 860px) {
  .ui-dialog:has(.equipment-card) > .ui-sheet__body {
    display: block;
    overflow-x: hidden;
    overflow-y: auto;
  }
}
</style>
