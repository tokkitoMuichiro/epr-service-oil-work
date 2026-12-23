<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { http, errorMessage } from '@/shared/api'
import { UiDialog, UiButton } from '@/shared/ui'
import { formatDateTimeRu } from '@/shared/lib/date'

type Photo = { id: string; stage: string; image: string; actor: string; at: string }
const props = defineProps<{ id: string; name: string; editable: boolean }>()
defineEmits<{ close: [] }>()
const path = '/operations/photos/' + encodeURIComponent(props.id)
const items = ref<Photo[]>([])
const stage = ref('Выдача')
const preview = ref('')
const busy = ref(true)
const error = ref('')
onMounted(async () => {
  try {
    items.value = (await http.get<{ items: Photo[] }>(path)).items
  } catch (e) {
    error.value = errorMessage(e, 'Не удалось загрузить снимки')
  } finally {
    busy.value = false
  }
})
async function select(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  preview.value = ''
  busy.value = true
  error.value = ''
  try {
    if (file.size > 20 * 1024 * 1024) throw Error('Выберите фото размером до 20 МБ')
    const bitmap = await createImageBitmap(file)
    try {
      const ratio = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(bitmap.width * ratio)
      canvas.height = Math.round(bitmap.height * ratio)
      const context = canvas.getContext('2d')
      if (!context) throw Error('Не удалось обработать фото')
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      preview.value = canvas.toDataURL('image/jpeg', 0.75)
      if (preview.value.length > 850000) preview.value = canvas.toDataURL('image/jpeg', 0.5)
    } finally {
      bitmap.close()
    }
  } catch (e) {
    error.value = errorMessage(e, 'Проверьте формат фото')
  } finally {
    busy.value = false
  }
}
async function save() {
  busy.value = true
  error.value = ''
  try {
    const { item } = await http.post<{ item: Photo }>(path, { image: preview.value, stage: stage.value })
    items.value.unshift(item)
    preview.value = ''
  } catch (e) {
    error.value = errorMessage(e, 'Не удалось сохранить фото')
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <UiDialog :open="true" :title="'Фото передачи · ' + name" @close="$emit('close')">
    <div class="gallery">
      <template v-if="editable">
        <select v-model="stage" class="ui-control" aria-label="Этап передачи" :disabled="busy">
          <option>Выдача</option>
          <option>Возврат</option>
        </select>
        <label>Выбрать фото<input type="file" accept="image/*" :disabled="busy" @change="select" /></label>
        <img v-if="preview" :src="preview" alt="Предпросмотр" />
        <UiButton v-if="preview" variant="primary" :disabled="busy" @click="save">Сохранить фото</UiButton>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!items.length && !busy">К передаче пока нет снимков</p>
      <figure v-for="photo in items" :key="photo.id">
        <figcaption>{{ photo.stage }} · {{ formatDateTimeRu(photo.at) }} · {{ photo.actor }}</figcaption>
        <img loading="lazy" :src="photo.image" :alt="photo.stage" />
      </figure>
    </div>
  </UiDialog>
</template>
<style scoped>
.gallery {
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(0, 1fr);
}
figure {
  margin: 0;
}
img,
input {
  display: block;
  max-width: 100%;
  margin-top: 8px;
}
</style>
