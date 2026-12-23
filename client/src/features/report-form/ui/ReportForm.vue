<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { http } from '@/shared/api'
import type { SiteView } from '@shared/operations'
import { useRoleStore } from '@/entities/role'
import { assignmentsApi, type CrewMember, type ObjectCrew } from '@/entities/brigade'
import {
  storageFor, formatReportVolume,
  parseReportVolume,
  type DailyReport,
  type DailyReportDraft,
  type DronePeriod,
  type ReportWorkOption,
} from '@/entities/daily-report'
import { errorMessage } from '@/shared/api'
import { IconClose, UiButton, UiInput, UiTextarea } from '@/shared/ui'
import { isIsoDate, todayIso } from '@shared/dates'

interface WorkRow {
  key: string
  itemId: string
  volume: string
}

const props = withDefaults(
  defineProps<{
    objectId: string
    objectTitle: string
    works?: ReportWorkOption[]
    initial?: DailyReport | null
    reports: DailyReport[]
    offlineId?: string
    startDate?: string
    saving?: boolean
    error?: string
  }>(),
  { works: () => [] },
)

const emit = defineEmits<{
  submit: [draft: DailyReportDraft]
  openReport: [date: string]
  cancel: []
}>()

const session = useRoleStore()
const step = ref(1)
const formError = ref('')

function emptyDraft(): DailyReportDraft {
  return {
    objectId: props.objectId,
    date: props.startDate || todayIso(),
    authorName: session.user?.fullName ?? '',
    workStartFrom: '08:00',
    workStartTo: '08:30',
    estimatedCompletion: '',
    dronePeriods: [{ from: '', to: '' }],
    staffItr: '',
    staffForemen: '',
    staffWorkers: '',
    workStage: '',
    techMeans: '',
    volumes: '',
    workItems: [],
    ppe: '',
    nextDay: '',
    problems: '',
  }
}

const draft = reactive<DailyReportDraft>(emptyDraft())
const workRows = ref<WorkRow[]>([])
let workRowSeq = 0

function blankWorkRow(): WorkRow {
  workRowSeq += 1
  return { key: `w-${workRowSeq}`, itemId: '', volume: '' }
}

function applyWorkRows(items: DailyReport['workItems'] | undefined) {
  const catalog = props.works
  workRows.value = (items ?? [])
    .map((row) => {
      const item = catalog.find((entry) => entry.id === row.itemId) ?? catalog.find((entry) => entry.title === row.name)
      if (!item) return null
      return { key: blankWorkRow().key, itemId: item.id, volume: formatReportVolume(row.volume) }
    })
    .filter((row): row is WorkRow => Boolean(row))
}

function availableWorks(currentId: string) {
  const taken = new Set(workRows.value.map((row) => row.itemId).filter((id) => id && id !== currentId))
  return props.works.filter((item) => !taken.has(item.id))
}

function unitOf(itemId: string) {
  return props.works.find((item) => item.id === itemId)?.unit ?? ''
}

const canAddWork = computed(() => props.works.length > 0 && workRows.value.length < props.works.length)

function addWorkRow() {
  if (!canAddWork.value) return
  const leftover = availableWorks('')
  workRows.value = [...workRows.value, { ...blankWorkRow(), itemId: leftover.length === 1 ? leftover[0]?.id ?? '' : '' }]
}

function removeWorkRow(key: string) {
  workRows.value = workRows.value.filter((row) => row.key !== key)
}

function collectWorkItems() {
  return workRows.value.flatMap((row) => {
    const item = props.works.find((entry) => entry.id === row.itemId)
    if (!item) return []
    return [{ itemId: item.id, name: item.title, unit: item.unit, volume: parseReportVolume(row.volume) }]
  })
}

function workRowsError(): string | null {
  if (!props.works.length) {
    return draft.volumes.trim() ? null : 'Укажите выполненные объёмы работ'
  }
  for (const [index, row] of workRows.value.entries()) {
    if (!row.itemId) return `Строка ${index + 1}: выберите вид работ`
    const volume = parseReportVolume(row.volume)
    if (!Number.isFinite(volume) || volume < 0) {
      const name = props.works.find((item) => item.id === row.itemId)?.title || 'вид работ'
      return `Укажите объём по виду работ «${name}»`
    }
  }
  if (!workRows.value.length && !draft.volumes.trim()) {
    return 'Добавьте вид работ из графика или укажите неучтённые объёмы'
  }
  return null
}

function applyInitial(report: DailyReport | null | undefined) {
  const base = emptyDraft()
  if (!report) {
    Object.assign(draft, base)
    applyWorkRows([])
    return
  }
  Object.assign(draft, {
    objectId: props.objectId,
    date: report.date,
    authorName: report.authorName,
    workStartFrom: report.workStartFrom,
    workStartTo: report.workStartTo,
    estimatedCompletion: report.estimatedCompletion,
    dronePeriods:
      report.dronePeriods.length > 0
        ? report.dronePeriods.map((p) => ({ ...p }))
        : [{ from: '', to: '' }],
    staffItr: report.staffItr,
    staffForemen: report.staffForemen,
    staffWorkers: report.staffWorkers,
    workStage: report.workStage,
    techMeans: report.techMeans,
    volumes: report.volumes,
    workItems: report.workItems.map((w) => ({ ...w })),
    ppe: report.ppe,
    nextDay: report.nextDay,
    problems: report.problems,
  })
  applyWorkRows(report.workItems)
}


const previous = computed(() => props.reports.filter(r => r.objectId === props.objectId && r.date < draft.date)
  .sort((a,b) => b.date.localeCompare(a.date))[0])
const existing = computed(() => props.reports.find(r => r.objectId === props.objectId && r.date === draft.date))
const editing = computed(() => props.initial?.date === draft.date ? props.initial : null)
const copying = ref(false)
const sections = reactive({ staff: true, tools: true, stage: true, ppe: true, volumes: false, problems: false, danger: false })
function copyPrevious() {
  const r = previous.value
  if (!r) return
  if (sections.staff) {
    draft.staffItr = r.staffItr
    draft.staffForemen = r.staffForemen
    draft.staffWorkers = r.staffWorkers
  }
  if (sections.tools) draft.techMeans = r.techMeans
  if (sections.stage) draft.workStage = r.workStage
  if (sections.ppe) draft.ppe = r.ppe
  if (sections.volumes) {
    draft.volumes = r.volumes
    applyWorkRows(r.workItems)
  }
  if (sections.problems) draft.problems = r.problems
  if (sections.danger) draft.dronePeriods = r.dronePeriods.map(p => ({ ...p }))
  copying.value = false
}

function balance(row: WorkRow) {
  const plan = props.works.find(w => w.id === row.itemId)?.plannedVolume
  if (!plan || props.offlineId) return null
  const before = props.reports.filter(r => r.objectId === props.objectId && r.date !== draft.date)
    .flatMap(r => r.workItems).filter(w => w.itemId === row.itemId).reduce((n,w) => n + w.volume, 0)
  const left = +(plan - before - (parseReportVolume(row.volume) || 0)).toFixed(4)
  return { plan, before: +before.toFixed(4), left }
}

const savedHint = ref('')
const owner = computed(()=>props.offlineId || session.user?.id || '')
const prefix = computed(() => 'erp:shift:' + JSON.stringify([owner.value, props.objectId]))
let restoring = false
function restore(date: string) {
  restoring = true
  copying.value = false
  savedHint.value = ''
  formError.value = ''
  step.value = 1
  applyInitial(props.initial?.date === date ? props.initial : null)
  draft.date = date
  try {
    const raw = storageFor(owner.value).getItem(prefix.value + ':' + date)
    if (raw) {
      const value = JSON.parse(raw)
      if (value.version === editing.value?.updatedAt) {
        Object.assign(draft, value.draft)
        workRows.value = value.rows.map((row: WorkRow) => ({ ...row, key: blankWorkRow().key }))
        step.value = value.step
        savedHint.value = 'Восстановлен черновик смены'
      } else savedHint.value = 'Версия отчёта изменилась. Прежний черновик не применён.'
    }
  } catch { savedHint.value = 'Не удалось восстановить черновик' }
  finally { restoring = false }
}
watch(() => [props.objectId, props.initial, props.startDate] as const, () => {
  let date = props.initial?.date || props.startDate
  try { date ||= storageFor(owner.value).getItem(prefix.value) || undefined } catch { /* storage unavailable */ }
  restore(date && isIsoDate(date) ? date : todayIso())
}, { immediate: true })

function changeDate(date: string) {
  if (!isIsoDate(date) || date === draft.date) return
  restore(date)
  persist()
}
function persist() {
  if (restoring || !owner.value || !isIsoDate(draft.date) || (existing.value && !editing.value)) return
  try {
    storageFor(owner.value).setItem(prefix.value + ':' + draft.date, JSON.stringify({
      draft, rows: workRows.value, step: step.value, version: editing.value?.updatedAt,
    }))
    storageFor(owner.value).setItem(prefix.value, draft.date)
    savedHint.value = 'Черновик сохранён · ' + new Date().toLocaleTimeString('ru-RU')
  } catch { savedHint.value = 'Черновик не сохранён. Не закрывайте форму.' }
}
watch([draft, workRows, step], persist, { deep: true, flush: 'sync' })
const assigned = ref('')
watch(()=>[props.objectId,draft.date] as const, async ([id,date],_,onCleanup)=>{
  let stale=false
  onCleanup(()=>{stale=true})
  assigned.value=''
  if (props.offlineId||!isIsoDate(date)||!navigator.onLine) return
  try {
    const view = await http.get<SiteView>('/operations/sites/'+encodeURIComponent(id),{date})
    if(stale) return
    assigned.value=view.assets.filter(a=>view.plan.links.some(l=>l.id===a.id && l.from<=date && date<=l.to)).map(a=>a.name).join(', ')
    if (!draft.techMeans && !editing.value && assigned.value) draft.techMeans=assigned.value
  } catch { /* ручной ввод доступен без сети и без доступа к оборудованию */ }
},{immediate:true})
const crew = ref<ObjectCrew[]>([])
const crewStatus = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const crewError = ref('')
let crewRequest = 0

async function loadCrew(objectId: string, date: string) {
  const request = ++crewRequest
  crewStatus.value = 'loading'
  crewError.value = ''
  try {
    const result = await assignmentsApi.crew(objectId, date)
    if (request !== crewRequest) return
    crew.value = result
    crewStatus.value = 'ready'
  } catch (e) {
    if (request !== crewRequest) return
    crew.value = []
    crewStatus.value = 'error'
    crewError.value = errorMessage(e, 'Не удалось загрузить назначения')
  }
}

watch(
  () => [props.objectId, draft.date] as const,
  ([objectId, date]) => {
    if (!props.offlineId && isIsoDate(date)) void loadCrew(objectId, date)
  },
  { immediate: true },
)

function onSite(list: CrewMember[]) {
  return list.filter((p) => p.employment !== 'vacation')
}

const crewOnVacation = computed(() =>
  crew.value.flatMap((c) => [...c.masters, ...c.foremen, ...c.members]).filter((p) => p.employment === 'vacation'),
)

function fillFromCrew() {
  const masters = onSite(crew.value.flatMap((c) => c.masters))
  const foremen = onSite(crew.value.flatMap((c) => c.foremen))
  const workers = onSite(crew.value.flatMap((c) => c.members))
  const names = (list: { fullName: string }[]) => list.map((p) => p.fullName).join(', ')
  if (masters.length) draft.staffItr = `${masters.length} / ${names(masters)}`
  if (foremen.length) draft.staffForemen = `${foremen.length} / ${names(foremen)}`
  if (workers.length) {
    const brigades = crew.value.map((c) => `«${c.brigadeName}»`).join(', ')
    draft.staffWorkers = `${workers.length} / ${brigades}: ${names(workers)}`
  }
}

const stepLabel = computed(() => {
  const labels = ['Смена', 'Персонал и этап', 'Техника и объёмы', 'СИЗ и план']
  return `Шаг ${step.value} из 4 — ${labels[step.value - 1]}`
})

function addDronePeriod() {
  draft.dronePeriods.push({ from: '', to: '' })
}

function removeDronePeriod(index: number) {
  if (draft.dronePeriods.length <= 1) {
    draft.dronePeriods[0] = { from: '', to: '' }
    return
  }
  draft.dronePeriods.splice(index, 1)
}

function validateStep(n: number): string | null {
  if (n === 1) {
    if (!draft.date) return 'Укажите дату'
    if (!draft.workStartFrom || !draft.workStartTo) return 'Укажите начало работ: с — по'
    if (!draft.estimatedCompletion.trim()) return 'Укажите предполагаемое завершение работ'
  }
  if (n === 2) {
    if (!draft.staffItr.trim() || !draft.staffForemen.trim() || !draft.staffWorkers.trim()) {
      return 'Заполните персонал: ИТР, бригадиры, рабочие'
    }
    if (!draft.workStage.trim()) return 'Укажите этап работ'
  }
  if (n === 3) {
    if (!draft.techMeans.trim()) return 'Укажите технические средства'
    const volumesError = workRowsError()
    if (volumesError) return volumesError
  }
  if (n === 4) {
    if (!draft.nextDay.trim()) return 'Укажите работы на следующий день'
  }
  return null
}

function nextStep() {
  const err = validateStep(step.value)
  if (err) {
    formError.value = err
    return
  }
  formError.value = ''
  if (step.value < 4) step.value += 1
}

function prevStep() {
  formError.value = ''
  if (step.value > 1) step.value -= 1
}

function onSubmit() {
  if (props.saving || (existing.value && !editing.value)) return
  if (workRows.value.some(row => (balance(row)?.left ?? 0) < 0) && !draft.problems.trim()) {
    step.value = 4
    formError.value = 'План превышен. Укажите причину в замечаниях.'
    return
  }
  for (let n = 1; n <= 4; n += 1) {
    const err = validateStep(n)
    if (err) {
      step.value = n
      formError.value = err
      return
    }
  }
  formError.value = ''
  const payload: DailyReportDraft = {
    ...draft,
    expectedVersion: editing.value?.updatedAt,
    objectId: props.objectId,
    dronePeriods: draft.dronePeriods.map((p: DronePeriod) => ({ ...p })),
    workItems: collectWorkItems(),
  }
  emit('submit', payload)
}


</script>

<template>
  <form class="report-form" @submit.prevent="onSubmit">
    <div class="report-form__body" :inert="saving">
    <div class="report-form__object">
      <span class="ui-overline">Объект</span>
      <strong>{{ objectTitle }}</strong>
    </div>

    <div aria-live="polite">
      <p v-if="existing && !editing" role="alert">
        Отчёт за {{ draft.date }} уже существует. {{ existing.authorName }} · {{ new Date(existing.updatedAt).toLocaleString('ru-RU') }}
        <UiButton type="button" @click="emit('openReport', draft.date)">Открыть в архиве</UiButton>
      </p>
      <p v-else-if="editing">Редактирование за {{ draft.date }}</p>
      <small>{{ savedHint }}</small>
    </div>
    <div v-if="previous && (!existing || editing)">
      <UiButton type="button" variant="ghost" @click="copying = !copying">Заполнить из предыдущего отчёта</UiButton>
      <fieldset v-if="copying" class="copy-options">
        <legend>{{ previous.date }} → {{ draft.date }}</legend>
        <label><input type="checkbox" v-model="sections.staff"> Персонал</label>
        <label><input type="checkbox" v-model="sections.tools"> Техника</label>
        <label><input type="checkbox" v-model="sections.stage"> Этап</label>
        <label><input type="checkbox" v-model="sections.ppe"> СИЗ</label>
        <label><input type="checkbox" v-model="sections.volumes"> Объёмы за смену</label>
        <label><input type="checkbox" v-model="sections.problems"> Замечания</label>
        <label><input type="checkbox" v-model="sections.danger"> Периоды опасности</label>
        <UiButton type="button" @click="copyPrevious">Заменить выбранные поля</UiButton>
      </fieldset>
    </div>

    <div class="wizard" aria-live="polite">
      <div class="wizard__track">
        <span class="wizard__fill" :style="{ width: `${(step / 4) * 100}%` }" />
      </div>
      <p class="wizard__label">{{ stepLabel }}</p>
    </div>

    <div v-show="step === 1" class="step">
      <div class="row two">
        <UiInput :model-value="draft.date" @update:model-value="changeDate" :disabled="!!initial" label="Дата" type="date" required />
        <UiInput v-model="draft.authorName" label="Составил" placeholder="ФИО" />
      </div>
      <p class="block-title">1. Начало работ</p>
      <div class="row two">
        <UiInput v-model="draft.workStartFrom" label="С" type="time" required />
        <UiInput v-model="draft.workStartTo" label="По" type="time" required />
      </div>
      <UiInput
        v-model="draft.estimatedCompletion"
        label="Предполагаемое завершение работ"
        type="date"
        required
      />
      <div class="drone">
        <div class="drone__head">
          <p class="block-title">2. Беспилотная опасность <em>(необязательно)</em></p>
          <UiButton type="button" variant="ghost" @click="addDronePeriod">+ период</UiButton>
        </div>
        <div v-for="(period, index) in draft.dronePeriods" :key="index" class="drone__row">
          <UiInput v-model="period.from" label="С" type="time" />
          <UiInput v-model="period.to" label="По" type="time" />
          <UiButton type="button" variant="ghost" size="icon" aria-label="Удалить период" title="Удалить период" @click="removeDronePeriod(index)"><IconClose :size="18" /></UiButton>
        </div>
      </div>
    </div>

    <div v-show="step === 2" class="step">
      <p v-if="offlineId">Без сети укажите состав бригады вручную.</p>
      <div v-else class="crew">
        <template v-if="crewStatus === 'loading'">Загрузка назначений бригад…</template>
        <template v-else-if="crewStatus === 'error'">
          <span class="crew__error">{{ crewError }}</span>
          <UiButton type="button" variant="ghost" size="sm" @click="loadCrew(objectId, draft.date)">
            Повторить
          </UiButton>
        </template>
        <template v-else-if="!crew.length">На {{ draft.date }} бригады на объект не назначены.</template>
        <template v-else>
          <span>
            На {{ draft.date }}:
            <strong v-for="(c, i) in crew" :key="c.assignment.id">
              {{ i ? ', ' : '' }}«{{ c.brigadeName }}» ({{ c.masters.length + c.foremen.length + c.members.length }} чел.{{
                c.foremen.length ? `, бригадир ${c.foremen.map((f) => f.fullName).join(', ')}` : ''
              }})
            </strong>
            <template v-if="crewOnVacation.length">
              · в отпуске: {{ crewOnVacation.map((p) => p.fullName).join(', ') }} — в состав не подставляются
            </template>
          </span>
          <UiButton type="button" variant="ghost" size="sm" @click="fillFromCrew">
            Подставить состав
          </UiButton>
        </template>
      </div>
      <p class="block-title">3. Количество персонала на объекте</p>
      <div class="row three">
        <UiInput v-model="draft.staffItr" label="ИТР" required placeholder="кол-во / ФИО" />
        <UiInput
          v-model="draft.staffForemen"
          label="Бригадиры"
          required
          placeholder="кол-во / ФИО"
        />
        <UiInput
          v-model="draft.staffWorkers"
          label="Рабочие"
          required
          placeholder="кол-во / состав"
        />
      </div>
      <UiTextarea
        v-model="draft.workStage"
        label="4. Этап работ"
        required
        placeholder="Завоз оборудования, допуск, сборка схемы…"
        :rows="4"
      />
    </div>

    <div v-show="step === 3" class="step">
      <UiButton v-if="assigned && assigned !== draft.techMeans" type="button" @click="draft.techMeans=assigned">Подставить назначенную технику</UiButton>
      <UiTextarea
        v-model="draft.techMeans"
        label="5. Используемые технические средства (с зав. номерами)"
        required
        placeholder="Крупные узлы, спецтехника, зав. номера…"
        :rows="4"
      />
      <div v-if="works.length" class="works">
        <div class="works__head">
          <p class="block-title">6. Выполненные объёмы работ</p>
          <UiButton v-if="canAddWork" type="button" variant="ghost" @click="addWorkRow">Добавить вид работ</UiButton>
        </div>
        <div v-for="row in workRows" :key="row.key" class="works__row">
          <select v-model="row.itemId" class="ui-control" aria-label="Вид работ">
            <option value="">Вид работ</option>
            <option v-for="item in availableWorks(row.itemId)" :key="item.id" :value="item.id">
              {{ item.title }}
            </option>
          </select>
          <input
            v-model="row.volume"
            class="ui-control works__volume"
            type="text"
            inputmode="decimal"
            aria-label="Объём"
            placeholder="объём"
          />
          <span class="works__unit">{{ unitOf(row.itemId) }}</span>
          <UiButton type="button" variant="ghost" size="icon" aria-label="Убрать вид работ" title="Убрать вид работ" @click="removeWorkRow(row.key)">
            <IconClose :size="18" />
          </UiButton>
        </div>
        <template v-for="row in workRows" :key="row.key">
          <p v-if="balance(row)">{{ works.find(w => w.id === row.itemId)?.title }} · План {{ balance(row)?.plan }},
            другие смены {{ balance(row)?.before }}, остаток после смены {{ balance(row)?.left }} {{ unitOf(row.itemId) }}
            <strong v-if="(balance(row)?.left ?? 0) < 0">План превышен</strong>
          </p>
        </template>
        <p v-if="!workRows.length" class="works__hint">Выберите виды работ из графика объекта и укажите выполненный объём.</p>
      </div>
      <UiTextarea
        v-model="draft.volumes"
        :label="works.length ? 'Неучтённые объёмы работ' : '6. Выполненные объёмы работ'"
        :required="!works.length"
        :placeholder="works.length ? 'Если какие-то объёмы не учтены в графике…' : 'Факт: откачано м³, вывезено м³…'"
        :rows="works.length ? 3 : 4"
      />
    </div>

    <div v-show="step === 4" class="step">
      <UiTextarea
        v-model="draft.ppe"
        label="7. Расход СИЗ"
        placeholder="Костюмы, перчатки, фильтры…"
        :rows="3"
      />
      <UiTextarea
        v-model="draft.nextDay"
        label="8. Работы на следующий день"
        required
        placeholder="Что запланировано на завтра…"
        :rows="4"
      />
      <UiTextarea
        v-model="draft.problems"
        label="9. Возникшие проблемы"
        placeholder="Если проблем не было — оставьте пустым"
        :rows="3"
      />
    </div>

    <p v-if="formError || error" class="error">{{ formError || error }}</p>
    </div>

    <div class="nav">
      <UiButton v-if="step > 1" :disabled="saving" type="button" variant="ghost" @click="prevStep">Назад</UiButton>
      <UiButton v-if="step < 4" type="button" :disabled="saving || (!!existing && !editing)" variant="primary" @click="nextStep">Далее</UiButton>
      <UiButton v-else type="submit" variant="primary" :disabled="saving">
        {{ saving ? 'Сохранение…' : offlineId ? 'В очередь' : 'Сохранить отчёт' }}
      </UiButton>
      <UiButton type="button" variant="ghost" @click="emit('cancel')">Сменить объект</UiButton>
    </div>
  </form>
</template>

<style scoped>
.copy-options { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; min-width: 0; }
.report-form {
  display: flex;
  flex-direction: column;
  gap: 0;
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}

.report-form__body {
  display: grid;
  flex: 1 1 auto;
  gap: var(--space-5);
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding-bottom: var(--space-4);
}

.report-form__object {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-3);
  align-items: baseline;
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius);
  background: var(--surface-sunken);
}

.report-form__object strong {
  font-weight: 600;
}

.report-form__toolbar {
  display: flex;
  justify-content: flex-end;
}

.wizard {
  display: grid;
  gap: var(--space-2);
}

.wizard__track {
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--surface-sunken);
  overflow: hidden;
}

.wizard__fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width 0.25s ease;
}

.wizard__label {
  margin: 0;
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  font-weight: 600;
}

.step {
  display: grid;
  gap: var(--space-4);
  animation: fade-in 0.2s ease;
}

@keyframes fade-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }

  to {
    opacity: 1;
    transform: none;
  }
}

.row {
  display: grid;
  gap: var(--space-3);
}

.row.two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.row.three {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.block-title {
  margin: var(--space-2) 0 0;
  padding-top: var(--space-4);
  border-top: 1px solid var(--border-subtle);
  font-size: var(--font-size-xs);
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.block-title em {
  font-style: normal;
  font-weight: 500;
  letter-spacing: 0;
  text-transform: none;
}

.drone {
  display: grid;
  gap: var(--space-3);
}

.drone__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--space-2);
}

.drone__head .block-title {
  flex: 1 1 100%;
}

.drone__row {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: var(--space-2);
  /* Align with the time inputs, not the labels. */
  align-items: end;
}

.drone__row :deep(.btn--icon) {
  width: var(--control-height);
  min-width: var(--control-height);
  height: var(--control-height);
  min-height: var(--control-height);
}

.works {
  display: grid;
  gap: var(--space-3);
}

.works__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--space-2);
}

.works__head .block-title {
  flex: 1 1 100%;
}

.works__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 5.5rem auto auto;
  gap: var(--space-2);
  align-items: center;
}

.works__volume {
  font-variant-numeric: tabular-nums;
}

.works__unit {
  min-width: 2rem;
  max-width: 3.5rem;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
  white-space: nowrap;
}

.works__hint {
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
}

.error {
  margin: 0;
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--status-bad-border);
  border-radius: var(--radius);
  background: var(--status-bad-bg);
  color: var(--status-bad-fg);
  font-size: var(--font-size-sm);
}

.crew {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--status-info-border);
  border-radius: var(--radius);
  background: var(--status-info-bg);
  font-size: var(--font-size-sm);
  color: var(--text-primary);
}

.crew__error {
  color: var(--status-bad-fg);
}

.nav {
  flex: 0 0 auto;
  z-index: 1;
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: 0 calc(-1 * var(--space-5)) 0;
  padding: var(--space-3) var(--space-5) var(--space-1);
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-card);
}

@media (max-width: 860px) {
  .row.two,
  .row.three {
    grid-template-columns: minmax(0, 1fr);
  }

  .works__head :deep(.btn) {
    width: 100%;
  }

  .report-form__toolbar :deep(.btn) {
    width: 100%;
  }

  .nav {
    margin: 0 calc(-1 * var(--space-3)) 0;
    padding: var(--space-2) var(--space-3) var(--space-1);
    box-shadow: 0 -4px 12px var(--scroll-shadow);
  }

  .nav :deep(.btn) {
    flex: 1 1 40%;
  }
}

@media (max-width: 560px) {
  .works__row {
    grid-template-columns: minmax(0, 1fr) 4.5rem auto;
    grid-template-areas:
      'select select remove'
      'volume unit remove';
  }

  .works__row .ui-control:first-child {
    grid-area: select;
  }

  .works__volume {
    grid-area: volume;
  }

  .works__unit {
    grid-area: unit;
    justify-self: start;
  }

  .works__row :deep(.btn) {
    grid-area: remove;
    justify-self: end;
    align-self: start;
  }
}
</style>