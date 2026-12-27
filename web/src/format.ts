const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat();

export const num = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n >= 10_000 ? compact.format(n) : whole.format(Math.round(n)));

/** Token counts, always short: "505K", "2.1K", "840". */
export const tokenCount = (n: number) => compact.format(n);

/** US dollars to the cent; a real but tiny amount reads "<$0.01" instead of "$0.00". */
export const usd = (n: number) => (n > 0 && n < 0.005 ? "<$0.01" : `$${n.toFixed(2)}`);

/** An amount in the currency the platform reported it in; US dollars when it named none. Small real amounts keep their cents. */
export function money(n: number, currency?: string | null) {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "USD", currencyDisplay: "narrowSymbol" }).format(n);
  } catch {
    return usd(n);
  }
}

/** A day from the server ("2026-12-24") as "Dec 24", read as that calendar day whatever the time zone. */
export const shortDay = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export const pct = (x: number | null | undefined) => (x === null || x === undefined ? null : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(0)}%`);

export function duration(sec: number | null) {
  if (sec === null) return "—";
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function bytes(n: number | null) {
  if (n === null) return "—";
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function when(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The same without the weekday, for a button. */
export const whenShort = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** When something that failed is tried again. The job runs every 5 minutes, so the time is never exact. */
export const tryingAgain = (iso: string) => {
  const at = new Date(iso);
  if (at.getTime() < Date.now() + 60_000) return "Trying again within a few minutes.";
  return `Trying again around ${at.toDateString() === new Date().toDateString() ? at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : whenShort(iso)}.`;
};

export function ago(iso: string | null) {
  if (!iso) return "never";
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** Value for <input type="datetime-local"> in local time. */
export function toLocalInput(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
