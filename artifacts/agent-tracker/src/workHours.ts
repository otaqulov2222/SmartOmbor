/** Toshkent UTC+5 — default ofis: 06:00–18:00, Dushanba dam (Se–Ya ish). */
export interface ServerWorkHours {
  start: string; // HH:MM
  end: string;   // HH:MM
  offDays: number[]; // 0=Ya, 1=Du, ..., 6=Sh
  tz: string;
}

export const DEFAULT_WORK_HOURS: ServerWorkHours = {
  start: "06:00",
  end: "18:00",
  offDays: [1],
  tz: "Asia/Tashkent",
};

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function parseHm(hm: string): number {
  const [h, m] = String(hm || "0:0").split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

export function isWithinWorkHours(
  now = new Date(),
  hours: ServerWorkHours = DEFAULT_WORK_HOURS,
): boolean {
  const tz = hours.tz || "Asia/Tashkent";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    weekday: "short",
  }).formatToParts(now);

  const wdStr = parts.find((p) => p.type === "weekday")?.value ?? "";
  const wdNum = WEEKDAY_MAP[wdStr];
  if (wdNum !== undefined && hours.offDays.includes(wdNum)) return false;

  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const mins = hour * 60 + minute;
  const start = parseHm(hours.start);
  const end = parseHm(hours.end);
  if (end <= start) {
    return mins >= start || mins < end;
  }
  return mins >= start && mins < end;
}

const DAY_NAMES = ["Yakshanba", "Dushanba", "Seshanba", "Chorshanba", "Payshanba", "Juma", "Shanba"];

export function workHoursLabel(hours: ServerWorkHours = DEFAULT_WORK_HOURS): string {
  const off = hours.offDays.map((d) => DAY_NAMES[d] || "").filter(Boolean).join(", ");
  return `Ish soati: ${hours.start}–${hours.end} (Toshkent)${off ? `, ${off} dam` : ""}`;
}
