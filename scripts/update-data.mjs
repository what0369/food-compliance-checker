import { readFile, writeFile } from "node:fs/promises";
import { dataFile } from "./lib/paths.mjs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { updateLocalOfficial } from "./update-local-data.mjs";
import { applyNewsCorrections, loadNewsCorrections, restoreNewsOriginal } from "./news-corrections.mjs";
import { collectFdaNews, extractLots, FDA_NEWS_GUIDE } from "./update-fda-news.mjs";
import { updateFdaTesting, TESTING_BASE } from "./update-fda-testing.mjs";
import { failureInfo } from "./source-fetch.mjs";
import { taipeiPeriod } from "./lib/period.mjs";
import { canonicalUrl, groupNewsEvents, newsKey } from "./lib/news-events.mjs";
import { writeManifest } from "./manifest.mjs";

const ADS_URL = "https://data.fda.gov.tw/data/opendata/22/json";
const IMPORTS_URL = "https://data.fda.gov.tw/data/opendata/52/json";
const ADS_PAGE = "https://data.gov.tw/dataset/6949";
const IMPORTS_PAGE = "https://data.gov.tw/dataset/6133";
const NEWS_FILE = dataFile("news.json");
const MANUAL_NEWS_FILE = dataFile("manual-news.json");
const OFFICIAL_FILE = dataFile("official.json");
const RISK_TERMS = ["違規", "裁罰", "誇大", "下架", "不合格", "回收", "處分", "遭罰", "開罰"];
const ARTICLE_PARSE_LIMIT = 60;
export const NEWS_PARSE_VERSION = 5;
const COMPANY_SUFFIX = "(?:股份有限公司|有限公司|企業社|商行|商號|油行|油廠|食品廠|工廠|合作社|農場|實業|企業|公司)";

const value = (row, key) => String(row[key] ?? "").trim();
const compact = (text) => String(text).toLowerCase().replace(/[\s　\p{P}\p{S}]/gu, "");
const decodeXml = (text) => text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const tag = (item, name) => decodeXml(item.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"))?.[1]?.trim() || "");
const decodeHtml = (text) => String(text || "")
  .replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;|&#34;/gi, '"').replace(/&#39;|&apos;/gi, "'")
  .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)));
const stripHtml = (html) => decodeHtml(String(html || "").replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const uniqueText = (items, limit = 12) => [...new Set(items.map((item) => String(item || "").replace(/\s+/g, " ").trim()).filter(Boolean))].slice(0, limit);

function jsonLdArticles(html) {
  const found = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
    if (types.some((type) => /(?:NewsArticle|Article|ReportageNewsArticle)/i.test(String(type || "")))) found.push(node);
    Object.values(node).forEach(visit);
  };
  for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(decodeHtml(match[1]).trim())); } catch { /* 部分網站的 JSON-LD 並非合法 JSON */ }
  }
  return found;
}

function metaContent(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["'][^>]*>`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`, "i"),
  ];
  return decodeHtml(patterns.map((pattern) => html.match(pattern)?.[1]).find(Boolean) || "").trim();
}

function articleTextFromHtml(html) {
  const articles = jsonLdArticles(html);
  const structuredBody = articles.map((item) => item.articleBody || item.description).find((item) => typeof item === "string" && item.length >= 80);
  if (structuredBody) return stripHtml(structuredBody);
  const articleHtml = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] || html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] || "";
  const paragraphs = [...(articleHtml || html).matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((match) => stripHtml(match[1])).filter((text) => text.length >= 20);
  const body = paragraphs.join(" ");
  return body.length >= 100 ? body : metaContent(html, "description") || metaContent(html, "og:description");
}

/** 取得新聞標題與發布日期（人工提交只有網址時使用）。 */
export function articleMeta(html) {
  const article = jsonLdArticles(html)[0] || {};
  const title = stripHtml(article.headline || metaContent(html, "og:title") || html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");
  const raw = article.datePublished || metaContent(html, "article:published_time") || metaContent(html, "pubdate") || metaContent(html, "publishdate") || metaContent(html, "date") || "";
  const parsed = raw ? new Date(raw) : null;
  const date = parsed && !Number.isNaN(parsed.getTime()) ? new Date(parsed.getTime() + 8 * 3_600_000).toISOString().slice(0, 10) : "";
  return { title: title.slice(0, 200), date };
}

function externalArticleUrl(html, fallback) {
  const normalized = html.replace(/\\u0026/g, "&").replace(/\\u003d/g, "=").replace(/\\\//g, "/");
  const candidates = [
    ...[...normalized.matchAll(/data-n-au=["'](https?:\/\/[^"']+)["']/gi)].map((match) => match[1]),
    ...[...normalized.matchAll(/<a[^>]+href=["'](https?:\/\/[^"']+)["']/gi)].map((match) => match[1]),
  ].map(decodeHtml).filter((url) => {
    try { const host = new URL(url).hostname; return !/(^|\.)(google|googleusercontent|gstatic|youtube)\./i.test(host); } catch { return false; }
  });
  return candidates[0] || fallback;
}

async function decodeGoogleNewsUrl(sourceUrl, signal) {
  const parsed = new URL(sourceUrl);
  const parts = parsed.pathname.split("/").filter(Boolean);
  const id = parts.at(-1);
  if (!id || !["articles", "read"].includes(parts.at(-2))) throw new Error("不是可解析的 Google 新聞網址");
  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.7",
  };
  const paramsResponse = await fetch(`https://news.google.com/rss/articles/${id}`, { headers, signal });
  if (!paramsResponse.ok) throw new Error(`Google 新聞解碼參數 HTTP ${paramsResponse.status}`);
  const paramsHtml = await paramsResponse.text();
  const signature = paramsHtml.match(/data-n-a-sg=["']([^"']+)["']/i)?.[1];
  const timestamp = paramsHtml.match(/data-n-a-ts=["']([^"']+)["']/i)?.[1];
  if (!signature || !timestamp) throw new Error("Google 新聞未提供解碼參數");
  const request = ["Fbv4je", `["garturlreq",[["X","X",["X","X"],null,null,1,1,"TW:zh-Hant",null,1,null,null,null,null,null,0,1],"X","X",1,[1,1,1],1,1,null,0,0,null,0],"${id}",${timestamp},"${signature}"]`];
  const response = await fetch("https://news.google.com/_/DotsSplashUi/data/batchexecute", {
    method: "POST", signal,
    headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "Origin": "https://news.google.com", "Referer": "https://news.google.com/" },
    body: `f.req=${encodeURIComponent(JSON.stringify([[request]]))}`,
  });
  if (!response.ok) throw new Error(`Google 新聞解碼 HTTP ${response.status}`);
  const payload = await response.text();
  for (const chunk of payload.split("\n\n")) {
    try {
      const rows = JSON.parse(chunk);
      for (const row of rows) {
        if ((row?.[0] === "wrb.fr" || row?.[0] === "w779db") && row?.[1] === "Fbv4je") {
          const decoded = JSON.parse(row[2])?.[1];
          if (/^https?:\/\//.test(decoded)) return decoded;
        }
      }
    } catch { /* 回應中混有長度標記，不是每段都是 JSON */ }
  }
  throw new Error("Google 新聞沒有回傳原始網址");
}

async function fetchArticle(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const originalUrl = /news\.google\.com$/i.test(new URL(url).hostname) ? await decodeGoogleNewsUrl(url, controller.signal) : url;
    let response = await fetch(originalUrl, { redirect: "follow", signal: controller.signal, headers: { "User-Agent": "Mozilla/5.0 (compatible; food-compliance-checker/1.0; +https://github.com/what0369/food-compliance-checker)", "Accept-Language": "zh-TW,zh;q=0.9" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    let html = await response.text();
    let articleUrl = response.url || originalUrl;
    if (/news\.google\.com$/i.test(new URL(articleUrl).hostname)) {
      const resolved = externalArticleUrl(html, "");
      if (!resolved) throw new Error("Google 新聞未提供可讀取的原始網址");
      response = await fetch(resolved, { redirect: "follow", signal: controller.signal, headers: { "User-Agent": "Mozilla/5.0 (compatible; food-compliance-checker/1.0)", "Accept-Language": "zh-TW,zh;q=0.9" } });
      if (!response.ok) throw new Error(`原文 HTTP ${response.status}`);
      html = await response.text(); articleUrl = response.url || resolved;
    }
    const text = articleTextFromHtml(html).slice(0, 60_000);
    const meta = articleMeta(html);
    if (text.length < 100) throw Object.assign(new Error("原文沒有可解析的內文"), { meta, articleUrl });
    return { articleUrl, text, meta };
  } finally { clearTimeout(timer); }
}

export function extractEntities(title, articleText) {
  const text = `${title}。${articleText}`.replace(/\s+/g, " ");
  const extractRoleCompanies = (labels, limit = 10) => uniqueText(
    [...text.matchAll(new RegExp(`(?:${labels.join("|")})(?:名稱)?(?:為|是|包括|包含)?[：:、，,\\s「『]*(.{1,28}?${COMPANY_SUFFIX})`, "g"))]
      .map((match) => match[1].replace(/^[為是「『（(、，,：:\s]+|[」』）)、，,。；;：:\s]+$/g, "")),
    limit,
  );
  const manufacturers = extractRoleCompanies(["受託製造商", "製造商", "製造業者", "製造廠", "生產商", "代工廠"]);
  const importers = extractRoleCompanies(["進口商", "輸入業者"]);
  const suppliers = extractRoleCompanies(["原料來源業者", "油品來源業者", "供應商", "來源業者"]);
  const retailers = extractRoleCompanies(["販售業者", "販售商", "銷售商", "通路商", "販售通路"]);
  const companies = uniqueText([
    ...manufacturers,
    ...importers,
    ...suppliers,
    ...retailers,
    ...[...text.matchAll(new RegExp(`(?:製造商|製造業者|進口商|供應商|來源業者|原料來源|油品來源|販售業者|業者|委製商|委託|出品)(?:為|是)?[：:、，,\\s「『]*(.{1,28}?${COMPANY_SUFFIX})`, "g"))].map((match) => match[1]),
    ...[...text.matchAll(new RegExp(`(?:^|[「『（(、，,；;。：:\\s])([\p{Script=Han}A-Za-z0-9．・&（）()\-]{2,20}${COMPANY_SUFFIX})`, "gu"))].map((match) => match[1]),
  ].map((item) => item.replace(/^[為是「『（(、，,：:\s]+|[」』）)、，,。；;：:\s]+$/g, "")), 15);
  const roleCompanyKeys = new Set([...manufacturers, ...importers, ...suppliers, ...retailers].map(compact));
  const otherCompanies = companies.filter((company) => !roleCompanyKeys.has(compact(company)));
  const labelledProducts = [...text.matchAll(/(?:產品名稱|商品名稱|不合格品項|下架品項|回收品項|抽驗品項|產品|商品|品名)[為是：:\s「『]*([^。；;，,]{2,45}?)(?=\s*(?:產品名稱|商品名稱|品牌名稱|品牌|牌名|製造商|進口商|業者)[為是：:]|[。；;，,]|$)/g)].map((match) => match[1]);
  const quotedProducts = [...text.matchAll(/[「『]([^」』]{2,35})[」』]/g)].filter((match) => {
    const nearby = text.slice(Math.max(0, (match.index || 0) - 100), (match.index || 0) + match[0].length + 100);
    return RISK_TERMS.some((term) => nearby.includes(term)) && !/衛生局|食藥署|政府|新聞|漏洞|毒素|健康/.test(match[1]);
  }).map((match) => match[1]);
  const sizedProducts = [...text.matchAll(/\b([A-Z][A-Za-z0-9&.'’()-]*(?:\s+[A-Za-z0-9&.'’()-]+){1,7}\s+\d+(?:\.\d+)?\s?(?:ml|l|g|kg))\b/gi)].map((match) => match[1]);
  const products = uniqueText([...labelledProducts, ...quotedProducts, ...sizedProducts].map((item) => item.replace(/^(?:名稱|品名)[為是：:\s]+/, "").replace(/(?:等|共\d+件|遭.*|被.*)$/g, "").replace(/^[「『\s]+|[」』\s]+$/g, "").trim()).filter((item) => item.length <= 45 && !/(?:全線停售|立即下架|未知|漏洞|累積毒素|保障.*健康)/.test(item) && !/^(?:共計|均已|是否|應|管理|規定|限量|回收|下架|調查|來源|食品添加物|登錄|業者|出現)/.test(item)), 15);
  const brands = uniqueText([...text.matchAll(/(?:品牌名稱|品牌|牌名)[為是：:\s「『]*([^。；;，,」』]{2,30}?)(?=\s*(?:產品名稱|商品名稱|產品|商品|品名|製造商|進口商|業者)[為是：:]|[。；;，,」』]|$)/g)].map((match) => match[1].replace(/^(?:名稱)[為是：:\s]+/, "").trim()), 10);
  const sentences = text.split(/(?<=[。！？!?；;])\s*/).map((item) => item.trim()).filter((item) => item.length >= 12 && item.length <= 260);
  const names = [...companies, ...products, ...brands];
  const evidence = uniqueText(sentences.filter((sentence) => RISK_TERMS.some((term) => sentence.includes(term)) && (names.length === 0 || names.some((name) => sentence.includes(name)))).map((sentence) => sentence.slice(0, 220)), 3);
  return { products, brands, companies, manufacturers, importers, suppliers, retailers, otherCompanies, evidence };
}

export async function enrichNewsItem(item, fetcher = fetchArticle) {
  try {
    const { articleUrl, text, meta } = await fetcher(item.url);
    const filled = { ...item, title: item.title || meta?.title || "", date: item.date || meta?.date || "", ...(item.date || meta?.date ? {} : { dateUnknown: true }) };
    const entities = extractEntities(filled.title, text);
    const { parseMessage: _oldMessage, ...cleanItem } = filled;
    return { ...cleanItem, articleUrl, parseStatus: "parsed", parseVersion: NEWS_PARSE_VERSION, parsedAt: new Date().toISOString(), ...entities };
  } catch (error) {
    const meta = error?.meta || {};
    const filled = { ...item, title: item.title || meta.title || "", date: item.date || meta.date || "" };
    const entities = extractEntities(filled.title, "");
    return { ...filled, ...(error?.articleUrl ? { articleUrl: error.articleUrl } : {}), parseStatus: "titleOnly", parseVersion: NEWS_PARSE_VERSION, parsedAt: new Date().toISOString(), parseMessage: error instanceof Error ? error.message.slice(0, 160) : "無法解析新聞內文", ...entities };
  }
}

async function mapConcurrent(items, concurrency, mapper) {
  const results = new Array(items.length); let cursor = 0;
  async function worker() { while (cursor < items.length) { const index = cursor++; results[index] = await mapper(items[index], index); } }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function parseDate(input) {
  const normalized = String(input || "").replace(/\s+/g, " ").trim();
  const parsed = new Date(normalized);
  if (!Number.isNaN(parsed.getTime())) return parsed;
  const ymd = normalized.match(/(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})/);
  if (ymd) return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
  const mdy = normalized.match(/^(\d{1,2})\s+(\d{1,2})\s+(\d{4})/);
  return mdy ? new Date(Number(mdy[3]), Number(mdy[1]) - 1, Number(mdy[2])) : null;
}
const isoDate = (input) => parseDate(input)?.toISOString().slice(0, 10) || String(input || "");

async function firstZipFile(buffer) {
  const bytes = new Uint8Array(buffer); const view = new DataView(buffer); let eocd = -1;
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65_557); offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) throw new Error("找不到 ZIP 目錄");
  const central = view.getUint32(eocd + 16, true);
  const method = view.getUint16(central + 10, true);
  const size = view.getUint32(central + 20, true);
  const local = view.getUint32(central + 42, true);
  const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
  const compressed = bytes.slice(start, start + size);
  if (method === 0) return compressed;
  if (method !== 8) throw new Error("不支援的 ZIP 格式");
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function fetchRows(url, zipped = false) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000), headers: { "User-Agent": "food-compliance-checker/2.0" } });
  if (!response.ok) throw Object.assign(new Error(`${url} 回應 ${response.status}`), { code: [404, 410].includes(response.status) ? "missing" : undefined });
  if (!zipped) return response.json();
  return JSON.parse(new TextDecoder().decode(await firstZipFile(await response.arrayBuffer())));
}

async function withRetry(task, attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try { return await task(); } catch (error) {
      lastError = error;
      if (!["timeout", "network"].includes(failureInfo(error).code)) break;
      await new Promise((resolve) => setTimeout(resolve, 2_000 * (attempt + 1)));
    }
  }
  throw lastError;
}

const pickAny = (row, patterns) => {
  const key = Object.keys(row).find((candidate) => patterns.some((pattern) => pattern.test(candidate)));
  return key ? value(row, key) : "";
};

function rowsCoverage(rows, dateOf) {
  const dates = rows.map((row) => isoDate(dateOf(row))).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= "2000-01-01").sort(); // 排除無效日期（例如民國 0 年）
  return dates.length ? { from: dates[0], to: dates.at(-1) } : null;
}

export const OFFICIAL_SOURCES = {
  ads: { name: "食藥署違規食品廣告", url: ADS_PAGE },
  imports: { name: "食藥署邊境查驗不合格（輸入食品）", url: IMPORTS_PAGE },
  recalls: { name: "食藥署新聞：回收、下架與食安公告", url: FDA_NEWS_GUIDE },
  testing: { name: "食藥署食品查核及檢驗資訊平台（不合格／加強管理）", url: TESTING_BASE },
};

/** 中央官方三個來源各自獨立更新；失敗者保留上次成功資料與原擷取時間。 */
export async function updateOfficial(now, period, loaders = {}) {
  const previous = JSON.parse(await readFile(OFFICIAL_FILE, "utf8").catch(() => "{}"));
  const inRange = (raw) => { const date = isoDate(raw); return date >= period.start && date <= period.end; };
  const jobs = {
    ads: loaders.ads || (async () => {
      const rows = await withRetry(() => fetchRows(ADS_URL, true));
      const dateOf = (row) => value(row, "處分日期") || value(row, "刊播日期");
      return {
        coverage: rowsCoverage(rows, dateOf),
        records: rows.filter((row) => inRange(dateOf(row))).map((row) => ({
          kind: "違規食品廣告", product: value(row, "違規產品名稱"), company: value(row, "違規廠商名稱或負責人"), date: isoDate(dateOf(row)), authority: value(row, "處分機關"), reason: value(row, "處分法條"), media: [value(row, "刊播媒體類別"), value(row, "刊播媒體")].filter(Boolean).join("／"), action: value(row, "查處情形"), url: ADS_PAGE, layer: "central", channel: "食藥署開放資料", sourceId: "ads",
        })),
      };
    }),
    imports: loaders.imports || (async () => {
      const rows = await withRetry(() => fetchRows(IMPORTS_URL));
      const dateOf = (row) => value(row, "發布日期");
      return {
        coverage: rowsCoverage(rows, dateOf),
        records: rows.filter((row) => inRange(dateOf(row))).map((row) => {
          const product = value(row, "主旨");
          const reason = value(row, "不合格原因暨檢出量詳細說明") || value(row, "原因");
          const lotField = pickAny(row, [/批號/, /批次/, /有效日期/, /製造日期/]);
          return {
            kind: "邊境查驗不合格", product, importItem: pickAny(row, [/貨品名稱/, /品名/]) || product, company: value(row, "進口商名稱"), date: isoDate(dateOf(row)), authority: "衛生福利部食品藥物管理署", reason,
            manufacturer: value(row, "製造廠或出口商名稱"), brand: value(row, "牌名"), origin: pickAny(row, [/產地/, /生產國/, /國別/]), action: value(row, "處置情形"),
            lots: [...new Set([...(lotField ? [lotField] : []), ...extractLots(`${product} ${reason}`)])],
            url: IMPORTS_PAGE, layer: "central", channel: "食藥署開放資料", sourceId: "imports",
          };
        }),
      };
    }),
    recalls: loaders.recalls || (() => collectFdaNews(period)),
    testing: loaders.testing || (() => updateFdaTesting(period, now)),
  };
  const previousStatus = new Map((previous.sources || []).map((source) => [source.id, source]));
  const output = { updatedAt: now.toISOString(), periodStart: period.start, periodEnd: period.end, sources: [] };
  await Promise.all(Object.entries(jobs).map(async ([id, job]) => {
    const before = previousStatus.get(`central-${id}`);
    try {
      const result = await job();
      output[id] = result.records;
      const partial = result.failures?.length;
      const coverageNote = result.note || (result.coverage ? `官方資料涵蓋 ${result.coverage.from} 至 ${result.coverage.to}` : "");
      output.sources.push({ id: `central-${id}`, name: OFFICIAL_SOURCES[id].name, group: "central", channel: "直接收錄", url: OFFICIAL_SOURCES[id].url, ok: !partial, status: partial ? "部分內容取得失敗" : result.backfilling ? "已連線（回補中）" : "已連線", recordCount: result.records.length, lastSuccessAt: now.toISOString(), coverage: result.coverage ? { ...result.coverage, note: coverageNote } : before?.coverage, message: partial ? `${partial} 個查詢失敗，下次更新重試` : undefined, failures: result.failures });
    } catch (error) {
      const kept = (previous[id] || []).filter((item) => inRange(item.date)).map((item) => ({ ...item, retainedFromPrevious: true, lastRetrievedAt: item.lastRetrievedAt || before?.lastSuccessAt || previous.updatedAt || null }));
      output[id] = kept;
      output.sources.push({ id: `central-${id}`, name: OFFICIAL_SOURCES[id].name, group: "central", channel: "直接收錄", url: OFFICIAL_SOURCES[id].url, ok: false, status: "本次更新失敗", recordCount: kept.length, lastSuccessAt: before?.lastSuccessAt || previous.updatedAt || null, coverage: before?.coverage, message: `${failureInfo(error).label}；保留上次成功資料 ${kept.length} 筆（原擷取時間保留），未取得資料仍待確認` });
    }
  }));
  output.sources.sort((a, b) => Object.keys(jobs).indexOf(a.id.slice(8)) - Object.keys(jobs).indexOf(b.id.slice(8)));
  output.adsAvailable = output.sources.find((source) => source.id === "central-ads")?.ok ?? false;
  output.importsAvailable = output.sources.find((source) => source.id === "central-imports")?.ok ?? false;
  output.recallsAvailable = output.sources.find((source) => source.id === "central-recalls")?.ok ?? false;
  output.testingAvailable = output.sources.find((source) => source.id === "central-testing")?.ok ?? false;
  await writeFile(OFFICIAL_FILE, JSON.stringify(output));
  return output;
}

async function fetchNews(query, since) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;
  const response = await fetch(url, { headers: { "User-Agent": "food-compliance-checker/1.0" }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`新聞來源回應 ${response.status}`);
  const xml = await response.text();
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].flatMap((match) => {
    const date = new Date(tag(match[1], "pubDate")); const title = tag(match[1], "title");
    if (Number.isNaN(date.getTime()) || date < since || !RISK_TERMS.some((term) => compact(title).includes(compact(term)))) return [];
    const taipeiDate = new Date(date.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
    return [{ title, url: canonicalUrl(tag(match[1], "link")), date: taipeiDate, source: tag(match[1], "source") || "Google 新聞" }];
  });
}

export const NEWS_QUERIES = ["食品 違規", "食品 裁罰", "食品 誇大廣告", "食品 不合格", "食品 回收", "食品 下架", "食安 檢出", "邊境 不合格 食品"];

export async function updateNews(now, since, fetcher = fetchNews, enrich = enrichNewsItem) {
  const previous = JSON.parse(await readFile(NEWS_FILE, "utf8").catch(() => '{"items":[]}'));
  const previousItems = (previous.items || []).map(restoreNewsOriginal);
  const settled = await Promise.allSettled(NEWS_QUERIES.map((query) => fetcher(query, since)));
  const failedQueries = settled.filter((result) => result.status === "rejected").length;
  const fresh = settled.flatMap((result) => result.status === "fulfilled" ? result.value : []);
  // 以網址為主鍵；舊資料（含解析結果）優先保留，新查到的同網址不覆蓋已解析內容。
  const oldByUrl = new Map(previousItems.flatMap((item) => [[canonicalUrl(item.url), item], [newsKey(item), item]]));
  const sinceIso = since.toISOString().slice(0, 10);
  const merged = [...fresh, ...previousItems].filter((item) => item.date >= sinceIso)
    .map((item) => ({ ...item, ...(oldByUrl.get(canonicalUrl(item.url)) || {}) }));
  const byUrl = [...new Map(merged.map((item) => [canonicalUrl(item.url), item])).values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 2500);
  const candidates = byUrl.filter((item) => item.parseStatus !== "parsed" || item.parseVersion !== NEWS_PARSE_VERSION).slice(0, ARTICLE_PARSE_LIMIT);
  const enriched = await mapConcurrent(candidates, 4, (item) => enrich(item));
  const enrichedByUrl = new Map(enriched.map((item) => [canonicalUrl(item.url), { ...item, articleUrl: item.articleUrl ? canonicalUrl(item.articleUrl) : item.articleUrl }]));
  const parsedItems = byUrl.map((item) => enrichedByUrl.get(canonicalUrl(item.url)) || item);
  const corrected = applyNewsCorrections(parsedItems, await loadNewsCorrections());
  const items = groupNewsEvents(corrected);
  const parsedCount = items.filter((item) => item.parseStatus === "parsed").length;
  const eventCount = new Set(items.map((item) => item.eventId)).size;
  const allFailed = failedQueries === NEWS_QUERIES.length;
  const status = allFailed ? "本次更新失敗" : failedQueries ? "部分內容取得失敗" : "已連線";
  const lastSuccessAt = allFailed ? previous.lastSuccessAt || previous.updatedAt || null : now.toISOString();
  await writeFile(NEWS_FILE, JSON.stringify({ updatedAt: now.toISOString(), lastSuccessAt, available: !allFailed, status, failedQueries, queries: NEWS_QUERIES, parsedCount, titleOnlyCount: items.length - parsedCount, eventCount, items }));
  return { status, items };
}

export async function updateManualNews(now = new Date()) {
  const previous = JSON.parse(await readFile(MANUAL_NEWS_FILE, "utf8").catch(() => '{"items":[]}'));
  const baseItems = (previous.items || []).map(restoreNewsOriginal);
  const candidates = baseItems.filter((item) => item.parseStatus !== "parsed" || item.parseVersion !== NEWS_PARSE_VERSION).slice(0, ARTICLE_PARSE_LIMIT);
  const enriched = await mapConcurrent(candidates, 4, (item) => enrichNewsItem(item));
  const enrichedByUrl = new Map(enriched.map((item) => [item.url, item]));
  const parsedItems = baseItems.map((item) => enrichedByUrl.get(item.url) || item);
  const items = applyNewsCorrections(parsedItems, await loadNewsCorrections());
  const parsedCount = items.filter((item) => item.parseStatus === "parsed").length;
  await writeFile(MANUAL_NEWS_FILE, JSON.stringify({ updatedAt: now.toISOString(), parsedCount, titleOnlyCount: items.length - parsedCount, items }, null, 2) + "\n");
}

export async function updateAllData(now = new Date()) {
  // 年度制（台灣時間）：前一年度 1 月 1 日至查詢當日；例如 2026 年為 2025-01-01 至今。
  const period = taipeiPeriod(now);
  const tasks = { official: () => updateOfficial(now, period), news: () => updateNews(now, period.since), manual: () => updateManualNews(now), local: () => updateLocalOfficial(now) };
  const results = await Promise.allSettled(Object.values(tasks).map((task) => task()));
  const failed = Object.keys(tasks).filter((_, index) => results[index].status === "rejected");
  results.forEach((result, index) => { if (result.status === "rejected") console.error(`來源群組 ${Object.keys(tasks)[index]} 失敗（保留上次資料）：`, result.reason); });
  const manifest = await writeManifest(now, period, failed);
  console.log(`完成：${manifest.sources.filter((item) => item.ok).length}/${manifest.sources.length} 個來源成功；資料時間 ${now.toISOString()}`);
  return manifest;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await updateAllData();
