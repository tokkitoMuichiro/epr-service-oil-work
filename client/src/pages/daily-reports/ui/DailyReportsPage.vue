<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { http, errorMessage as describeError } from '@/shared/api'
import { storeToRefs } from 'pinia'
import {
  clearOffline, trustDevice, formatReportPlainText,
  useDailyReportsStore,
  type DailyReport,
  type DailyReportDraft,
} from '@/entities/daily-report'
import { useAccessStore, useRoleStore } from '@/entities/role'
import { isIsoDate } from '@shared/dates'
import { ReportForm } from '@/features/report-form'
import { useMobilePagination } from '@/shared/lib/pagination'
import { askConfirm, IconChevron, IconReports, PageHeader, UiButton, UiInput, UiPagination, UiState } from '@/shared/ui'

const store = useDailyReportsStore()
const {
  objects,
  status,
  errorMessage,
  searchQuery,
  searching,
  searchError,
  mode,
  selectedObject,
  selectedObjectId,
  archiveDates,
  archiveError,
  viewingReport,
  selectedDate,
  saving,
  saveError,
  lastSaved,
  isEmpty,
} = storeToRefs(store)

const formSeed = ref<DailyReport | null>(null)
const searchDraft = ref('')
const route = useRoute()
const session = useRoleStore()
const startDate = ref('')
const states = { saved: 'Сохранён', review: 'На проверке', returned: 'На доработке', approved: 'Утверждён' }
const history = ref<DailyReport[]>([])
const filtered = computed(() => {
  if (!route.query.missing || !startDate.value) return objects.value
  const ids = [route.query.missing].flat()
  return objects.value.filter(o => ids.includes(o.id) && !store.reports.some(r => r.objectId === o.id && r.date === startDate.value))
})
const objectPager = useMobilePagination(filtered, { resetOn: [searchQuery] })
const datePager = useMobilePagination(archiveDates, { resetOn: [selectedObjectId] })
const access = useAccessStore()
const canEdit = computed(() => access.can('reports_edit'))

async function followLink() {
  const { object, date, missing } = route.query
  startDate.value = typeof date === 'string' && isIsoDate(date) ? date : ''
  if (!object && !missing) return
  await store.search('')
  changeObject()
  store.setMode(canEdit.value && !route.query.archive ? 'create' : 'archive')
  if (typeof object === 'string') {
    if (!store.active.some(o=>o.id===object)) store.setMode('archive')
    if (objects.value.some(o => o.id === object)) {
      await selectObject(object)
      if (route.query.archive && startDate.value) await store.openArchiveDate(startDate.value)
    }
    else searchError.value = 'Объект недоступен для отчётов. Проверьте активность задачи Битрикс.'
  }
}
onMounted(async () => {
  await store.load()
  await followLink()
})
watch(() => route.fullPath, followLink)

function editReport(report: DailyReport) {
  store.reports = [report, ...store.reports.filter(r => r.id !== report.id)]
  formSeed.value = report
  store.setMode('create')
}
function openReport(date: string) {
  store.setMode('archive')
  void store.openArchiveDate(date)
}
function reportUrl(r: DailyReport) {
  return '/reports/' + encodeURIComponent(r.objectId) + '/' + r.date
}
const reason = ref('')
watch(viewingReport, () => { history.value = []; reason.value = '' })
async function versions(r: DailyReport) {
  try {
    const response = await http.get<{ items: DailyReport[] }>(reportUrl(r) + '/history')
    if (viewingReport.value === r) history.value = response.items
  } catch (error) { store.archiveError = describeError(error, 'Не удалось загрузить версии') }
}
async function retryDelivery(r: DailyReport) {
  if (!await askConfirm({ title: 'Повторить отправку?', message: 'Проверьте, что в задаче ещё нет комментария.', confirmText: 'Отправить', tone: 'default' })) return
  store.archiveError = ''
  try {
    const { item } = await http.post<{ item: DailyReport }>(reportUrl(r) + '/retry', { expectedVersion: r.updatedAt })
    store.reports = store.reports.map(old => old.id === item.id ? item : old)
    if (viewingReport.value === r) store.viewingReport = item
  } catch (error) { store.archiveError = describeError(error, 'Не удалось отправить комментарий') }
}
async function decide(r: DailyReport, state: 'review' | 'returned' | 'approved') {
  const note = state === 'returned' ? reason.value.trim() : ''
  if (state === 'returned' && !note) return
  if (state === 'approved' && !await askConfirm({ title: 'Утвердить отчёт?', message: 'Редактирование будет заблокировано.', confirmText: 'Утвердить' })) return
  try {
    const { item } = await http.post<{ item: DailyReport }>(reportUrl(r) + '/state', { state, note, expectedVersion: r.updatedAt })
    store.reports = store.reports.map(old => old.id === item.id ? item : old)
    if (viewingReport.value === r) store.viewingReport = item
  } catch (error) { store.archiveError = describeError(error, 'Не удалось изменить статус') }
}

watch(
  [() => access.isReady, canEdit, mode],
  ([isReady, isEditable, current]) => {
    if (isReady && !isEditable && current === 'create') store.setMode('archive')
  },
  { immediate: true },
)

watch(searchQuery, (q) => {
  searchDraft.value = q
})

let searchTimer: ReturnType<typeof setTimeout> | null = null
function onSearch(value: string) {
  searchDraft.value = value
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    void store.search(value)
  }, 220)
}

onUnmounted(() => {
  if (searchTimer) clearTimeout(searchTimer)
})

const objectTitle = computed(() => {
  if (!selectedObject.value) return ''
  return `${selectedObject.value.name} · ${selectedObject.value.location}`
})

const plainText = computed(() => {
  if (!viewingReport.value || !selectedObject.value) return ''
  return formatReportPlainText(viewingReport.value, objectTitle.value)
})

async function onSubmit(draft: DailyReportDraft) {
  if (await store.saveReport(draft)) {
    formSeed.value = null
  }
}

async function toggleTrust() {
  if(!session.user) return
  const message = store.trusted ? 'Очередь и черновики будут удалены с устройства.' :
    'На 7 дней в этом браузере останутся объекты, черновики и очередь. Данные доступны пользователям устройства. Не включайте на общем ПК.'
  if(!await askConfirm({title:store.trusted?'Удалить локальные данные?':'Доверять устройству?',message,confirmText:'Подтвердить'})) return
  try {
    if(store.trusted) clearOffline()
    else trustDevice(session.user.id,store.active)
    store.refreshQueue()
  } catch {store.saveError='Хранилище браузера недоступно'}
}

const workspace = ref<HTMLElement | null>(null)

async function selectObject(id: string) {
  formSeed.value = null
  store.selectObject(id)
  if (!window.matchMedia('(max-width: 860px)').matches) return
  await nextTick()
  workspace.value?.scrollIntoView({ block: 'start' })
}

function changeObject() {
  formSeed.value = null
  store.clearObject()
}
</script>

<template>
  <section class="page">
    <PageHeader title="Ежедневные отчёты" description="Смена по объекту: состав, техника, объёмы и планы на завтра. Отчёты хранятся на сервере.">
      <template v-if="canEdit" #tabs>
        <div class="ui-segmented" role="tablist" aria-label="Режим">
          <button type="button" role="tab" :aria-selected="mode === 'create'" @click="store.setMode('create')">
            Новый отчёт
          </button>
          <button type="button" role="tab" :aria-selected="mode === 'archive'" @click="store.setMode('archive')">
            Архив
          </button>
        </div>
      </template>
    </PageHeader>

    <div v-if="canEdit" class="toolbar sync">
      <button type="button" :disabled="!store.trusted && (status!=='ready' || !store.active.length)" @click="toggleTrust">{{store.trusted?'Доверенное устройство · отключить':'Работа без сети'}}</button>
      <details v-if="store.queue.length">
        <summary role="status">Не отправлен отчёт · В очереди {{store.queue.length}}</summary>
        <div v-for="d in store.queue" :key="d.operationId">
          {{store.active.find(o=>o.id===d.objectId)?.name || d.objectId}} · {{d.date}}
          <UiButton :disabled="saving" @click="store.cancelQueued(d)">Отменить отправку</UiButton>
          <p v-if="d.operationId && store.queueErrors[d.operationId]" class="alert" role="alert">
            {{ store.queueErrors[d.operationId] }}
          </p>
        </div>
        <UiButton :disabled="saving" @click="store.flush()">Повторить</UiButton>
      </details>
    </div>
    <UiState
      v-if="status === 'loading'"
      kind="loading"
      title="Загрузка объектов…"
      text="Подождите."
    />

    <UiState v-else-if="status === 'error'" kind="error" title="Не удалось загрузить" :text="errorMessage">
      <UiButton variant="primary" @click="store.load()">Повторить</UiButton>
    </UiState>

    <UiState
      v-else-if="isEmpty"
      title="Объектов пока нет"
      :icon="IconReports"
      text="Добавьте объекты в модуле «Контракты» — они появятся здесь для отчётов."
    />

    <div v-else class="layout" :class="{ 'layout--has-object': selectedObject }">
      <aside class="objects" aria-label="Объекты">
        <div class="objects__search">
          <RouterLink v-if="route.query.missing" to="/reports">Пропуски за {{ startDate }} · Сбросить</RouterLink>
          <UiInput
            :model-value="searchDraft"
            label="Поиск объекта"
            placeholder="Название, НПС, договор…"
            @update:model-value="onSearch"
          />
        </div>
        <div :ref="objectPager.bindFit" class="objects__list" :aria-busy="searching">
          <p v-if="searchError" class="alert" role="alert">{{ searchError }}</p>
          <p v-else-if="filtered.length === 0" class="objects__empty" role="status">
            {{ route.query.missing ? 'Нет доступных объектов с пропусками. Проверьте активность задач Битрикс.' : 'Ничего не найдено' }}
          </p>
          <button
            v-for="obj in objectPager.pageItems"
            data-fit-row
            :key="obj.id"
            type="button"
            class="objects__item"
            :class="{ 'objects__item--active': obj.id === selectedObjectId }"
            :aria-pressed="obj.id === selectedObjectId"
            @click="selectObject(obj.id)"
          >
            <strong>{{ obj.name }}</strong>
            <span>{{ obj.location }}</span>
            <span class="objects__meta">{{ obj.contractName }}</span>
          </button>
        </div>
        <UiPagination
          v-if="objectPager.isPaged"
          v-model:page="objectPager.page"
          :total="objectPager.total"
          :page-size="objectPager.pageSize"
          label="Страницы списка объектов"
        />
      </aside>

      <div ref="workspace" class="workspace">
        <button v-if="selectedObject" type="button" class="workspace__back" @click="changeObject">
          <IconChevron class="workspace__back-icon" :size="18" />
          К списку объектов
        </button>
        <template v-if="!selectedObject">
          <UiState
            compact
            title="Выберите объект"
            :icon="IconReports"
            :text="
              mode === 'create'
                ? 'Выберите объект слева и заполните смену.'
                : 'Выберите объект, затем дату отчёта в архиве.'
            "
          />
        </template>

        <template v-else-if="mode === 'create'">
          <div v-if="lastSaved" class="success">
            <p class="ui-badge ui-badge--ok success__badge">Сохранено</p>
            <h2>Отчёт записан</h2>
            <p>
              {{ lastSaved.date }} · {{ objectTitle }} ·
              {{ lastSaved.authorName }}
            </p>
            <p v-if="lastSaved.delivery === 'sent'">Комментарий отправлен в Битрикс24</p>
            <p v-else-if="lastSaved.delivery === 'pending'">Проверьте статус отправки в архиве</p>
            <p v-if="saveError"  class="alert" role="alert">{{ saveError }}</p>
            <div class="success__actions">
              <UiButton variant="primary" @click="store.lastSaved = null">Ещё отчёт</UiButton>
              <UiButton variant="ghost" @click="store.openSavedInArchive()">Открыть в архиве</UiButton>
            </div>
          </div>
          <ReportForm
            v-else
            :object-id="selectedObject.id"
            :object-title="objectTitle"
            :works="selectedObject.works ?? []"
            :reports="store.reports"
            :start-date="startDate"
            :initial="formSeed"
            :saving="saving"
            :error="saveError"
            @submit="onSubmit"
            @open-report="openReport"
            @cancel="changeObject"
          />
        </template>

        <template v-else>
          <div class="archive">
            <div class="archive__head">
              <div>
                <span class="ui-overline">Объект</span>
                <strong>{{ objectTitle }}</strong>
              </div>
              <UiButton variant="ghost" size="sm" @click="changeObject">Сменить</UiButton>
            </div>

            <p v-if="archiveError" class="alert" role="alert">{{ archiveError }}</p>

            <div v-if="!viewingReport" :ref="datePager.bindFit" class="archive__dates">
              <h2 class="ui-overline">Даты отчётов</h2>
              <UiState
                v-if="archiveDates.length === 0"
                compact
                title="Архив пуст"
                :icon="IconReports"
                text="По этому объекту ещё нет сохранённых отчётов."
              />
              <button
                v-for="date in datePager.pageItems"
                :key="date"
                type="button"
                class="date-item"
                data-fit-row
                :class="{ 'date-item--active': date === selectedDate }"
                @click="store.openArchiveDate(date)"
              >
                <span class="num">{{ date }}</span>
                <IconChevron class="date-item__chevron" :size="18" />
              </button>
              <UiPagination
                v-if="datePager.isPaged"
                v-model:page="datePager.page"
                :total="datePager.total"
                :page-size="datePager.pageSize"
                label="Страницы дат отчётов"
              />
            </div>

            <div v-else class="archive__view">
              <div class="archive__view-head">
                <h2>Отчёт за {{ viewingReport.date }}</h2>
                <div class="toolbar">
                  <UiButton
                    v-if="canEdit && store.active.some(o=>o.id===selectedObjectId) && !['review','approved'].includes(viewingReport.state ?? '')"
                    variant="ghost"
                    size="sm"
                    @click="editReport(viewingReport)"
                  >
                    Редактировать
                  </UiButton>
                  <UiButton
                    variant="ghost"
                    size="sm"
                    @click="store.viewingReport = null; store.selectedDate = null"
                  >
                    К датам
                  </UiButton>
                </div>
              </div>
              <p>{{ states[viewingReport.state ?? 'saved'] }} · {{ viewingReport.changedBy || viewingReport.authorName }}
                · {{ new Date(viewingReport.updatedAt).toLocaleString('ru-RU') }} {{ viewingReport.reviewNote }}</p>
              <div class="toolbar">
                <UiButton v-if="canEdit && !['review','approved'].includes(viewingReport.state ?? '')" @click="decide(viewingReport, 'review')">На проверку</UiButton>
                <template v-if="canEdit && (selectedObject.reviewer ? session.user?.id === selectedObject.reviewer : session.user?.role === 'admin') && viewingReport.state === 'review'">
                  <UiButton @click="decide(viewingReport, 'approved')">Утвердить</UiButton>
                  <UiInput label="Причина возврата" v-model="reason" />
                  <UiButton :disabled="!reason.trim()" @click="decide(viewingReport, 'returned')" >Вернуть</UiButton>
                </template>
              </div>
              <p v-if="viewingReport.delivery === 'failed'" class="alert" role="alert">
                Отправка в Битрикс24 не подтверждена
                <UiButton v-if="canEdit && viewingReport.deliveryKey" @click="retryDelivery(viewingReport)">Повторить отправку</UiButton>
              </p>
              <p v-else-if="viewingReport.delivery === 'sent'">Комментарий отправлен в Битрикс24</p>
              <p v-else-if="viewingReport.delivery === 'pending'">Ожидается подтверждение Битрикс24</p>
              <details @toggle="versions(viewingReport)">
                <summary>История изменений</summary>
                <p v-if="!history.length">Нет предыдущих версий</p>
                <details v-for="r in history" :key="r.updatedAt">
                  <summary>{{ new Date(r.updatedAt).toLocaleString('ru-RU') }} · {{ r.changedBy || r.authorName }} · {{ states[r.state ?? 'saved'] }}</summary>
                  <p>{{ r.reviewNote }}</p>
                  <pre class="report-content">{{ formatReportPlainText(r, objectTitle) }}</pre>
                </details>
              </details>
              <pre class="report-content">{{ plainText }}</pre>
            </div>
          </div>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.sync { max-height: 25dvh; overflow:auto; align-items:center; }
.sync button,.sync summary {background:transparent;color:var(--text-link);cursor:pointer;border:0;padding:6px;}
.page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.layout {
  display: grid;
  grid-template-columns: minmax(220px, 280px) minmax(0, 1fr);
  gap: var(--space-4);
  min-height: 0;
  flex: 1;
  align-items: stretch;
}

.objects {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.objects__search {
  flex: 0 0 auto;
}

.objects__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 2px;
  transition: opacity 0.15s ease;
}

.objects__list[aria-busy='true'] {
  opacity: 0.6;
}

.objects__empty {
  margin: 0;
  padding: var(--space-4);
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius);
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
  text-align: center;
}

.objects__item {
  flex: 0 0 auto;
  display: grid;
  gap: var(--space-1);
  width: 100%;
  min-width: 0;
  min-height: var(--tap-size);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  background: var(--surface-card);
  box-shadow: var(--shadow-card);
  text-align: left;
  color: var(--text-primary);
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.objects__item > * {
  min-width: 0;
  overflow-wrap: anywhere;
  line-height: var(--line-height-tight);
}

.objects__item strong {
  font-size: var(--font-size-base);
  font-weight: 600;
}

.objects__item span {
  font-size: var(--font-size-xs);
  color: var(--text-secondary);
}

.workspace__back {
  display: none;
  flex: 0 0 auto;
}

.objects__meta {
  font-weight: 600;
}

.objects__item--active {
  border-color: var(--accent);
  background: var(--accent-subtle);
  box-shadow: inset 3px 0 0 var(--accent);
}

@media (hover: hover) and (pointer: fine) {
  .objects__item:not(.objects__item--active):hover {
    border-color: var(--border-strong);
  }

  .date-item:hover {
    border-color: var(--border-strong);
    background: var(--row-hover-bg);
  }
}

.workspace {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  padding: var(--space-5);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  background: var(--surface-card);
  box-shadow: var(--shadow-card);
}

.workspace:has(.report-form) {
  padding-bottom: var(--space-1);
}

.workspace > :deep(.report-form),
.workspace > .archive,
.workspace > .success {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

.success {
  display: grid;
  gap: var(--space-3);
  place-items: start;
}

.success__badge {
  margin: 0;
}

.success h2 {
  margin: 0;
  font-size: var(--font-size-xl);
  font-weight: 700;
}

.success p {
  margin: 0;
  color: var(--text-secondary);
  line-height: var(--line-height-base);
  overflow-wrap: anywhere;
}

.success__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.archive {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
}

.archive__head {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  align-items: center;
  flex-wrap: wrap;
  padding-bottom: var(--space-4);
  border-bottom: 1px solid var(--border-subtle);
}

.archive__head > div {
  display: grid;
  gap: var(--space-1);
  min-width: 0;
}

.archive__head strong {
  font-size: var(--font-size-md);
  font-weight: 600;
}

.archive__dates {
  display: grid;
  gap: var(--space-2);
}

.archive__dates h2 {
  margin: 0;
}

.archive__view-head h2 {
  margin: 0;
  font-size: var(--font-size-lg);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.date-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: var(--tap-size);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: var(--font-size-base);
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.date-item__chevron {
  transform: rotate(-90deg);
  color: var(--text-secondary);
}

.date-item--active {
  border-color: var(--accent);
  background: var(--accent-subtle);
}

.archive__view-head {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  align-items: center;
  flex-wrap: wrap;
}

.toolbar {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.storage {
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
  overflow-wrap: anywhere;
}

.report-content {
  margin: 0;
  padding: var(--space-4);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius);
  background: var(--surface-sunken);
  white-space: pre-wrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--font-size-sm);
  line-height: var(--line-height-base);
  color: var(--text-primary);
  overflow: auto;
}

@media (max-width: 860px) {
  .page {
    gap: var(--space-2);
  }

  .page :deep(.page-header) {
    flex-wrap: nowrap;
    align-items: stretch;
  }

  .page :deep(.page-header__tabs),
  .page :deep(.page-header__actions) {
    display: flex;
    align-items: stretch;
    height: var(--control-height);
  }

  .page :deep(.ui-segmented) {
    width: 100%;
  }

  .page :deep(.ui-segmented > button) {
    flex: 1;
  }

  .page :deep(.page-header__actions .btn) {
    height: var(--control-height);
    min-height: var(--control-height);
    padding: 0 var(--space-3);
  }

  .objects {
    gap: var(--space-2);
  }

  .objects__item {
    gap: 2px;
    padding: var(--space-2) var(--space-3);
    box-shadow: none;
  }

  .date-item {
    padding: var(--space-2) var(--space-3);
  }

  .layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .objects {
    position: static;
    max-height: none;
  }

  .objects__list {
    overflow: visible;
    padding: 0;
  }

  .layout--has-object .objects,
  .layout:not(.layout--has-object) .workspace {
    display: none;
  }

  .workspace {
    padding: var(--space-3);
  }

  .workspace__back {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    min-height: var(--tap-size);
    margin: calc(-1 * var(--space-2)) 0 var(--space-3) calc(-1 * var(--space-2));
    padding: 0 var(--space-2);
    border: 0;
    border-radius: var(--radius);
    background: transparent;
    color: var(--text-link);
    font-size: var(--font-size-sm);
    font-weight: 600;
    cursor: pointer;
  }

  .workspace__back-icon {
    transform: rotate(90deg);
  }

  .toolbar {
    width: 100%;
  }

  .toolbar :deep(.btn),
  .success__actions :deep(.btn) {
    flex: 1 1 auto;
  }
}

@media (max-width: 560px) {
  .workspace {
    padding: var(--space-3);
    border-right: 0;
    border-left: 0;
    border-radius: 0;
    box-shadow: none;
  }
}
</style>