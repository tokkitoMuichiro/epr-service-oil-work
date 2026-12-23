<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ContractObject, ReportDay } from '@/entities/contract'
import { useAccessStore, useRoleStore } from '@/entities/role'
import { addDaysIso, todayIso } from '@shared/dates'
import { performance, shiftDays, type SiteView } from '@shared/operations'
import { http, errorMessage } from '@/shared/api'
import { UiDialog, UiButton } from '@/shared/ui'
import Tasks from '@/widgets/app-shell/ui/Tasks.vue'

const props = defineProps<{ object: ContractObject; days: ReportDay[] }>()
const access = useAccessStore()
const admin = computed(() => session.currentRole === 'admin')
const session = useRoleStore()
const open = ref(false)
const data = ref<SiteView>()
const date = ref(todayIso())
const month = ref(date.value.slice(0, 7))
const error = ref('')
const busy = ref(false)
const tab = ref('Смена')
const tabs = computed(() => ['Смена', 'Календарь', 'Объёмы', 'Поручения', ...(admin.value ? ['Настройки'] : [])])
const url = computed(() => '/operations/sites/' + encodeURIComponent(props.object.id))
const linked = computed(() =>
  data.value?.assets.filter((a) =>
    data.value?.plan.links.some((l) => l.id === a.id && l.from <= date.value && l.to >= date.value),
  ),
)
const metrics = computed(() =>
  props.object.works.map((w) => ({
    ...w,
    ...performance(
      w,
      props.days.filter((d) => d.objectId === props.object.id && d.date <= date.value),
    ),
  })),
)
const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const marks: Record<string, string> = { Сдан: '✓', Пропуск: '!', План: '•', Перерыв: '○', '—': '' }
const calendar = computed(() => {
  if (!month.value || !data.value) return []
  const first = month.value + '-01'
  const last = new Date(first)
  last.setUTCMonth(last.getUTCMonth() + 1)
  last.setUTCDate(0)
  const site = props.object
  return shiftDays(first, last.toISOString().slice(0, 10), data.value.plan, data.value.dates, data.value.today).map(
    (d) => ({
      ...d,
      state:
        !access.canView('reports') && d.state === 'Пропуск'
          ? '—'
          : d.state === 'Сдан' ||
              (site.actualStart && d.date >= site.actualStart && (!site.actualEnd || d.date <= site.actualEnd))
            ? d.state
            : '—',
    }),
  )
})
const missing = computed(() => {
  const d = data.value
  const site = props.object
  if (!d || !site.actualStart || !access.canView('reports')) return []
  const end = addDaysIso(d.today, -1)
  return shiftDays(
    site.actualStart,
    site.actualEnd && site.actualEnd < end ? site.actualEnd : end,
    d.plan,
    d.dates,
    d.today,
  ).filter((day) => day.state === 'Пропуск')
})
function showShift(day: string) {
  date.value = day
  tab.value = 'Смена'
}
function reportLink(day: string, archive: boolean) {
  return { path: '/reports', query: { object: props.object.id, date: day, archive: archive ? '1' : undefined } }
}
let generation = 0
async function load(save = false) {
  const id = ++generation
  busy.value = true
  error.value = ''
  try {
    const view = save
      ? await http.post<SiteView>(url.value + '?date=' + date.value, data.value?.plan)
      : await http.get<SiteView>(url.value, { date: date.value })
    if (id === generation) {
      data.value = view
      if (save) tab.value = 'Смена'
    }
  } catch (e) {
    error.value = errorMessage(e, 'Не удалось открыть объект')
  } finally {
    if (id === generation) busy.value = false
  }
}
watch(open, (v) => {
  if (v) {
    tab.value = 'Смена'
    data.value = undefined
    void load()
  }
})
watch(date, (v) => {
  if (v && open.value) {
    month.value = v.slice(0, 7)
    void load()
  }
})
</script>
<template>
  <UiButton variant="ghost" @click="open = true">Карточка объекта</UiButton>
  <UiDialog :open="open" :title="object.name + ' · ' + object.location" wide @close="open = false">
    <div class="site">
      <nav class="quick-links" aria-label="Карточка объекта">
        <button v-for="t in tabs" :key="t" :disabled="busy" :aria-pressed="tab === t" @click="tab = t">{{ t }}</button>
      </nav>
      <p v-if="error" class="alert" role="alert">{{ error }}</p>
      <p v-if="busy">Загрузка…</p>
      <template v-if="data">
        <label v-if="tab === 'Смена' || tab === 'Объёмы'">На дату <input v-model="date" type="date" /></label>
        <template v-if="tab === 'Смена'">
          <p>Ответственный · {{ data.lead }}<br />Проверяющий · {{ data.reviewer }}</p>
          <p>Допуски · {{ data.qualifications.join(', ') || 'Не заданы' }}</p>
          <p>
            Программы ·
            {{
              data.programs
                .filter((p) => data?.plan.programs.includes(p.id))
                .map((p) => p.name)
                .join(', ') || 'Нет дополнительных требований'
            }}
          </p>
          <strong>Бригады</strong>
          <p v-for="c in data.crew" :key="c.brigade">{{ c.brigade }} · {{ c.members.join(', ') }}</p>
          <p v-if="!data.crew.length">Нет назначений на выбранную дату</p>
          <strong>Техника и документы</strong>
          <p v-if="!linked?.length">Нет доступных назначений</p>
          <div v-for="a in linked" :key="a.id">
            <RouterLink :to="{ path: '/equipment', query: { item: a.id } }">{{ a.name }} →</RouterLink>
            <p>{{ a.documents.join(', ') || 'Нет документов' }}</p>
          </div>
          <RouterLink
            v-if="access.canView('reports') && (data.dates.includes(date) || (object.actualStart && !object.actualEnd))"
            :to="reportLink(date, data.dates.includes(date))"
            >{{ data.dates.includes(date) ? 'Открыть отчёт' : 'Отчёты за смену' }} →</RouterLink
          >
        </template>
        <template v-if="tab === 'Календарь'">
          <label>Месяц <input type="month" v-model="month" /></label>
          <div class="calendar">
            <strong v-for="w in weekdays" :key="w">{{ w }}</strong>
            <button
              v-for="(d, i) in calendar"
              :key="d.date"
              :style="i === 0 ? { gridColumnStart: new Date(d.date).getUTCDay() || 7 } : {}"
              :data-state="d.state"
              :title="d.off || d.state"
              :aria-label="d.date + ' ' + d.state + ' ' + d.off"
              @click="showShift(d.date)"
            >
              {{ d.date.slice(8) }}<small>{{ d.state }}</small
              ><span class="mark">{{ marks[d.state] }}</span>
            </button>
          </div>
          <p class="mark">✓ Сдан · ! Пропуск · • План · ○ Перерыв</p>
          <p v-for="p in data.plan.pauses" :key="p.from">{{ p.from }} — {{ p.to }} · {{ p.reason }}</p>
          <details v-if="access.canView('reports')">
            <summary>Пропущенные смены · {{ missing.length }}</summary>
            <RouterLink v-for="d in missing" :key="d.date" :to="reportLink(d.date, false)">{{ d.date }} → </RouterLink>
          </details>
        </template>
        <template v-if="tab === 'Объёмы'">
          <p>
            Средний объём за последние семь отчётных смен и предыдущие семь. Прогноз предполагает одну смену в день.
            Ошибка равна фактической дате завершения за вычетом последней прогнозной.
          </p>
          <article v-for="m in metrics" :key="m.id">
            <strong>{{ m.title }}</strong>
            <p>В отчётах {{ m.total }} из {{ m.plannedVolume }} {{ m.unit }}</p>
            <progress :value="m.total" :max="m.plannedVolume || 1" />
            <p>Темп {{ m.prior ?? '—' }} → {{ m.current ?? '—' }} {{ m.unit }} за смену</p>
            <p>
              Прогноз {{ m.prediction || '—' }} · Завершено {{ m.completed || '—' }} · Ошибка в днях
              {{ m.error ?? '—' }}
            </p>
          </article>
          <p v-if="!metrics.length">Виды работ пока не заданы.</p>
        </template>
        <Tasks v-if="tab === 'Поручения'" :object-id="object.id" :lead="data.plan.lead" />
        <form v-if="tab === 'Настройки'" @submit.prevent="load(true)">
          <label
            >Ответственный
            <select v-model="data.plan.lead">
              <option value="">Не назначен</option>
              <option v-for="p in data.people" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select></label
          >
          <label
            >Проверяющий
            <select v-model="data.plan.reviewer">
              <option value="">Администратор</option>
              <option v-for="p in data.people.filter((p) => p.review)" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select></label
          >
          <strong>Рабочие дни</strong>
          <div class="line">
            <label v-for="(w, i) in weekdays" :key="w"
              ><input type="checkbox" v-model="data.plan.weekdays" :value="i + 1" /> {{ w }}</label
            >
          </div>
          <div class="line" v-for="(p, i) in data.plan.pauses" :key="i">
            <input aria-label="Начало простоя" v-model="p.from" type="date" required /><input
              aria-label="Конец простоя"
              v-model="p.to"
              type="date"
              required
            />
            <input v-model="p.reason" placeholder="Причина простоя" required /><button
              type="button"
              @click="data.plan.pauses.splice(i, 1)"
            >
              Убрать
            </button>
          </div>
          <UiButton type="button" @click="data.plan.pauses.push({ from: date, to: date, reason: '' })"
            >Добавить простой</UiButton
          >
          <strong>Подтверждённая привязка техники</strong>
          <div class="line" v-for="(l, i) in data.plan.links" :key="i">
            <select aria-label="Позиция" v-model="l.id" required>
              <option value="">Выберите позицию</option>
              <option v-for="a in data.assets" :key="a.id" :value="a.id">{{ a.name }}</option>
            </select>
            <input aria-label="Начало привязки" type="date" v-model="l.from" required /><input
              aria-label="Конец привязки"
              type="date"
              v-model="l.to"
              required
            />
            <button type="button" @click="data.plan.links.splice(i, 1)">Убрать</button>
          </div>
          <UiButton type="button" @click="data.plan.links.push({ id: '', from: date, to: date })"
            >Назначить технику</UiButton
          >
          <strong>Проверка перед назначением бригады</strong>
          <label><input type="checkbox" v-model="data.plan.supervisors" /> Включать мастеров и бригадиров</label>
          <p>
            Допуски и медосмотры выбираются при редактировании объекта. Дополнительно требовать обучение по программам
          </p>
          <label v-for="p in data.programs" :key="p.id"
            ><input v-model="data.plan.programs" type="checkbox" :value="p.id" /> {{ p.name }}</label
          >
          <UiButton type="submit" variant="primary" :disabled="busy">Сохранить настройки</UiButton>
        </form>
      </template>
    </div>
  </UiDialog>
</template>
<style scoped>
.site,
form {
  display: grid;
  gap: 14px;
  grid-template-columns: minmax(0, 1fr);
}
.line {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
input:not([type='checkbox']),
select,
.site button:not(.btn) {
  padding: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-primary);
  border-radius: 6px;
  max-width: 100%;
  min-height: 42px;
}
.site button {
  cursor: pointer;
}
.site button[aria-pressed='true'] {
  background: var(--surface-inverse);
  color: var(--text-on-inverse);
}
.calendar {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 4px;
  text-align: center;
}
.calendar small {
  display: block;
  font-size: 11px;
  overflow-wrap: anywhere;
}
.calendar button[data-state='Пропуск'] {
  color: var(--status-bad-fg);
  background: var(--status-bad-bg);
}
.calendar button[data-state='Сдан'] {
  color: var(--status-ok-fg);
  background: var(--status-ok-bg);
}
.site a {
  color: var(--text-link);
  display: inline-block;
  padding: 6px;
}
article {
  border-top: 1px solid var(--border-subtle);
  padding-block: 10px;
}
.mark {
  display: none;
}
.site .quick-links {
  flex-wrap: wrap;
}
@media (max-width: 600px) {
  .mark {
    display: block;
  }
  .calendar small {
    display: none;
  }
  .calendar button:not(.btn) {
    padding: 0;
  }
}
</style>
