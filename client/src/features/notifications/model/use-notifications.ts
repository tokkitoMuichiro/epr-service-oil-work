import { computed, onMounted, onScopeDispose, reactive, ref, watch, type ComputedRef } from 'vue'
import { useRouter, type Router } from 'vue-router'
import { buildEquipmentNotifications, type NotificationItem } from '@shared/notifications'
import { useEquipmentStore } from '@/entities/equipment'
import { useAccessStore, useRoleStore } from '@/entities/role'
import { MOBILE_QUERY, matchesMedia } from '@/shared/lib/media'
import { MOCK_NOTIFICATIONS, USE_MOCK_NOTIFICATIONS } from './mock-notifications'
import { clearReadIds, loadReadIds, persistReadIds } from './read-state'

const TOAST_MAX = 3
/** Toasts cover the page buttons, so they leave by themselves; the bell keeps the notification. */
const TOAST_MS = 15_000
const MOBILE_TOAST_MS = 6_000
const REFRESH_MS = 60_000

export interface NotificationRow extends NotificationItem {
  isRead: boolean
}

export interface ToastEntry {
  id: string
  item: NotificationItem
  createdAt: number
}

const panelOpen = ref(false)
const readIds = ref<Set<string>>(new Set())
/** In-memory only: prevents re-queue while the SPA stays open. Cleared on full app reload / user switch. */
const toastSeenIds = ref<Set<string>>(new Set())
const activeToasts = ref<ToastEntry[]>([])
const toastQueue = ref<NotificationItem[]>([])

let currentUserId: string | null = null
let subscribers = 0
let routerRef: Router | null = null
let stopWatches: (() => void) | null = null
let itemsRef: ComputedRef<NotificationItem[]> | null = null
let canShowRef: ComputedRef<boolean> | null = null

function pruneRead(activeIds: Set<string>) {
  let changed = false
  for (const id of [...readIds.value]) {
    if (activeIds.has(id)) continue
    readIds.value.delete(id)
    changed = true
  }
  if (changed) {
    readIds.value = new Set(readIds.value)
    persistReadIds(currentUserId, readIds.value)
  }
}

function markToastSeen(id: string) {
  if (toastSeenIds.value.has(id)) return
  toastSeenIds.value = new Set(toastSeenIds.value).add(id)
}

function dismissToast(id: string) {
  activeToasts.value = activeToasts.value.filter((toast) => toast.id !== id)
  flushToastQueue()
}

/** Drop toasts/queue for signals that no longer exist (e.g. after accept / fix). */
function dismissGoneToasts(activeIds: Set<string>) {
  for (const toast of [...activeToasts.value]) {
    if (!activeIds.has(toast.id)) dismissToast(toast.id)
  }
  toastQueue.value = toastQueue.value.filter((item) => activeIds.has(item.id))
  let seenChanged = false
  for (const id of [...toastSeenIds.value]) {
    if (activeIds.has(id)) continue
    toastSeenIds.value.delete(id)
    seenChanged = true
  }
  if (seenChanged) toastSeenIds.value = new Set(toastSeenIds.value)
}

function isStableInboxSource(): boolean {
  if (USE_MOCK_NOTIFICATIONS) return true
  const equipment = useEquipmentStore()
  const session = useRoleStore()
  if (!session.user?.id || !equipment.isReady) return false
  if (equipment.persona.id && equipment.persona.id !== session.user.id) return false
  return true
}

function dismissAllToasts() {
  for (const toast of activeToasts.value) markToastSeen(toast.id)
  for (const item of toastQueue.value) markToastSeen(item.id)
  toastQueue.value = []
  activeToasts.value = []
}

function showToast(item: NotificationItem) {
  markToastSeen(item.id)
  activeToasts.value = [...activeToasts.value, { id: item.id, item, createdAt: Date.now() }]
  window.setTimeout(() => dismissToast(item.id), matchesMedia(MOBILE_QUERY) ? MOBILE_TOAST_MS : TOAST_MS)
}

function flushToastQueue() {
  while (activeToasts.value.length < TOAST_MAX && toastQueue.value.length) {
    const next = toastQueue.value[0]
    toastQueue.value = toastQueue.value.slice(1)
    if (!next || activeToasts.value.some((toast) => toast.id === next.id)) continue
    showToast(next)
  }
}

function enqueueToasts(list: NotificationItem[]) {
  const unread = list.filter((item) => !readIds.value.has(item.id) && !toastSeenIds.value.has(item.id))
  if (!unread.length) return
  const queuedIds = new Set([...activeToasts.value.map((t) => t.id), ...toastQueue.value.map((t) => t.id)])
  const shown = matchesMedia(MOBILE_QUERY) ? unread.slice(0, TOAST_MAX) : unread
  for (const item of unread.slice(shown.length)) markToastSeen(item.id)
  for (const item of shown) {
    if (queuedIds.has(item.id)) continue
    queuedIds.add(item.id)
    toastQueue.value = [...toastQueue.value, item]
  }
  flushToastQueue()
}

function remapDeepLink(path: string, isEmbed: boolean): string {
  if (!isEmbed) return path
  if (path === '/equipment' || path === '/equipment/') return '/e/equipment'
  if (path.startsWith('/equipment/')) return `/e${path}`
  return path
}

function isAllowedDeepLink(path: string): boolean {
  return (
    path === '/equipment' ||
    path.startsWith('/equipment/') ||
    path === '/e/equipment' ||
    path.startsWith('/e/equipment/')
  )
}

function syncSession(userId: string | null) {
  if (userId === currentUserId) return
  currentUserId = userId
  clearReadIds() // drop legacy unscoped key only; per-user keys stay isolated
  readIds.value = loadReadIds(userId)
  toastSeenIds.value = new Set()
  toastQueue.value = []
  activeToasts.value = []
  panelOpen.value = false
}

function ensureLoaded() {
  if (!canShowRef?.value) return
  const session = useRoleStore()
  if (!session.user?.id) return
  const equipment = useEquipmentStore()
  if (equipment.isReady && equipment.persona.id && equipment.persona.id !== session.user.id) {
    equipment.reset()
  }
  if (equipment.status === 'idle' || equipment.status === 'error') void equipment.load()
}

function subscribe() {
  subscribers += 1
  if (subscribers > 1) return

  // Fresh shell mount (login / app open): re-toast all currently unread items.
  toastSeenIds.value = new Set()
  toastQueue.value = []
  for (const toast of [...activeToasts.value]) dismissToast(toast.id)

  const equipment = useEquipmentStore()
  const access = useAccessStore()
  const session = useRoleStore()
  routerRef = useRouter()

  /** Moves on with every refresh: a repair turns stale by time alone, without any change in the data. */
  const now = ref(Date.now())

  canShowRef = computed(() => access.canView('equipment') || USE_MOCK_NOTIFICATIONS)
  itemsRef = computed(() => {
    const mocks = USE_MOCK_NOTIFICATIONS ? MOCK_NOTIFICATIONS : []
    if (!canShowRef?.value) return []
    const userId = session.user?.id
    if (!userId || !equipment.isReady) return mocks
    // Stale store after identity switch: never render the previous persona's inbox.
    if (equipment.persona.id && equipment.persona.id !== userId) return mocks
    return [
      ...mocks,
      ...buildEquipmentNotifications(
        {
          persona: equipment.persona,
          permissions: equipment.permissions,
          items: equipment.items,
          transfers: equipment.transfers,
          warehouses: equipment.warehouses,
        },
        now.value,
      ),
    ]
  })

  const stopItems = watch(
    itemsRef,
    (list) => {
      // While equipment is still loading, itemsRef is [] — do not wipe read-state or toasts.
      if (!isStableInboxSource()) return
      const activeIds = new Set(list.map((item) => item.id))
      pruneRead(activeIds)
      dismissGoneToasts(activeIds)
      enqueueToasts(list)
    },
    { immediate: true },
  )

  const stopCanShow = watch(canShowRef, (allowed) => {
    if (allowed) ensureLoaded()
  })

  const stopSession = watch(
    () => session.user?.id ?? null,
    (userId) => {
      syncSession(userId)
      if (userId) ensureLoaded()
    },
    { immediate: true },
  )

  function refresh() {
    if (document.visibilityState !== 'visible' || !canShowRef?.value || !session.user?.id) return
    now.value = Date.now()
    void equipment.refreshInBackground()
  }
  const refreshTimer = window.setInterval(refresh, REFRESH_MS)
  document.addEventListener('visibilitychange', refresh)
  window.addEventListener('online', refresh)

  stopWatches = () => {
    window.clearInterval(refreshTimer)
    document.removeEventListener('visibilitychange', refresh)
    window.removeEventListener('online', refresh)
    stopItems()
    stopCanShow()
    stopSession()
  }

  ensureLoaded()
}

function unsubscribe() {
  subscribers = Math.max(0, subscribers - 1)
  if (subscribers > 0) return
  stopWatches?.()
  stopWatches = null
  itemsRef = null
  canShowRef = null
  routerRef = null
}

export function useNotifications() {
  subscribe()
  onMounted(ensureLoaded)
  onScopeDispose(unsubscribe)

  const items = computed(() => itemsRef?.value ?? [])
  const canShow = computed(() => canShowRef?.value ?? false)
  const unreadCount = computed(() => items.value.filter((item) => !readIds.value.has(item.id)).length)
  const rows = computed<NotificationRow[]>(() =>
    items.value.map((item) => ({
      ...item,
      isRead: readIds.value.has(item.id),
    })),
  )

  function openPanel() {
    dismissAllToasts()
    panelOpen.value = true
  }

  function closePanel() {
    panelOpen.value = false
  }

  function togglePanel() {
    const willOpen = !panelOpen.value
    if (willOpen) dismissAllToasts()
    panelOpen.value = willOpen
  }

  function markRead(id: string) {
    if (readIds.value.has(id)) return
    readIds.value = new Set(readIds.value).add(id)
    persistReadIds(currentUserId, readIds.value)
    dismissToast(id)
  }

  function markAllRead() {
    if (!items.value.length) return
    const next = new Set(readIds.value)
    for (const item of items.value) next.add(item.id)
    readIds.value = next
    persistReadIds(currentUserId, readIds.value)
    for (const toast of [...activeToasts.value]) dismissToast(toast.id)
    toastQueue.value = []
  }

  async function openItem(item: NotificationItem, isEmbed = false) {
    markRead(item.id)
    closePanel()
    const path = remapDeepLink(item.deepLink, isEmbed)
    if (!isAllowedDeepLink(path)) return
    await (routerRef ?? useRouter()).push(path)
  }

  return reactive({
    canShow,
    panelOpen,
    items,
    rows,
    unreadCount,
    toasts: activeToasts,
    openPanel,
    closePanel,
    togglePanel,
    markRead,
    markAllRead,
    openItem,
    dismissToast,
    ensureLoaded,
  })
}
