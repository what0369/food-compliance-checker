/**
 * 查核期間一律以台灣時間（UTC+8）計算：前一年度 1 月 1 日至查詢當日。
 * 不使用瀏覽器或伺服器時區，避免跨年時（台灣 1/1 08:00 前）算錯年度。
 */
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function taipeiDate(now: Date = new Date()) {
  const shifted = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, iso };
}

export function checkPeriod(now: Date = new Date()) {
  const today = taipeiDate(now);
  const start = `${today.year - 1}-01-01`;
  return { start, end: today.iso, label: `${start} 至 ${today.iso}` };
}

/** 日期字串（YYYY-MM-DD 開頭）是否落在查核期間內。 */
export function inCheckPeriod(date: string, now: Date = new Date()) {
  const { start, end } = checkPeriod(now);
  const value = String(date || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= start && value <= end;
}

export function formatTaipeiTime(value?: string) {
  if (!value) return "未提供";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false });
}
