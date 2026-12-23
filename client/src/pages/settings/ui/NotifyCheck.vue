<script setup lang="ts">
import { computed, ref } from 'vue'
import type { EquipmentNotifyCheck } from '@shared/notifications'
import { equipmentApi } from '@/entities/equipment'
import { errorMessage } from '@/shared/api'
import { UiButton } from '@/shared/ui'

interface CheckRow {
  label: string
  isOk: boolean
  text: string
}

const result = ref<EquipmentNotifyCheck | null>(null)
const errorText = ref('')
const isChecking = ref(false)

function bitrixText(check: EquipmentNotifyCheck) {
  if (check.canNotify) return 'Сообщения отправляются'
  return check.error ?? 'Битрикс24 не подключён — уведомления видны только в ERP'
}

const rows = computed<CheckRow[]>(() => {
  const check = result.value
  if (!check) return []
  return [
    { label: 'Битрикс24', isOk: check.canNotify, text: bitrixText(check) },
    {
      label: 'Пользователи',
      isOk: !check.usersWithoutBitrix,
      text: check.usersWithoutBitrix
        ? `Не связаны с Битрикс24: ${check.usersWithoutBitrix} — личные сообщения им не придут`
        : 'Все связаны с Битрикс24',
    },
    {
      label: 'Кладовщики',
      isOk: !check.warehousesWithoutKeepers.length,
      text: check.warehousesWithoutKeepers.length
        ? `Не назначены, уведомлять некого: ${check.warehousesWithoutKeepers.join(', ')}`
        : 'Назначены на всех базах',
    },
    ...(check.warehousesWithoutBitrix.length
      ? [
          {
            label: 'Базы',
            isOk: false,
            text: `Кладовщики не связаны с Битрикс24: ${check.warehousesWithoutBitrix.join(', ')}`,
          },
        ]
      : []),
  ]
})

async function check() {
  isChecking.value = true
  errorText.value = ''
  result.value = null
  try {
    result.value = await equipmentApi.checkNotifications()
  } catch (e) {
    errorText.value = errorMessage(e, 'Не удалось проверить уведомления')
  } finally {
    isChecking.value = false
  }
}
</script>

<template>
  <div class="notify">
    <UiButton variant="secondary" :disabled="isChecking" @click="check">
      {{ isChecking ? 'Проверяем…' : 'Проверить уведомления' }}
    </UiButton>
    <p v-if="errorText" class="ui-form__hint" role="alert">{{ errorText }}</p>
    <dl v-else-if="rows.length" class="notify__result" role="status">
      <div v-for="row in rows" :key="row.label">
        <dt>{{ row.label }}</dt>
        <dd>
          <span class="ui-badge" :class="row.isOk ? 'ui-badge--ok' : 'ui-badge--warn'">
            {{ row.isOk ? 'В порядке' : 'Внимание' }}
          </span>
          {{ row.text }}
        </dd>
      </div>
    </dl>
  </div>
</template>

<style scoped>
.notify {
  display: grid;
  justify-items: start;
  gap: var(--space-3);
}

.notify__result {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  font-size: var(--font-size-sm);
}

.notify__result div {
  display: grid;
  grid-template-columns: 7rem minmax(0, 1fr);
  align-items: baseline;
  gap: var(--space-2);
}

.notify__result dt {
  color: var(--text-secondary);
}

.notify__result dd {
  margin: 0;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

@media (max-width: 560px) {
  .notify__result div {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-1);
  }
}
</style>
