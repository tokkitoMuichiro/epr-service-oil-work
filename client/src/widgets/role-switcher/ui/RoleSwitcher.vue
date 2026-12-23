<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { clearOffline, useDailyReportsStore } from '@/entities/daily-report'
import { askConfirm } from '@/shared/ui'
import { useRoleStore, type RoleId } from '@/entities/role'
import { errorMessage } from '@/shared/api'
import { IconLogout, UiAvatar } from '@/shared/ui'

defineSlots<{ actions?(): unknown }>()

const session = useRoleStore()
const router = useRouter()
const error = ref('')

const displayName = computed(() => session.user?.fullName || session.currentRoleLabel)

async function onChange(event: Event) {
  error.value = ''
  try {
    await session.setRole((event.target as HTMLSelectElement).value as RoleId)
  } catch (e) {
    error.value = errorMessage(e, 'Не удалось сменить роль')
  }
}

async function logout() {
  error.value = ''
  try {
    const reports = useDailyReportsStore()
    reports.refreshQueue()
    if (reports.queue.length && !await askConfirm({
      title:'В очереди есть неотправленные смены',
      message:'При выходе очередь и черновики на устройстве будут удалены.',
      confirmText:'Удалить и выйти',
    })) return
    await session.logout()
    try {clearOffline()} catch { /* storage disabled */ }
    await router.replace({ name: 'login' })
  } catch (e) {
    error.value = errorMessage(e, 'Не удалось выйти')
  }
}
</script>

<template>
  <div class="user">
    <div v-if="$slots.actions" class="user__tools">
      <slot name="actions" />
    </div>

    <div class="user__head">
      <UiAvatar :name="displayName" size="md" inverse />
      <div class="user__info">
        <span class="user__name" :title="displayName">{{ displayName }}</span>
        <span class="user__role" :title="session.currentRoleLabel">{{ session.currentRoleLabel }}</span>
        <span class="user__role role__hint" :data-on="session.piiVisible">
          {{ session.piiVisible ? 'ПДн видны' : 'ПДн скрыты' }}
        </span>
      </div>
      <button type="button" class="user__logout" aria-label="Выйти" title="Выйти" @click="logout">
        <IconLogout :size="20" />
      </button>
    </div>

    <label v-if="session.devLogin" class="role">
      <span class="role__label">Роль (режим разработки)</span>
      <select class="role__select" :value="session.currentRole" :disabled="session.switching" @change="onChange">
        <option v-for="role in session.roles" :key="role.id" :value="role.id">
          {{ role.label }}
        </option>
      </select>
    </label>

    <p v-if="error" class="user__error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.user {
  display: grid;
  gap: var(--space-3);
}

.user__tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: var(--space-1);
}

.user__head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.user__info {
  display: grid;
  flex: 1;
  min-width: 0;
}

.user__name,
.user__role {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.user__name {
  color: var(--text-on-inverse);
  font-size: var(--font-size-sm);
  font-weight: 600;
}

.user__role {
  font-size: var(--font-size-2xs);
  color: var(--text-on-inverse-subtle);
}

.user__logout {
  flex: 0 0 auto;
  display: inline-grid;
  place-items: center;
  width: var(--tap-size);
  height: var(--tap-size);
  padding: 0;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-on-inverse-subtle);
  cursor: pointer;
}

@media (hover: hover) and (pointer: fine) {
  .user__logout:hover {
    background: var(--surface-inverse-hover);
    color: var(--text-on-inverse);
  }
}

.role {
  display: grid;
  gap: 6px;
}

.role__label {
  font-size: var(--font-size-xs);
  font-weight: 600;
  color: var(--text-on-inverse-subtle);
}

.role__select {
  --select-chevron: var(--select-chevron-inverse);
  border: 1px solid var(--border-inverse-strong);
  background-color: var(--border-inverse);
  color: var(--text-on-inverse);
  border-radius: var(--radius);
  padding: 0 12px;
  min-height: var(--control-height);
  width: 100%;
  font-weight: 600;
}

.role__select:focus-visible,
.user__logout:focus-visible {
  outline: 2px solid var(--text-on-inverse);
  outline-offset: 2px;
}

.role__select option {
  color: var(--text-primary);
  background: var(--surface-raised);
}

.role__hint[data-on='true'] {
  color: var(--text-on-inverse-accent);
}

.user__error {
  margin: 0;
  font-size: var(--font-size-xs);
  color: var(--text-on-inverse);
}
</style>
