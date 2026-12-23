<script setup lang="ts">
import { computed, watch, onMounted, onUnmounted } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { cached, clearOffline, useDailyReportsStore } from '@/entities/daily-report'
import OfflineReports from './OfflineReports.vue'
import { useRoleStore } from '@/entities/role'
import { useTheme } from '@/features/theme-switch'
import { isEmbedPath } from '@shared/auth'
import { UiButton, UiConfirmHost, UiState } from '@/shared/ui'
import { AppShell } from '@/widgets/app-shell'
import { EmbedShell } from '@/widgets/embed-shell'

useTheme()

const session = useRoleStore()
const route = useRoute()
const router = useRouter()

const isEmbed = computed(() => route.matched.some((r) => r.meta.isEmbed))

watch(
  () => session.status,
  (status) => {
    if (status !== 'anonymous' || !route.matched.length || route.meta.isPublic) return
    if (route.meta.isEmbed || isEmbedPath(route.path)) {
      void router.replace({ name: 'embed-signin', query: { to: route.fullPath } })
      return
    }
    void router.replace({ name: 'login', query: route.fullPath === '/' ? {} : { redirect: route.fullPath } })
  },
)

const reports = useDailyReportsStore()
function reconnect() {
  if (session.status === 'error') void retry()
  else if (session.isAuthenticated) void reports.flush()
}
watch(
  () => session.status,
  (status) => {
    if (status === 'authenticated') reconnect()
  },
  { immediate: true },
)
watch(
  () => session.user?.id,
  (id, previous) => {
    const trusted = cached()
    if ((previous && id && previous !== id) || (id && trusted && trusted.id !== id)) {
      try {
        clearOffline()
        reports.refreshQueue()
      } catch {
        /* blocked storage */
      }
    }
  },
  { immediate: true },
)
function syncTabs(event: StorageEvent) {
  if (!event.key || event.key === 'erp:trusted-reports') {
    if (session.status === 'error') location.reload()
    else reports.refreshQueue()
  }
}
onMounted(() => window.addEventListener('storage', syncTabs))
onUnmounted(() => window.removeEventListener('storage', syncTabs))
onMounted(() => window.addEventListener('online', reconnect))
onUnmounted(() => window.removeEventListener('online', reconnect))

async function retry() {
  await session.load()
  if (session.isAuthenticated) await router.replace(route.fullPath)
}
</script>

<template>
  <RouterView v-if="route.meta.isPublic" />
  <OfflineReports v-else-if="session.status === 'error' && cached()" @retry="retry" />
  <main v-else-if="session.status === 'error'" class="app-error">
    <UiState kind="error" title="Не удалось связаться с сервером" :text="session.errorText">
      <UiButton variant="primary" @click="retry">Повторить</UiButton>
    </UiState>
  </main>
  <EmbedShell v-else-if="session.isAuthenticated && isEmbed" />
  <AppShell v-else-if="session.isAuthenticated" />
  <UiConfirmHost />
</template>

<style scoped>
.app-error {
  min-height: 100%;
  display: grid;
  place-items: center;
  padding: var(--space-6);
}
</style>
