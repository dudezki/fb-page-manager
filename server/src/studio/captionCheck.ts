/**
 * Whether a caption repeats the persona's notes instead of following them: six or more words in a row
 * taken from the voice or look, or writing-style words that only belong in the notes.
 */
export function leaksPersonaNotes(caption: string, notes: string[]): boolean {
  const words = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  const text = ` ${words(caption).join(" ")} `;
  for (const note of notes) {
    const w = words(note);
    for (let i = 0; i + 6 <= w.length; i++) if (text.includes(` ${w.slice(i, i + 6).join(" ")} `)) return true;
  }
  return /@topfan|\bemojis? like\b|\bitalic\b|\bslang\b|^\s*[•*-]\s/imu.test(caption);
}
