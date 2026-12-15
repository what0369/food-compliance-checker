import { readSource } from "./source-fetch.mjs";
import { recordsFromDocument } from "./update-local-announcements.mjs";

// 食藥署「新聞 API 服務」：回傳新聞標題、全文、附件與發布日期（JSON）。
// 說明頁：https://www.fda.gov.tw/TC/DataAction.aspx
export const FDA_NEWS_API = "https://www.fda.gov.tw/DataAction";
export const FDA_NEWS_GUIDE = "https://www.fda.gov.tw/TC/DataAction.aspx";
const KEYWORDS = ["回收", "下架", "不合格", "不符", "違規", "檢出", "超標", "邊境", "裁罰", "停售"];
const RISK = /回收|下架|不合格|不符|違規|檢出|超標|退運|銷毀|裁罰|處分|停售|停止販售|停止使用|異常|污染/;
const FOOD = /食品|食用|食材|飲料|油品|沙拉油|橄欖油|茶|米|麵|肉|蛋|乳|奶|魚|蝦|蔬|果|豆|醬|調味|香料|粉|糖|酒|點心|餅|嬰兒|膳食|營養|輸入|邊境|農藥|動物用藥|添加物|防腐劑|甜味劑|色素|黴菌|毒素|重金屬|李斯特|沙門|大腸桿菌|諾羅|食安/;
const NOT_FOOD = /藥品|醫療器材|化粧品|化妝品|管制藥品|疫苗/;

const pick = (row, names) => {
  const key = Object.keys(row || {}).find((candidate) => names.some((name) => candidate.includes(name)));
  return key ? String(row[key] ?? "").trim() : "";
};

const isoDate = (value) => {
  const match = String(value || "").match(/(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})/);
  return match ? `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}` : "";
};

const fdaDate = (iso) => iso.replaceAll("-", "/");

export function isFoodRiskNews(title, content) {
  const text = `${title}\n${content}`;
  if (!RISK.test(title) && !RISK.test(content.slice(0, 400))) return false;
  if (NOT_FOOD.test(title) && !FOOD.test(title)) return false;
  return FOOD.test(text);
}

/** 將一則食藥署新聞轉為可比對紀錄；業者、商品、批號從全文抽取，抽不到時不猜測。 */
export function fdaNewsRecords(row) {
  const title = pick(row, ["標題"]);
  const content = pick(row, ["內容"]).replace(/\s+/g, " ");
  const date = isoDate(pick(row, ["發布日期", "日期"]));
  const attachments = pick(row, ["附檔連結", "附件"]).split(/[,，\s]+/).filter((url) => /^https?:\/\//.test(url));
  const url = `${FDA_NEWS_API}?keyword=${encodeURIComponent(title)}`;
  const records = recordsFromDocument(content, {
    title, date, authority: "衛生福利部食品藥物管理署", city: "全國", sourceLayer: "食藥署新聞與回收公告", url, attachmentUrl: attachments.join("｜"),
  });
  const lots = extractLots(content);
  return (records.length ? records : [{ product: title, company: "", reason: content.slice(0, 900), action: "", attachmentUrl: attachments.join("｜") }])
    .map((record) => ({
      ...record,
      kind: "食藥署回收／食安公告",
      authority: "衛生福利部食品藥物管理署",
      date,
      url,
      media: title,
      layer: "central",
      channel: "食藥署新聞 API",
      sourceId: "fda-news",
      lots,
      matchable: true,
    }));
}

export function extractLots(text) {
  const found = new Set();
  for (const match of String(text || "").normalize("NFKC").matchAll(/(?:批號|批次|Lot\s*(?:No\.?)?)\s*[:：為是]?\s*([A-Za-z0-9][A-Za-z0-9\-_/.]{2,30})/gi)) found.add(match[1].replace(/[.。,，]$/, ""));
  for (const match of String(text || "").normalize("NFKC").matchAll(/(?:有效日期|有效期限|保存期限)\s*[:：為是]?\s*(\d{2,4}[./\-年]\d{1,2}[./\-月]\d{1,2})/g)) found.add(`EXP${match[1]}`);
  return [...found];
}

/** 以多個事件關鍵字查詢新聞 API；每個關鍵字獨立，部分失敗不影響其他。 */
export async function collectFdaNews(period, read = (url) => readSource(url, { timeout: 45_000, attempts: 3 })) {
  const results = await Promise.allSettled(KEYWORDS.map(async (keyword) => {
    const url = `${FDA_NEWS_API}?keyword=${encodeURIComponent(keyword)}&startdate=${fdaDate(period.start)}&enddate=${fdaDate(period.end)}`;
    const payload = JSON.parse(await read(url));
    if (!Array.isArray(payload)) throw Object.assign(new Error("新聞 API 未回傳陣列"), { code: "parse" });
    return payload;
  }));
  const rows = new Map();
  for (const result of results) if (result.status === "fulfilled") for (const row of result.value) rows.set(`${pick(row, ["標題"])}|${pick(row, ["發布日期"])}`, row);
  const failures = results.flatMap((result, index) => result.status === "rejected" ? [{ keyword: KEYWORDS[index], error: result.reason }] : []);
  if (failures.length === KEYWORDS.length) throw failures[0].error;
  const inPeriod = [...rows.values()].filter((row) => {
    const date = isoDate(pick(row, ["發布日期"]));
    return date >= period.start && date <= period.end && isFoodRiskNews(pick(row, ["標題"]), pick(row, ["內容"]));
  });
  const dates = [...rows.values()].map((row) => isoDate(pick(row, ["發布日期"]))).filter(Boolean).sort();
  return {
    records: inPeriod.flatMap(fdaNewsRecords),
    failures: failures.map((item) => ({ url: `${FDA_NEWS_API}?keyword=${item.keyword}`, label: String(item.error?.message || item.error).slice(0, 80) })),
    coverage: dates.length ? { from: dates[0], to: dates.at(-1) } : null,
    newsCount: inPeriod.length,
  };
}
