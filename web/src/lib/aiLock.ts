import { ref } from "vue";

/**
 * One AI writing job at a time across the prompt boxes on a screen: while one box is drafting, polishing or
 * waiting for Accept/Discard, the other boxes' wands and Generate with AI wait.
 */
export const aiOwner = ref<symbol | null>(null);
