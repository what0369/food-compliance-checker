import { extractPdfItems, extractPdfText, tableFromPdfItems } from "./update-local-announcements.mjs";
const LIST_URL = "https://www.fda.gov.tw/tc/csmNews.aspx";
const SOURCE_URL = "https://www.fda.gov.tw/tc/csmNews.aspx";
export const HEALTH_PARSE_VERSION = 6;
const RISK_TERMS = ["不合格", "不符", "違規", "超標", "下架", "回收", "裁罰", "處分", "開罰", "重罰", "問題", "異常", "查獲", "停售", "停止使用", "受影響", "流向", "自主通報"];

const text = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const decodeHtml = (value) => String(value ?? "")
  .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&nbsp;|&ensp;|&emsp;/gi, " ")
  .replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
  .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">");
const stripHtml = (value) => text(decodeHtml(String(value ?? "")
  .replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<br\s*\/?\s*>/gi, "\n").replace(/<[^>]+>/g, " ")));
const compact = (value) => text(value).toLowerCase().replace(/[\s　\p{P}\p{S}]/gu, "");

async function fetchText(url) {
  const response = await fetch(url, { headers: { "User-Agent": "food-compliance-checker/1.0" }, signal: AbortSignal.timeout(25_000) });
  if (!response.ok) throw new Error(`${url} 回應 HTTP ${response.status}`);
  return response.text();
}

async function createPagingSession() {
  const response = await fetch(LIST_URL, { headers: { "User-Agent": "food-compliance-checker/1.0" }, signal: AbortSignal.timeout(25_000) });
  if (!response.ok) throw new Error(`${LIST_URL} 回應 HTTP ${response.status}`);
  const html = await response.text();
  const cookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [response.headers.get("set-cookie") || ""];
  const cookie = cookies.map((item) => item.split(";")[0]).filter(Boolean).join("; ");
  const hidden = {};
  for (const tag of html.matchAll(/<input[^>]+type="hidden"[^>]*>/gi)) {
    const name = tag[0].match(/name="([^"]+)"/i)?.[1];
    const value = tag[0].match(/value="([^"]*)"/i)?.[1] || "";
    if (name?.startsWith("__")) hidden[name] = decodeHtml(value);
  }
  const total = Number(stripHtml(html).match(/共\s*([\d,]+)\s*筆資料/)?.[1]?.replaceAll(",", "") || 0);
  return { html, cookie, hidden, totalPages: total ? Math.ceil(total / 10) : 1 };
}

async function fetchListPage(page, session) {
  if (page === 1) return parseList(session.html);
  const form = new URLSearchParams(session.hidden);
  form.set("__EVENTTARGET", "ctl00$ContentPlaceHolder1$ListPageControlBox$GoPageButton");
  form.set("__EVENTARGUMENT", "");
  form.set("ctl00$ContentPlaceHolder1$ListPageControlBox$SetPage", String(page));
  const response = await fetch(LIST_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "food-compliance-checker/1.0", Cookie: session.cookie, Referer: LIST_URL },
    body: form,
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`第 ${page} 頁回應 HTTP ${response.status}`);
  return parseList(await response.text());
}

function parseList(html) {
  const items = [];
  const pattern = /<a href="(csmnewsContent\.aspx\?[^"]+)" title="([^"]*)">[\s\S]*?<\/a><\/td><td[^>]*>([\s\S]*?)<\/td><td[^>]*>(\d{4}\/\d{2}\/\d{2})<\/td>/gi;
  for (const match of html.matchAll(pattern)) {
    items.push({
      url: new URL(decodeHtml(match[1]), LIST_URL).href,
      title: stripHtml(match[2]),
      authority: stripHtml(match[3]),
      date: match[4].replaceAll("/", "-"),
    });
  }
  return items;
}

/** 沒有公司字尾的店名（例如「包括滿大人火鍋、我愛茶、漢堡王等8家業者」）。 */
export function groupedBusinessNames(body) {
  const names = [];
  for (const match of String(body || "").replace(/[「」『』]/g, "").matchAll(/(?:包括|包含|分別為|分別是|計有|有)([^\n，。；：]{2,120}?)等\s*[\d一二三四五六七八九十]*\s*(?:家|間|處)?\s*(?:業者|公司|店家|商家|攤商|餐廳|門市|廠商)/gu)) {
    for (const part of match[1].split(/[、，及與和]/)) {
      const name = text(part).replace(/^(?:位於|轄內|本市|市內|販售於)/, "").replace(/(?:販售|所售|製售)的?.*$/, "");
      if (name.length >= 2 && name.length <= 16 && !/衛生局|食藥署|業者|消費者|民眾/.test(name)) names.push(name);
    }
  }
  return [...new Set(names)];
}

function extractCompanies(body) {
  const normalized = body.replace(/[「」『』]/g, "");
  const pattern = /([\p{Script=Han}A-Za-z0-9．・&（）()]{2,24}?(?:股份有限公司|有限公司|公司|企業社|商行|工廠))/gu;
  const formal = [...normalized.matchAll(pattern)].map((match) => text(match[1]).split(/[，。；：、\s]|及|與|另|為|[()（）]/).filter(Boolean).pop() || "")
    .filter((name) => name && !/本公司|該公司|業者公司|下游公司/.test(name));
  return [...new Set([...formal, ...groupedBusinessNames(body)])];
}

function contextFor(body, company) {
  return body.split(/[。\n]/).map(text).find((sentence) => sentence.includes(company)) || body.slice(0, 500);
}

function productFor(context, company, companies, title) {
  const markers = [`${company}之`, `${company}的`, `${company}製造之`, `${company}所製`];
  const marker = markers.find((item) => context.includes(item));
  if (!marker) return title;
  let direct = context.slice(context.indexOf(marker) + marker.length);
  const stops = ["；", "。", ...companies.filter((item) => item !== company).flatMap((item) => [`及${item}之`, `與${item}之`, `、${item}之`, `，${item}之`])];
  const stopAt = stops.map((stop) => direct.indexOf(stop)).filter((index) => index >= 0).sort((a, b) => a - b)[0];
  if (stopAt !== undefined) direct = direct.slice(0, stopAt);
  return text(direct.replace(/(?:業者|均已|已經|並已).*$/g, "").replace(/[；，、]$/g, "")) || title;
}

function actionFor(body) {
  const actions = ["預防性下架回收", "停止使用並下架回收", "下架回收", "停止販售", "停止使用", "退運", "銷毀", "裁罰"];
  return actions.find((action) => body.includes(action)) || "";
}

function fallbackRecord(fallback, body = "", matchable = true) {
  return {
    kind: "地方衛生局官方食安事件",
    product: fallback.title,
    company: "",
    manufacturer: "",
    date: fallback.date,
    authority: fallback.authority,
    reason: body.slice(0, 500) || "官方公告內文暫時無法取得，請開啟來源人工確認",
    action: actionFor(body),
    url: fallback.url,
    city: fallback.authority.replace(/(?:政府)?衛生局.*$/g, "").trim(),
    sourceLayer: "食藥署國內衛生局新聞",
    media: fallback.title,
    matchable,
  };
}

const COMPANY_SUFFIX = /(股份有限公司|有限公司|企業社|商行|商號|工廠|公司|茶坊|餐廳|食品行|飯店)/;
const NONCOMPLIANT = /不符|不合格|違規|裁處|處分|超標|檢出/;

/** 公告附件（GetFile.ashx）：檔名常直接寫出業者名稱，例如「1.台鋼漢堡王股份有限公司士林門市部(市招：漢堡王).jpg」。 */
export function healthNewsAttachments(html, pageUrl) {
  const found = [];
  for (const match of String(html || "").matchAll(/<a\b[^>]*href=["']([^"']*GetFile\.ashx\?id=[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const tag = match[0];
    const title = decodeHtml(tag.match(/title=["']([^"']*)["']/i)?.[1] || "").replace(/\(另開新視窗\)$/, "");
    const name = text(title || stripHtml(match[2]));
    try { found.push({ url: new URL(decodeHtml(match[1]), pageUrl).href, name }); } catch { /* 略過 */ }
  }
  return [...new Map(found.map((item) => [item.url, item])).values()];
}

/** 從附件檔名或名冊文字取出「公司名稱（市招）」。 */
export function businessesFromText(value, { wholeName = true } = {}) {
  const results = [];
  const cleaned = String(value || "").replace(/\.(jpe?g|png|gif|pdf|docx?|odt|ods|xlsx?)$/i, "").replace(/^[\d.、\s]+/, "");
  for (const match of cleaned.matchAll(/([\p{Script=Han}A-Za-z0-9．・&\- ]{2,40}?)[（(]\s*市招\s*[:：]\s*([^)）]{1,30})[)）]/gu)) {
    // 名冊表格列常是「序號 日期 品項 業者(市招：X)」，只取最後一段業者名稱。
    const tokens = text(match[1]).split(/\s+/).filter((token) => !/^[\d.\/\-]+$/.test(token));
    const company = tokens.length > 1 ? (tokens.reverse().find((token) => COMPANY_SUFFIX.test(token)) || tokens[0]) : (tokens[0] || "");
    // 合併跨行時可能黏到前一格（例如「…第17茶金有限公司」），去掉法條、處分等前綴。
    const cleanedCompany = company.replace(/^[\d.、]+/, "").replace(/[\/／].*$/, "").replace(/^.*(?:第\d+[條款項]?|規定|處分|罰鍰|辦理|改善|檢出|標準|CFU\/mL|mL|\))/, "");
    results.push({ company: cleanedCompany, brand: text(match[2]) });
  }
  if (wholeName && !results.length && COMPANY_SUFFIX.test(cleaned) && cleaned.length <= 40 && !/名冊|名單|清冊|結果|一覽|附件|規定/.test(cleaned)) results.push({ company: text(cleaned), brand: "" });
  return results;
}

const pickColumn = (row, pattern, exclude) => { const key = Object.keys(row).find((name) => pattern.test(name) && !(exclude && exclude.test(name))); return key ? text(row[key]) : ""; };
const ADDRESS = /(?:[\/／]|(?:臺|台)?(?:北|中|南|東)?(?:[\p{Script=Han}]{1,2})[縣市](?:[\p{Script=Han}]{1,3}[區鄉鎮市])[\p{Script=Han}\d]).*$/u;

/** 名冊表格的一列轉成業者紀錄：抽驗地點（販售者）、來源廠商（製造／供應者）、檢體名稱、不符原因、後續處辦。 */
export function businessesFromTableRows(rows, attachment) {
  const results = [];
  for (const row of rows) {
    const verdict = pickColumn(row, /判定|查核結果/, /原因/);
    if (verdict && /^(?:符合|合格)/.test(verdict) && !/不符|不合格/.test(verdict)) continue;
    const product = pickColumn(row, /檢體|產品名稱|品名|樣品/, /類別/);
    const seller = pickColumn(row, /抽驗地點|抽驗場所|販售|販賣|業者名稱|商號|店名/, /地址$/);
    const source = pickColumn(row, /來源|製造|供應|進口/);
    const reason = pickColumn(row, /原因|不符規定|不合格項目|檢驗結果/);
    const action = pickColumn(row, /處辦|處理|處置|後續/);
    const clean = (value) => {
      const brand = value.match(/[（(]\s*市招\s*[:：]\s*([^)）]{1,30})[)）]/)?.[1] || "";
      return { name: text(value.replace(/[（(]\s*市招[^)）]*[)）]/, "").replace(ADDRESS, "")), brand: text(brand) };
    };
    const a = clean(seller); const b = /^自製|^同上|^同抽驗地點/.test(source) ? { name: "", brand: "" } : clean(source);
    const company = a.name || b.name;
    if (!company || company.length < 2) continue;
    results.push({ company, brand: a.brand || b.brand, manufacturer: a.name && b.name && b.name !== a.name ? b.name : "", product, reason, action, attachmentUrl: attachment.url, evidence: `${attachment.name}：${[product, seller, source, reason, action].filter(Boolean).join("｜").slice(0, 300)}` });
  }
  return results;
}

export function isNoncompliantList(name) {
  return /名冊|名單|清冊|一覽表|附表/.test(name) && NONCOMPLIANT.test(name);
}

/** 讀取附件：不符合規定名冊 PDF 取文字；其他附件（照片等）只用檔名。 */
export async function attachmentBusinesses(html, pageUrl, readPdf = extractPdfText, readPdfItems = extractPdfItems) {
  const attachments = healthNewsAttachments(html, pageUrl);
  const businesses = []; const failures = []; const sources = [];
  for (const attachment of attachments) {
    if (/符合規定名冊/.test(attachment.name) && !NONCOMPLIANT.test(attachment.name)) continue; // 合格名冊不納入
    const fromName = businessesFromText(attachment.name);
    if (fromName.length) { businesses.push(...fromName.map((item) => ({ ...item, attachmentUrl: attachment.url, evidence: `附件：${attachment.name}` }))); sources.push(attachment.url); }
    if (isNoncompliantList(attachment.name) && /\.pdf$/i.test(attachment.name)) {
      try {
        // 先依欄位位置重建表格；讀不出表格時再用逐行文字比對。
        let tableRows = [];
        let ocr = false;
        try {
          const pages = readPdfItems ? await readPdfItems(attachment.url) : [];
          ocr = Boolean(pages?.ocr);
          tableRows = tableFromPdfItems(pages || [], { tolerance: ocr ? 6 : 2 });
        } catch (error) {
          if (/掃描影像/.test(String(error?.message))) { failures.push({ url: attachment.url, name: attachment.name, message: error.message }); continue; }
          tableRows = [];
        }
        const fromTable = businessesFromTableRows(tableRows, attachment).map((item) => ocr ? { ...item, ocr: true, evidence: `（掃描檔文字辨識，請核對原文）${item.evidence}` } : item);
        if (fromTable.length) { businesses.push(...fromTable); sources.push(attachment.url); continue; }
        const pdf = await readPdf(attachment.url);
        sources.push(attachment.url);
        // 表格儲存格常跨行，先合併換行再找「公司(市招：X)」，再逐列找有公司字尾的名稱。
        const joined = pdf.replace(/\s*\n\s*/g, "");
        for (const item of businessesFromText(joined, { wholeName: false })) businesses.push({ ...item, attachmentUrl: attachment.url, evidence: `${attachment.name}：${item.company}${item.brand ? `（市招：${item.brand}）` : ""}` });
        for (const line of pdf.split(/\n/).map(text).filter(Boolean)) {
          for (const company of extractCompanies(line.split("|")[0] ? line.replace(/\|/g, "，") : line)) businesses.push({ company: company.replace(/[\/／].*$/, ""), brand: "", attachmentUrl: attachment.url, evidence: `${attachment.name}：${line.replace(/\s*\|\s*/g, "｜").slice(0, 300)}` });
        }
      } catch (error) { failures.push({ url: attachment.url, name: attachment.name, message: error instanceof Error ? error.message : String(error) }); }
    }
  }
  const unique = new Map();
  for (const item of businesses) {
    const key = compact(item.company);
    if (!key) continue;
    const current = unique.get(key);
    const filled = Object.fromEntries(Object.entries(item).filter(([, value]) => value));
    unique.set(key, { ...current, ...filled, brand: item.brand || current?.brand || "", evidence: current?.evidence && current.evidence.length > item.evidence.length ? current.evidence : item.evidence });
  }
  // 同一業者的長短名稱（「台鋼漢堡王股份有限公司」與「…士林門市部」）合併為較完整者，市招沿用。
  const list = [...unique.values()];
  const merged = list.filter((item) => !list.some((other) => {
    if (other === item) return false;
    const a = compact(item.company); const b = compact(other.company);
    // 前綴相同保留較完整者（含門市名稱）；尾端相同則保留較短者（較長者多半黏到前一格文字）。
    return (b.length > a.length && b.startsWith(a)) || (a.length > b.length && a.endsWith(b) && !a.startsWith(b));
  }));
  for (const item of merged) if (!item.brand) item.brand = list.find((other) => other.brand && compact(other.company).startsWith(compact(item.company)) || compact(item.company).startsWith(compact(other.company)) && other.brand)?.brand || "";
  return { businesses: merged.filter((item) => compact(item.company).length >= 3), failures, sources };
}

export function parseHealthNewsDetail(html, fallback) {
  const title = stripHtml(html.match(/<span class="fdtitle">([\s\S]*?)<\/span>/i)?.[1]) || fallback.title;
  const meta = stripHtml(html.match(/<h3 class="dataTitle">([\s\S]*?)<\/h3>/i)?.[1]);
  const date = meta.match(/發布日期[:：]\s*(\d{4})\/(\d{2})\/(\d{2})/)?.slice(1, 4).join("-") || fallback.date;
  const authority = meta.match(/發布單位[:：]\s*([^|(]+)/)?.[1]?.trim() || fallback.authority;
  const body = stripHtml(html.match(/<div class="edit marginBot">([\s\S]*?)<\/div>/i)?.[1]);
  if (!body) return [fallbackRecord({ ...fallback, title, date, authority }, "", false)];
  // 標題只寫「抽驗結果」的公告：內文沒有違規字樣時列為「已解析但無可比對證據」。
  if (!RISK_TERMS.some((term) => body.includes(term))) return [fallbackRecord({ ...fallback, title, date, authority }, body, false)];
  const companies = extractCompanies(body);
  const action = actionFor(body);
  if (!companies.length) return [fallbackRecord({ ...fallback, title, date, authority }, body, true)];
  return companies.map((company) => {
    const context = contextFor(body, company);
    return {
      kind: "地方衛生局官方食安事件",
      product: productFor(context, company, companies, title),
      company,
      manufacturer: "",
      date,
      authority,
      reason: context.slice(0, 500),
      action,
      url: fallback.url,
      city: authority.replace(/(?:政府)?衛生局.*$/g, "").trim(),
      sourceLayer: "食藥署國內衛生局新聞",
      media: title,
      matchable: true,
    };
  });
}

/** 內文加上附件：附件列出的業者各自成為一筆可比對紀錄（品牌＝市招）。 */
export async function parseHealthNewsWithAttachments(html, fallback, readPdf = extractPdfText, readPdfItems = extractPdfItems) {
  const records = parseHealthNewsDetail(html, fallback);
  const base = records[0];
  if (!base || base.matchable === false) return records.map((item) => ({ ...item, parseVersion: HEALTH_PARSE_VERSION }));
  const { businesses, failures } = await attachmentBusinesses(html, fallback.url, readPdf, readPdfItems);
  const known = new Set(records.map((item) => compact(item.company)).filter(Boolean));
  const extra = businesses.filter((item) => !known.has(compact(item.company))).map((item) => ({
    ...base,
    company: item.company,
    brand: item.brand,
    manufacturer: item.manufacturer || "",
    product: item.product || base.media || base.product,
    reason: item.reason ? `${item.reason}｜${item.evidence}` : `${item.evidence}｜${String(base.reason || "").slice(0, 400)}`,
    action: item.action || base.action || "",
    attachmentUrl: item.attachmentUrl,
    fromAttachment: true,
  }));
  // 內文已有業者時保留；若內文只寫「詳如名冊」，以附件業者取代空白紀錄。
  const kept = extra.length ? records.filter((item) => item.company) : records;
  const brandByCompany = new Map(businesses.map((item) => [compact(item.company), item.brand]));
  return [...kept.map((item) => ({ ...item, brand: item.brand || brandByCompany.get(compact(item.company)) || "" })), ...extra]
    .map((item) => ({ ...item, parseVersion: HEALTH_PARSE_VERSION, ...(failures.length ? { attachmentFailures: failures.map((f) => `${f.name}：${f.message}`).join("；") } : {}) }));
}

async function mapConcurrent(items, limit, mapper) {
  const results = new Array(items.length); let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next; next += 1;
      try { results[index] = await mapper(items[index]); }
      catch (error) { results[index] = { error: error instanceof Error ? error.message : String(error), item: items[index] }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function withRetry(task, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try { return await task(); }
    catch (error) { lastError = error; }
  }
  throw lastError;
}

export async function collectHealthBureauNews(now, since, previousRecords = []) {
  const previous = previousRecords.filter((item) => item.sourceLayer === "食藥署國內衛生局新聞" && new Date(item.date) >= since && new Date(item.date) <= now);
  // 第一次建立資料庫時回溯到前一年度 1 月 1 日；之後每日重掃最新頁面並保留查核期間紀錄。
  const coverageTarget = new Date(since); coverageTarget.setDate(coverageTarget.getDate() + 14);
  const hasYearCoverage = previous.some((item) => new Date(item.date) <= coverageTarget);
  // 每日重掃至足以涵蓋前一年度 1 月的頁數；既有內文不重複下載，失敗的歷史頁會自動補抓。
  const maxPages = Math.max(1, Number(process.env.HEALTH_NEWS_MAX_PAGES || 100));
  const session = await createPagingSession();
  const pages = Array.from({ length: Math.min(maxPages, session.totalPages) }, (_, index) => index + 1);
  // WebForms 分頁狀態綁定 Session；每一頁使用獨立 Session，避免平行請求互相覆蓋頁碼。
  const pageResults = await mapConcurrent(pages, 4, async (page) => withRetry(async () => page === 1 ? parseList(session.html) : fetchListPage(page, await createPagingSession())));
  const listItems = pageResults.flatMap((result) => Array.isArray(result) ? result : [])
    .filter((item) => new Date(item.date) >= since && new Date(item.date) <= now)
    // 標題含違規字樣，或為抽驗／稽查結果公告（違規名單常只寫在內文）。
    .filter((item) => RISK_TERMS.some((term) => compact(item.title).includes(compact(term))) || /抽驗|抽查|稽查|檢驗結果|複驗|複抽/.test(item.title))
    .filter((item) => !/(全數|全部|均|皆)合格/.test(item.title) || /不合格|超標|異常/.test(item.title));
  const relayRecords = previousRecords.filter((item) => item.sourceLayer === "食藥署國內衛生局新聞");
  // 已以新版（含附件）解析過的公告不重抓；舊版解析且內文提到名冊／附件者，分批重新解析（每次最多 HEALTH_REPARSE_LIMIT 篇）。
  const currentUrls = new Set(relayRecords.filter((item) => item.matchable !== false && item.parseVersion === HEALTH_PARSE_VERSION).map((item) => item.url));
  const legacyUrls = new Set(relayRecords.filter((item) => item.matchable !== false && item.parseVersion !== HEALTH_PARSE_VERSION).map((item) => item.url));
  const reparseLimit = Math.max(0, Number(process.env.HEALTH_REPARSE_LIMIT || 600));
  const needsReparse = new Set(relayRecords.filter((item) => legacyUrls.has(item.url) && /名冊|名單|清冊|附件|附表|如附|詳如/.test(item.reason || "")).sort((a, b) => b.date.localeCompare(a.date)).map((item) => item.url).slice(0, reparseLimit));
  const freshList = [...new Map(listItems.filter((item) => !currentUrls.has(item.url) && (!legacyUrls.has(item.url) || needsReparse.has(item.url))).map((item) => [item.url, item])).values()];
  const detailResults = await mapConcurrent(freshList, 5, async (item) => withRetry(async () => parseHealthNewsWithAttachments(await fetchText(item.url), item)));
  const freshRecords = detailResults.flatMap((result) => Array.isArray(result) ? result : result?.item ? [fallbackRecord(result.item, "", false)] : []);
  const successfulUrls = new Set(detailResults.flatMap((result) => Array.isArray(result) && result.some((item) => item.matchable !== false) ? result.map((item) => item.url) : []));
  // 重新解析成功的公告：以新結果取代舊紀錄，避免重複。
  const records = [...freshRecords, ...previous.filter((item) => !successfulUrls.has(item.url))];
  const unique = [...new Map(records.map((item) => [`${item.url}|${compact(item.company)}|${compact(item.product)}`, item])).values()]
    .sort((a, b) => b.date.localeCompare(a.date));
  const failedPages = pageResults.filter((result) => !Array.isArray(result)).length;
  const failedDetails = detailResults.filter((result) => !Array.isArray(result)).length;
  const scannedAllPages = pages.length >= session.totalPages;
  const reachedPeriodStart = listItems.some((item) => new Date(item.date) <= coverageTarget);
  const backfillComplete = hasYearCoverage || scannedAllPages || reachedPeriodStart;
  return {
    records: unique,
    source: {
      city: "全國",
      datasetUrl: SOURCE_URL,
      mode: "食藥署國內衛生局新聞自動收集",
      status: failedPages || failedDetails ? "部分內容取得失敗" : backfillComplete ? "已連線" : "已連線（回溯中）",
      recordCount: unique.length,
      message: failedPages || failedDetails ? `清單失敗 ${failedPages} 頁、內文失敗 ${failedDetails} 篇；下次每日更新會重試` : backfillComplete ? undefined : "已收錄近期資料；下一次每日更新會繼續回溯到前一年度 1 月 1 日",
    },
  };
}
