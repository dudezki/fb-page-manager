<script setup lang="ts">
/** Change or remove an entry made from your own photo. */
defineEmits<{ edit: []; remove: [] }>();
</script>

<template>
  <div class="flex gap-2">
    <button type="button" class="btn btn-secondary" @click="$emit('edit')">Edit</button>
    <button type="button" class="btn btn-secondary" @click="$emit('remove')">Remove</button>
  </div>
</template>
