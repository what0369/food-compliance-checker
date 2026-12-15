// 查核期間一律以台灣時間（UTC+8）計算：前一年度 1 月 1 日至查詢當日。
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function taipeiToday(now = new Date()) {
  const shifted = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  return { year: shifted.getUTCFullYear(), iso: shifted.toISOString().slice(0, 10) };
}

/**
 * since / until 皆為「日期字串的 UTC 午夜」語意，與資料內 YYYY-MM-DD 解析後的 Date 直接比較。
 * until 取台灣當日 23:59:59，避免台灣清晨（UTC 仍是前一日）漏掉當日資料。
 */
export function taipeiPeriod(now = new Date()) {
  const today = taipeiToday(now);
  const start = `${today.year - 1}-01-01`;
  return {
    start,
    end: today.iso,
    since: new Date(`${start}T00:00:00Z`),
    until: new Date(`${today.iso}T23:59:59.999Z`),
  };
}

export function inPeriodDate(date, period) {
  const value = String(date || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= period.start && value <= period.end;
}
