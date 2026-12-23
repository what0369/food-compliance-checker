/**
 * 食藥署「食品查核及檢驗資訊平台」（衛生局檢驗結果資訊）
 * https://www.fda.gov.tw/Testing/index.aspx
 *
 * 平台沒有開放資料下載，也無法依結果篩選，只能逐頁讀取查詢結果（每頁 10 筆）。
 * - 依月份分段查詢（dateS／dateE），每段結果穩定，不會因平台新增資料造成頁碼錯位。
 * - 每天先讀各月份第 1 頁取得筆數；筆數沒變且已讀完的月份略過，有變動的月份重新讀取。
 * - 每次更新有頁數上限（TESTING_PAGE_BUDGET），未讀完的月份下次接續（回補）。
 * - 只保存不合格、列為加強管理或有裁罰的案件；合格案件只計數。
 */
import { readFile, writeFile } from "node:fs/promises";
import { readSource, failureInfo } from "./source-fetch.mjs";
import { dataFile } from "./lib/paths.mjs";

export const TESTING_BASE = "https://www.fda.gov.tw/Testing/index.aspx";
const STATE_FILE = dataFile("fda-testing.json");
// 解析版本：解析方式修正後，舊進度作廢、重新回補。
export const TESTING_PARSE_VERSION = 2;
const PAGE_SIZE = 10;

const decode = (value) => String(value ?? "")
  .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&lt;/gi, "<").replace(/&gt;/gi, ">");
const cellText = (html) => decode(String(html).replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

export function parseTestingPage(html) {
  const total = Number(String(html).match(/共有\s*(?:<[^>]+>\s*)*([\d,]+)\s*(?:<[^>]+>\s*)*筆/)?.[1]?.replace(/,/g, "") ?? NaN);
  const table = String(html).match(/<table[^>]*class=["'][^"']*rwd-table[^"']*["'][\s\S]*?<\/table>/i)?.[0] || "";
  const rows = [];
  // 平台的 HTML 每列只有開頭 <tr>、沒有結尾 </tr>，所以以 <tr> 切段，不依賴結尾標籤。
  const body = table.replace(/<thead[\s\S]*?<\/thead>/i, "");
  for (const segment of body.split(/<tr\b[^>]*>/i).slice(1)) {
    const cells = [...segment.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((match) => cellText(match[1]));
    if (cells.length !== 10) continue;
    const [index, name, address, product, date, item, result, law, fine, note] = cells;
    rows.push({ index, name, address, product, date, item, result, law, fine, note });
  }
  return { total, rows };
}

export function rocToIso(value) {
  const match = String(value).match(/(\d{2,3})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})/);
  return match ? `${Number(match[1]) + 1911}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}` : "";
}

const COMPANY = /(股份有限公司|有限公司|公司|企業社|商行|商號|工廠|合作社)/;
const CITY = /^(臺北市|台北市|新北市|桃園市|臺中市|台中市|臺南市|台南市|高雄市|基隆市|新竹市|嘉義市|新竹縣|苗栗縣|彰化縣|南投縣|雲林縣|嘉義縣|屏東縣|宜蘭縣|花蓮縣|臺東縣|台東縣|澎湖縣|金門縣|連江縣)/;

/** 「業者(市招)」：括號內若是公司名而外面不是，代表寫法相反（例如「阿潭ㄟ店中園店(綠旺有限公司)」）。 */
export function splitOwner(name) {
  const match = String(name).match(/^(.*?)[（(]([^()（）]+)[)）]\s*$/);
  if (!match) return { company: String(name).trim(), brand: "" };
  const outer = match[1].trim(); const inner = match[2].trim();
  if (COMPANY.test(inner) && !COMPANY.test(outer)) return { company: inner, brand: outer };
  return { company: outer, brand: inner };
}

/** 不合格、列為加強管理、有裁罰，或初抽不合格（複抽合格）的案件才收錄。 */
export function isNoteworthy(row) {
  const extra = `${row.law} ${row.fine} ${row.note}`;
  if (row.result && row.result !== "合格" && row.result !== "-") return true;
  return /不合格|不符|裁罰|罰鍰|加強管理|限期改正|移送/.test(extra);
}

export function testingQueryUrl(params) {
  const search = new URLSearchParams({ dateS: params.dateS || "", dateE: params.dateE || "", OwnerName: params.OwnerName || "", productname: params.productname || "", keyword: params.keyword || "" });
  if (params.idx) search.set("idx", String(params.idx));
  return `${TESTING_BASE}?${search}`;
}

export function testingRecord(row) {
  const date = rocToIso(row.date);
  const { company, brand } = splitOwner(row.name);
  const city = (row.address.match(CITY)?.[1] || "").replace(/^台/, "臺");
  const slash = date.replaceAll("-", "/");
  const result = String(row.result || "").trim();
  const item = row.item || "稽查／檢驗";
  // 平台結果欄常為「-」（實際判定寫在備註），此時只寫檢驗項目，不顯示「：-」。
  const reason = [/^[-－—]*$/.test(result) ? item : `${item}：${result}`, row.law ? `違反 ${row.law}` : ""].filter(Boolean).join("；");
  const action = [row.note, row.fine && row.fine !== "-" ? `裁罰金額 ${row.fine}` : ""].filter(Boolean).join("；");
  return {
    kind: "食藥署食品查核及檢驗平台",
    product: row.product && row.product !== "—" ? row.product : row.item,
    company, brand, date, city,
    authority: city ? `${city}政府衛生局` : "地方衛生局",
    reason, action,
    address: row.address,
    // 證據連結：以業者、產品與稽查日期查詢平台，可重現這筆結果。
    url: testingQueryUrl({ dateS: slash, dateE: slash, OwnerName: row.name, productname: row.product && row.product !== "—" ? row.product : "" }),
    layer: "central", channel: "食藥署查核及檢驗平台", sourceId: "testing", matchable: true,
  };
}

export function monthsBetween(start, end) {
  const months = [];
  let [year, month] = start.slice(0, 7).split("-").map(Number);
  const [endYear, endMonth] = end.slice(0, 7).split("-").map(Number);
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(`${year}-${String(month).padStart(2, "0")}`);
    month += 1; if (month > 12) { month = 1; year += 1; }
  }
  return months;
}

function monthRange(month, period) {
  const [year, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  // 用整個月份作為查詢範圍（當月也是），範圍才穩定，不會每天變動而被迫重讀。
  return { dateS: `${month}-01`.replaceAll("-", "/"), dateE: `${month}-${String(last).padStart(2, "0")}`.replaceAll("-", "/") };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 依頁數上限更新。read(url) 回傳 HTML；state 為上次保存的進度。
 * 回傳 { records, months, pagesRead, complete, failures }。
 */
export async function crawlTesting(period, state, { read = (url) => readSource(url, { timeout: 30_000, attempts: 3 }), budget = 300, delay = 300, now = new Date(), pageSize = PAGE_SIZE } = {}) {
  const months = { ...(state.months || {}) };
  const failures = [];
  let pagesRead = 0;
  const monthList = monthsBetween(period.start, period.end).reverse(); // 新的月份優先
  for (const month of monthList) {
    if (pagesRead >= budget) break;
    const range = monthRange(month, period);
    const current = months[month] || {};
    let first;
    try { first = parseTestingPage(await read(testingQueryUrl(range))); pagesRead += 1; await wait(delay); }
    catch (error) { failures.push({ url: testingQueryUrl(range), ...failureInfo(error) }); continue; }
    if (!Number.isFinite(first.total)) { failures.push({ url: testingQueryUrl(range), code: "parse", label: "資料格式無法解析" }); continue; }
    const pages = Math.ceil(first.total / pageSize);
    // 筆數沒變且已讀完：略過。筆數改變：重新讀取（舊結果保留到新結果讀完）。
    if (current.complete && current.count === first.total && current.range === `${range.dateS}-${range.dateE}`) { months[month] = { ...current, checkedAt: now.toISOString() }; continue; }
    const restart = current.count !== first.total || current.range !== `${range.dateS}-${range.dateE}` || current.complete;
    const progress = restart ? { nextIdx: 1, partial: first.rows.filter(isNoteworthy).map(testingRecord), scanned: first.rows.length } : { nextIdx: current.nextIdx || 1, partial: current.partial || [], scanned: current.scanned || 0 };
    let idx = progress.nextIdx;
    let failed = false;
    while (idx < pages && pagesRead < budget) {
      try {
        const page = parseTestingPage(await read(testingQueryUrl({ ...range, idx })));
        pagesRead += 1;
        progress.partial.push(...page.rows.filter(isNoteworthy).map(testingRecord));
        progress.scanned += page.rows.length;
        idx += 1;
        await wait(delay);
      } catch (error) { failures.push({ url: testingQueryUrl({ ...range, idx }), ...failureInfo(error) }); failed = true; break; }
    }
    const complete = idx >= pages && !failed;
    months[month] = complete
      ? { count: first.total, range: `${range.dateS}-${range.dateE}`, complete: true, scanned: progress.scanned, records: progress.partial, fetchedAt: now.toISOString(), checkedAt: now.toISOString() }
      : { ...current, count: first.total, range: `${range.dateS}-${range.dateE}`, complete: false, nextIdx: idx, partial: progress.partial, scanned: progress.scanned, records: current.records || [], checkedAt: now.toISOString() };
  }
  for (const month of Object.keys(months)) if (!monthList.includes(month)) delete months[month]; // 超出查核期間
  // 平台同一筆抽驗有時重複列出兩列，內容完全相同者只保留一筆。
  const seen = new Set();
  const records = monthList.flatMap((month) => months[month]?.records || [])
    // 已讀完的月份沿用舊紀錄，這裡把舊格式的「：-」一併整理。
    .map((record) => ({ ...record, reason: String(record.reason || "").replace(/：[-－—]+(?=；|$)/g, "") }))
    .filter((record) => {
    const key = JSON.stringify(record);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const doneMonths = monthList.filter((month) => months[month]?.complete).length;
  return { records, months, pagesRead, failures, doneMonths, totalMonths: monthList.length };
}

export async function updateFdaTesting(period, now = new Date(), options = {}) {
  const saved = JSON.parse(await readFile(STATE_FILE, "utf8").catch(() => "{}"));
  const state = saved.version === TESTING_PARSE_VERSION ? saved : {};
  const budget = Number(options.budget ?? process.env.TESTING_PAGE_BUDGET ?? 300);
  const result = await crawlTesting(period, state, { ...options, budget, now });
  const scanned = Object.values(result.months).reduce((sum, month) => sum + (month.scanned || 0), 0);
  await writeFile(STATE_FILE, JSON.stringify({ version: TESTING_PARSE_VERSION, updatedAt: now.toISOString(), period, months: result.months }));
  const coveredMonths = Object.entries(result.months).filter(([, month]) => month.complete).map(([month]) => month).sort();
  const backfilling = result.doneMonths < result.totalMonths;
  return {
    records: result.records,
    failures: result.failures,
    coverage: coveredMonths.length ? { from: `${coveredMonths[0]}-01`, to: period.end } : null,
    note: `${backfilling ? `回補中：已讀完 ${result.doneMonths}/${result.totalMonths} 個月` : `已讀完查核期間 ${result.totalMonths} 個月`}，共檢視 ${scanned.toLocaleString()} 筆抽驗結果，收錄不合格／加強管理 ${result.records.length} 筆；本次讀取 ${result.pagesRead} 頁`,
    backfilling,
  };
}
