<script setup lang="ts">
/**
 * The empty-state graphics (Figma 76): a faint sketch of what belongs on the page, with one dashed blue slot where
 * the first item will go. "done" has a tick instead, and "no-match" is neutral. Decoration, so screen readers skip it.
 */
export type EmptyGraphicName =
  | "movies"
  | "images"
  | "done"
  | "calendar"
  | "messages"
  | "comments"
  | "characters"
  | "automation"
  | "numbers"
  | "ideas"
  | "wardrobe"
  | "connect"
  | "no-match";
defineProps<{ name: EmptyGraphicName }>();
</script>

<template>
  <svg viewBox="0 0 200 120" fill="none" aria-hidden="true">
    <g v-if="name === 'movies'">
      <rect class="ghost" x="28" y="26" width="42" height="74" rx="6" />
      <rect class="bar" x="35" y="84" width="22" height="4" rx="2" />
      <rect class="bar" x="35" y="91" width="14" height="4" rx="2" />
      <rect class="ghost" x="130" y="26" width="42" height="74" rx="6" />
      <rect class="bar" x="137" y="84" width="22" height="4" rx="2" />
      <rect class="bar" x="137" y="91" width="14" height="4" rx="2" />
      <rect class="slot" x="73" y="12" width="54" height="96" rx="8" />
      <path class="mark" d="M94 48v24l18-12z" />
    </g>
    <g v-else-if="name === 'images'">
      <rect class="ghost" x="26" y="32" width="60" height="60" rx="6" />
      <path class="line" d="M32 84l14-16 10 10 8-8 16 14" />
      <rect class="ghost" x="114" y="32" width="60" height="60" rx="6" />
      <path class="line" d="M120 84l14-16 10 10 8-8 16 14" />
      <rect class="slot" x="62" y="20" width="76" height="80" rx="8" />
      <path class="mark" d="M72 88l19-24 13 15 9-10 15 19z" />
      <circle class="mark" cx="116" cy="42" r="6" />
    </g>
    <g v-else-if="name === 'done'">
      <rect class="ghost" x="34" y="12" width="132" height="28" rx="6" />
      <rect class="block" x="41" y="18" width="16" height="16" rx="3" />
      <rect class="bar" x="65" y="20" width="58" height="4" rx="2" />
      <rect class="bar" x="65" y="29" width="34" height="4" rx="2" />
      <rect class="ghost" x="34" y="46" width="132" height="28" rx="6" />
      <rect class="block" x="41" y="52" width="16" height="16" rx="3" />
      <rect class="bar" x="65" y="54" width="44" height="4" rx="2" />
      <rect class="bar" x="65" y="63" width="28" height="4" rx="2" />
      <rect class="ghost" x="34" y="80" width="132" height="28" rx="6" />
      <rect class="block" x="41" y="86" width="16" height="16" rx="3" />
      <rect class="bar" x="65" y="88" width="52" height="4" rx="2" />
      <rect class="bar" x="65" y="97" width="22" height="4" rx="2" />
      <circle class="done" cx="160" cy="94" r="17" />
      <path class="tick" d="M152.5 94.5l5 5 10-11" />
    </g>
    <g v-else-if="name === 'calendar'">
      <rect class="ghost" x="40" y="16" width="120" height="94" rx="8" />
      <path class="line" d="M40 38h120M66 10v12M134 10v12" />
      <rect class="block" x="49" y="46" width="18" height="15" rx="3" />
      <rect class="block" x="70" y="46" width="18" height="15" rx="3" />
      <rect class="block" x="91" y="46" width="18" height="15" rx="3" />
      <rect class="block" x="112" y="46" width="18" height="15" rx="3" />
      <rect class="block" x="133" y="46" width="18" height="15" rx="3" />
      <rect class="block" x="49" y="66" width="18" height="15" rx="3" />
      <rect class="block" x="70" y="66" width="18" height="15" rx="3" />
      <rect class="block" x="91" y="66" width="18" height="15" rx="3" />
      <rect class="block" x="133" y="66" width="18" height="15" rx="3" />
      <rect class="block" x="49" y="86" width="18" height="15" rx="3" />
      <rect class="block" x="70" y="86" width="18" height="15" rx="3" />
      <rect class="block" x="91" y="86" width="18" height="15" rx="3" />
      <rect class="block" x="112" y="86" width="18" height="15" rx="3" />
      <rect class="block" x="133" y="86" width="18" height="15" rx="3" />
      <rect class="slot" x="108" y="62" width="26" height="23" rx="5" />
      <path class="mark" d="M121 69v9M116.5 73.5h9" />
    </g>
    <g v-else-if="name === 'messages'">
      <path class="ghost" d="M42 14h76a8 8 0 0 1 8 8v20a8 8 0 0 1-8 8H54l-12 9V50a8 8 0 0 1-8-8V22a8 8 0 0 1 8-8z" />
      <rect class="bar" x="46" y="26" width="58" height="4" rx="2" />
      <rect class="bar" x="46" y="35" width="36" height="4" rx="2" />
      <path class="slot" d="M90 64h68a8 8 0 0 1 8 8v20a8 8 0 0 1-8 8v9l-12-9H90a8 8 0 0 1-8-8V72a8 8 0 0 1 8-8z" />
      <circle class="dot" cx="108" cy="82" r="3" />
      <circle class="dot" cx="124" cy="82" r="3" />
      <circle class="dot" cx="140" cy="82" r="3" />
    </g>
    <g v-else-if="name === 'comments'">
      <rect class="ghost" x="38" y="8" width="86" height="66" rx="6" />
      <rect class="block" x="45" y="15" width="72" height="38" rx="3" />
      <rect class="bar" x="45" y="60" width="46" height="4" rx="2" />
      <circle class="ghost" cx="58" cy="96" r="10" />
      <rect class="slot" x="76" y="80" width="90" height="32" rx="10" />
      <path class="mark" d="M88 92h52M88 101h32" />
    </g>
    <g v-else-if="name === 'characters'">
      <rect class="ghost" x="24" y="30" width="52" height="68" rx="6" />
      <circle class="line" cx="50" cy="54" r="7" />
      <path class="line" d="M37 79c0-8 5-13 13-13s13 5 13 13" />
      <rect class="ghost" x="124" y="30" width="52" height="68" rx="6" />
      <circle class="line" cx="150" cy="54" r="7" />
      <path class="line" d="M137 79c0-8 5-13 13-13s13 5 13 13" />
      <rect class="slot" x="68" y="16" width="64" height="88" rx="8" />
      <circle class="mark" cx="100" cy="48" r="9.1" />
      <path class="mark" d="M83.1 80.5c0-10.4 6.5-16.9 16.9-16.9s16.9 6.5 16.9 16.9" />
    </g>
    <g v-else-if="name === 'automation'">
      <rect class="ghost" x="16" y="44" width="44" height="32" rx="6" />
      <rect class="bar" x="24" y="56" width="22" height="4" rx="2" />
      <rect class="bar" x="24" y="64" width="14" height="4" rx="2" />
      <path class="line" d="M60 60h16M124 60c14 0 6-29 20-29M124 60c14 0 6 29 20 29" />
      <rect class="ghost" x="144" y="15" width="44" height="32" rx="6" />
      <rect class="bar" x="152" y="27" width="22" height="4" rx="2" />
      <rect class="bar" x="152" y="35" width="14" height="4" rx="2" />
      <rect class="ghost" x="144" y="73" width="44" height="32" rx="6" />
      <rect class="bar" x="152" y="85" width="22" height="4" rx="2" />
      <rect class="bar" x="152" y="93" width="14" height="4" rx="2" />
      <rect class="slot" x="76" y="36" width="48" height="48" rx="8" />
      <path class="mark" d="M102 47l-10 14h8l-2 12 10-14h-8z" />
    </g>
    <g v-else-if="name === 'numbers'">
      <path class="line" d="M30 106h140" />
      <path class="column" d="M38 106V86a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4V106z" />
      <path class="column" d="M60 106V70a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4V106z" />
      <path class="column" d="M82 106V78a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4V106z" />
      <path class="column" d="M104 106V56a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4V106z" />
      <path class="column" d="M126 106V64a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4V106z" />
      <path class="slot" d="M148 106V28a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4V106z" />
    </g>
    <g v-else-if="name === 'ideas'">
      <rect class="ghost" x="34" y="28" width="62" height="72" rx="6" />
      <rect class="bar" x="44" y="40" width="38" height="4" rx="2" />
      <rect class="bar" x="44" y="50" width="30" height="4" rx="2" />
      <rect class="bar" x="44" y="60" width="34" height="4" rx="2" />
      <rect class="ghost" x="104" y="28" width="62" height="72" rx="6" />
      <rect class="bar" x="116" y="40" width="38" height="4" rx="2" />
      <rect class="bar" x="116" y="50" width="30" height="4" rx="2" />
      <rect class="slot" x="68" y="14" width="64" height="86" rx="8" />
      <path class="mark" d="M80 80h40M80 88h24M94 58c0-4-6-6-6-14a12 12 0 0 1 24 0c0 8-6 10-6 14zM95 64h10" />
    </g>
    <g v-else-if="name === 'wardrobe'">
      <path class="line" d="M22 16h156" />
      <path class="line" d="M44 16v18" />
      <path class="ghost" d="M35.45 34l-14.25 8.55 5.7 12.35 5.7-3.8v41.8h22.8v-41.8l5.7 3.8 5.7-12.35-14.25-8.55c-2.85 6.65-14.25 6.65-17.1 0z" />
      <path class="line" d="M156 16v18" />
      <path class="ghost" d="M147.45 34l-14.25 8.55 5.7 12.35 5.7-3.8v41.8h22.8v-41.8l5.7 3.8 5.7-12.35-14.25-8.55c-2.85 6.65-14.25 6.65-17.1 0z" />
      <path class="mark" d="M100 16v18" />
      <path class="slot" d="M89.2 34l-18 10.8 7.2 15.6 7.2-4.8v52.8h28.8v-52.8l7.2 4.8 7.2-15.6-18-10.8c-3.6 8.4-18 8.4-21.6 0z" />
    </g>
    <g v-else-if="name === 'connect'">
      <rect class="ghost" x="28" y="28" width="60" height="64" rx="8" />
      <circle class="block" cx="58" cy="50" r="10" />
      <rect class="bar" x="42" y="69" width="32" height="4" rx="2" />
      <rect class="bar" x="47" y="78" width="22" height="4" rx="2" />
      <path class="link" d="M88 60h24" />
      <rect class="slot" x="112" y="28" width="60" height="64" rx="8" />
      <path class="mark" d="M142 50v20M132 60h20" />
    </g>
    <g v-else-if="name === 'no-match'">
      <rect class="ghost" x="34" y="12" width="132" height="28" rx="6" />
      <rect class="block" x="41" y="18" width="16" height="16" rx="3" />
      <rect class="bar" x="65" y="20" width="58" height="4" rx="2" />
      <rect class="bar" x="65" y="29" width="34" height="4" rx="2" />
      <rect class="ghost" x="34" y="46" width="132" height="28" rx="6" />
      <rect class="block" x="41" y="52" width="16" height="16" rx="3" />
      <rect class="bar" x="65" y="54" width="44" height="4" rx="2" />
      <rect class="bar" x="65" y="63" width="28" height="4" rx="2" />
      <rect class="ghost" x="34" y="80" width="132" height="28" rx="6" />
      <rect class="block" x="41" y="86" width="16" height="16" rx="3" />
      <rect class="bar" x="65" y="88" width="52" height="4" rx="2" />
      <rect class="bar" x="65" y="97" width="22" height="4" rx="2" />
      <path class="handle" d="M142 80l16 17" />
      <circle class="lens" cx="126" cy="62" r="23" />
      <path class="cross" d="M119 55l14 14M133 55l-14 14" />
    </g>
  </svg>
</template>

<style scoped>
.ghost {
  fill: var(--color-surface);
  stroke: var(--color-line-strong);
  stroke-width: 1.5;
  stroke-linejoin: round;
}
.column {
  fill: var(--color-hover);
  stroke: var(--color-line-strong);
  stroke-width: 1.5;
}
.line {
  stroke: var(--color-line-strong);
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.bar {
  fill: var(--color-line-strong);
}
.block {
  fill: var(--color-hover);
}
.slot {
  fill: var(--color-accent-soft);
  stroke: var(--color-accent);
  stroke-width: 1.5;
  stroke-dasharray: 4 4;
  stroke-linejoin: round;
}
.mark {
  stroke: var(--color-accent);
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.dot {
  fill: var(--color-accent);
}
.done {
  fill: var(--color-ok-soft);
  stroke: var(--color-ok);
  stroke-width: 1.5;
}
.tick {
  stroke: var(--color-ok);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.link {
  stroke: var(--color-fg-3);
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-dasharray: 1 6;
}
.handle {
  stroke: var(--color-fg-3);
  stroke-width: 5;
  stroke-linecap: round;
}
.lens {
  fill: var(--color-app);
  stroke: var(--color-fg-3);
  stroke-width: 2.5;
}
.cross {
  stroke: var(--color-fg-3);
  stroke-width: 2;
  stroke-linecap: round;
}
</style>
