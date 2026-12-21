import { readFile, writeFile } from "node:fs/promises";
import { dataFile } from "./lib/paths.mjs";
import { collectHealthBureauNews } from "./update-health-news.mjs";
import { collectLocalAnnouncements } from "./update-local-announcements.mjs";
import { applyLocalCorrections, loadLocalCorrections } from "./local-corrections.mjs";
import { readSource, SourceError, settleResources, preserveFailedResources, failureInfo, failureSummary } from "./source-fetch.mjs";
import { taipeiPeriod } from "./lib/period.mjs";

const OUTPUT = dataFile("local-official.json");
const DATASETS = {
  taipei: "https://data.gov.tw/dataset/132330",
  taoyuan: "https://data.gov.tw/dataset/168689",
  taichung: "https://data.gov.tw/dataset/176956",
  tainan: "https://data.gov.tw/dataset/177649",
};

const text = (value) => String(value ?? "").trim();
const compact = (value) => text(value).toLowerCase().replace(/[\s　\p{P}\p{S}]/gu, "");
const first = (row, names) => {
  const key = Object.keys(row).find((candidate) => names.some((name) => compact(candidate).includes(compact(name))));
  return key ? text(row[key]) : "";
};

function parseCsv(input) {
  const rows = []; let row = []; let field = ""; let quoted = false;
  const source = input.replace(/^\uFEFF/, "");
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted && char === '"' && source[index + 1] === '"') { field += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (!quoted && char === ",") { row.push(field); field = ""; }
    else if (!quoted && (char === "\n" || char === "\r")) {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(field); field = ""; if (row.some((value) => value.trim())) rows.push(row); row = [];
    } else field += char;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const headers = rows.shift()?.map((value) => value.trim()) || [];
  return rows.map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
}

function checkedCsv(input) {
  const rows = parseCsv(input);
  if (!/產品名稱|檢體名稱|品名|物品名稱/.test(input.split(/\r?\n/)[0]) || /^\s*</.test(input)) throw new SourceError('parse', 'CSV 欄位不符或回傳網頁');
  return rows;
}

function parseDate(input) {
  const value = text(input).replace(/[年月.／]/g, "/").replace(/日/g, "").replace(/-/g, "/");
  const compactDate = value.match(/^(\d{3})(\d{2})(\d{2})$/);
  if (compactDate) return new Date(Date.UTC(Number(compactDate[1]) + 1911, Number(compactDate[2]) - 1, Number(compactDate[3])));
  const roc = value.match(/^(\d{2,3})\/(\d{1,2})\/(\d{1,2})/);
  if (roc && Number(roc[1]) < 1911) return new Date(Date.UTC(Number(roc[1]) + 1911, Number(roc[2]) - 1, Number(roc[3])));
  const western = value.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (western) return new Date(Date.UTC(Number(western[1]), Number(western[2]) - 1, Number(western[3])));
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

const isoDate = (value) => parseDate(value)?.toISOString().slice(0, 10) || "";
const within = (value, since, now) => { const date = parseDate(value); return Boolean(date && date >= since && date <= now); };

async function fetchText(url, options = {}) {
  return readSource(url, options);
}

async function fetchJson(url, options = {}) { return JSON.parse(await fetchText(url, options)); }

/** 讀取資料集所有資源列的日期範圍，用來揭露官方資料集實際涵蓋到哪一天（不只查核期間內）。 */
export function dateCoverage(rows) {
  const dates = rows.map((row) => isoDate(first(row, ["抽驗日期", "稽查日期", "日期"]))).filter(Boolean).sort();
  return dates.length ? { from: dates[0], to: dates.at(-1) } : null;
}

const mergeCoverage = (items) => {
  const valid = items.filter(Boolean);
  if (!valid.length) return null;
  return { from: valid.map((item) => item.from).sort()[0], to: valid.map((item) => item.to).sort().at(-1) };
};

/** data.gov.tw 資料集 API；失敗時退回資料集頁面的 JSON-LD。 */
export async function datasetDistributions(datasetId, read = fetchText) {
  try {
    const payload = JSON.parse(await read(`https://data.gov.tw/api/v2/rest/dataset/${datasetId}`));
    const list = payload?.result?.distribution || [];
    if (list.length) return list.map((item) => ({ url: item.resourceDownloadUrl, format: String(item.resourceFormat || "").toUpperCase(), description: item.resourceDescription || "" })).filter((item) => item.url);
  } catch { /* 改用頁面 JSON-LD */ }
  return (await distributionUrls(`https://data.gov.tw/dataset/${datasetId}`, read)).map((url) => ({ url, format: "CSV", description: "" }));
}

async function distributionUrls(datasetUrl, read = fetchText) {
  const html = await read(datasetUrl);
  const blocks = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  const found = [];
  for (const block of blocks) {
    try {
      const data = JSON.parse(block[1]);
      const nodes = Array.isArray(data) ? data : [data];
      for (const node of nodes) for (const item of (node.distribution || [])) {
        const url = item.contentUrl || item.downloadURL;
        if (url && (/\.csv(?:$|\?)/i.test(url) || /csv/i.test(item.encodingFormat || item.format || "") || /\/download(?:$|\?)/i.test(url))) found.push(url);
      }
    } catch { /* 略過頁面中非標準 JSON-LD */ }
  }
  return [...new Set(found)];
}

function record(city, row, sourceUrl) {
  const rawDate = first(row, ["抽驗日期", "稽查日期", "日期"]);
  return {
    kind: "地方食品抽驗不符",
    product: first(row, ["檢體名稱", "產品名稱", "品名", "物品名稱"]),
    company: first(row, ["受稽查廠商", "抽驗廠商名稱", "廠商名稱", "業者名稱", "市招名稱"]),
    manufacturer: first(row, ["廠商提供來源名稱", "來源廠商", "製造廠商"]),
    date: isoDate(rawDate),
    authority: `${city}政府衛生局`,
    reason: first(row, ["檢驗值/限量標準", "檢驗數值及標準", "不合格原因", "檢驗項目", "結果"]),
    action: first(row, ["後續處辦情形", "處辦結果", "處理情形"]),
    url: sourceUrl,
    city,
    sourceLayer: "地方衛生局直接資料",
    layer: "local",
    channel: "直接收錄",
    matchable: true,
  };
}

async function csvDataset(city, datasetUrl, since, now, maxFiles = 18) {
  const urls = (await distributionUrls(datasetUrl)).slice(-maxFiles);
  if (!urls.length) throw new SourceError('parse', "找不到可讀取的 CSV");
  const coverages = [];
  const result = await settleResources(urls.map(url => ({ url })), async ({ url }) => {
    const rows = checkedCsv(await fetchText(url, { timeout: 45_000 }));
    coverages.push(dateCoverage(rows));
    return rows.map(row => record(city, row, url));
  });
  result.coverage = mergeCoverage(coverages);
  result.records = result.records
    .filter((item) => item.product && item.date && within(item.date, since, now))
    .filter((item) => !/(^|[^不未])合格/.test(item.reason) || /不合格|不符|超標|檢出/.test(item.reason));
  return result;
}

/** 臺南市每年一個資料集、每季一個資源；資源 ID 每年更換，因此每次從 data.gov.tw 動態取得清單。 */
export const TAINAN_DATASETS = (process.env.TAINAN_DATASET_IDS || "177649").split(",").map((item) => item.trim()).filter(Boolean);
// 114 年資料集尚未對應到 data.gov.tw 編號時，以已確認的官方資源 ID 補上（臺南市資料開放平台）。
export const TAINAN_EXTRA_RESOURCES = (process.env.TAINAN_RESOURCE_IDS || "b7d91518-34e9-47e6-ae04-9a30025c4749").split(",").map((item) => item.trim()).filter(Boolean);

export async function tainanResourceIds(read = fetchText) {
  const ids = new Set(TAINAN_EXTRA_RESOURCES);
  const failures = [];
  for (const datasetId of TAINAN_DATASETS) {
    try {
      for (const item of await datasetDistributions(datasetId, read)) {
        const id = String(item.url).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)?.[1];
        if (id) ids.add(id.toLowerCase());
      }
    } catch (error) { failures.push({ url: `https://data.gov.tw/dataset/${datasetId}`, ...failureInfo(error) }); }
  }
  return { ids: [...ids], failures };
}

export async function tainan(since, now, read = fetchText, resourceIds) {
  const discovered = resourceIds ? { ids: resourceIds, failures: [] } : await tainanResourceIds(read);
  const urls = discovered.ids.map((id) => `https://soa.tainan.gov.tw/Api/Service/Get/${id}`);
  const coverages = [];
  const result = await settleResources(urls.map(url => ({ url })), async ({ url }) => {
    let rows; let downloadUrl = url; let primaryFailure;
    try {
      const payload = JSON.parse(await read(url));
      rows = payload.data || payload;
      if (!Array.isArray(rows)) throw new SourceError('parse', 'JSON 未提供資料列');
      if (rows.length && !Object.keys(rows[0]).some((key) => /產品名稱|檢體名稱|品名/.test(key))) throw new SourceError('parse', 'JSON 缺少產品名稱');
    } catch (error) {
      primaryFailure = failureInfo(error).label;
      // 同一官方 resource ID 對應的 CSV；保留 API 作為穩定資料身分。
      downloadUrl = `https://data.tainan.gov.tw/File/ResourceCsvDownload/${url.split('/').at(-1)}`;
      rows = checkedCsv(await read(downloadUrl));
    }
    coverages.push(dateCoverage(rows));
    return rows.map(row => ({ ...record('臺南市', row, url), downloadUrl, ...(primaryFailure ? { fallbackReason: primaryFailure } : {}) }))
      .filter(item => item.product && item.date && within(item.date, since, now));
  });
  result.failures.push(...discovered.failures);
  result.coverage = mergeCoverage(coverages);
  return result;
}

async function taichung(since, now) {
  const url = "https://newdatacenter.taichung.gov.tw/api/v1/no-auth/resource.download?rid=73318d49-c0b6-4b1e-8a9d-91af77ef9032";
  // 臺中檔案較大，單次請求放寬到 60 秒並重試 3 次。
  const payload = await fetchJson(url, { timeout: 60_000, attempts: 3 });
  const rows = Array.isArray(payload) ? payload : payload.data || [];
  const records = rows.map((row) => record("臺中市", row, url))
    .filter((item) => item.product && item.date && within(item.date, since, now) && !/^合格$/.test(item.reason));
  return { records, successfulUrls: [url], failures: [], coverage: dateCoverage(rows) };
}

/** 規格要求涵蓋的地方衛生局；每地標示直接收錄／食藥署轉載／尚未接通。 */
export const REQUIRED_CITIES = [
  { city: "臺北市", aliases: ["臺北市", "台北市"] },
  { city: "新北市", aliases: ["新北市"] },
  { city: "桃園市", aliases: ["桃園市"] },
  { city: "臺中市", aliases: ["臺中市", "台中市"] },
  { city: "臺南市", aliases: ["臺南市", "台南市"] },
  { city: "高雄市", aliases: ["高雄市"] },
  { city: "花蓮縣", aliases: ["花蓮縣"] },
  { city: "臺東縣", aliases: ["臺東縣", "台東縣"] },
];

const sourceId = (city, mode) => `local-${compact(city)}-${/PDF|公告/.test(mode) ? "announcements" : /食藥署/.test(mode) ? "fda-relay" : "dataset"}`;

export function cityCoverage(records, sources, period) {
  return REQUIRED_CITIES.map(({ city, aliases }) => {
    const direct = sources.filter((source) => aliases.includes(source.city) && source.channel === "直接收錄");
    const relayCount = records.filter((item) => item.channel === "食藥署轉載" && aliases.includes(item.city) && item.matchable !== false).length;
    const directCount = records.filter((item) => item.channel === "直接收錄" && aliases.includes(item.city) && item.matchable !== false).length;
    const directStatus = !direct.length ? "尚未接通"
      : direct.every((source) => source.ok) ? "直接收錄"
        : direct.some((source) => source.ok || source.recordCount) ? "直接收錄（部分失敗）" : "直接收錄（本次失敗，保留舊資料）";
    const coverageNotes = direct.map((source) => source.coverage?.note).filter(Boolean);
    return {
      city,
      channels: [directStatus, relayCount ? "食藥署轉載" : "食藥署轉載（查核期間無符合紀錄）"],
      directStatus,
      directCount,
      relayCount,
      directSourceIds: direct.map((source) => source.id),
      note: [
        coverageNotes.join("；"),
        !direct.length ? "地方衛生局網站尚未直接接通，僅能透過食藥署「國內衛生局新聞」轉載取得" : "",
      ].filter(Boolean).join("；"),
      period: `${period.start} 至 ${period.end}`,
    };
  });
}

function datasetCoverageNote(coverage, period) {
  if (!coverage) return "未能確認資料集涵蓋日期";
  const text = `官方資料集涵蓋 ${coverage.from} 至 ${coverage.to}`;
  if (coverage.to < period.start) return `${text}，尚未公布查核期間資料（查核期間內無直接資料）`;
  if (coverage.to < period.end) return `${text}；${coverage.to} 之後的資料尚未公布`;
  return text;
}

export const REMOVED_AFTER_DAYS = 7;

/** 連續多日連線逾時：提示可能是來源限制國外連線（GitHub 主機在國外），需另尋管道。 */
export function longOutageNote(failures, before, now) {
  if (!failures.length || !failures.every((failure) => failure.code === "timeout") || !before?.lastSuccessAt) return "";
  const days = Math.floor((now - new Date(before.lastSuccessAt)) / 86_400_000);
  return days >= 3 ? `已連續 ${days} 天連線不到（最後成功 ${String(before.lastSuccessAt).slice(0, 10)}）；從台灣網路可正常連線，可能是來源限制國外主機連線` : "";
}

/**
 * 公告頁「原頁失效」連續 7 天以上且找不到唯一新網址時，視為官方已移除：
 * 不再每天算成來源失敗，但仍列在待確認清單（不作為沒有違規的證據）。
 */
export function classifyRemovedPages(source, before, now) {
  const missingSince = {};
  const removed = new Set();
  const failures = [];
  for (const failure of source.failures || []) {
    if (failure.code !== "missing") { failures.push(failure); continue; }
    const since = before?.missingSince?.[failure.url] || now.toISOString();
    missingSince[failure.url] = since;
    if (now - new Date(since) >= REMOVED_AFTER_DAYS * 86_400_000) removed.add(failure.url);
    else failures.push(failure);
  }
  if (!removed.size) return { source: { ...source, missingSince }, removedUrls: removed };
  const remaining = failures.length;
  const status = remaining ? source.status : "已連線";
  const removedNote = `${removed.size} 份公告官方已移除（連續 ${REMOVED_AFTER_DAYS} 天以上找不到網頁，列待確認）`;
  return {
    source: { ...source, status, failures, removedPages: [...removed], missingSince, message: [remaining ? failureSummary(failures) : "", removedNote, remaining ? "未取得資料仍待確認" : ""].filter(Boolean).join("；") },
    removedUrls: removed,
  };
}

export async function updateLocalOfficial(now = new Date()) {
  // 年度制（台灣時間）：前一年度 1 月 1 日至今；例如 2026 年為 2025-01-01 至今。
  const period = taipeiPeriod(now);
  const { since, until } = period;
  const previous = JSON.parse(await readFile(OUTPUT, "utf8").catch(() => '{"records":[]}'));
  const previousSources = new Map((previous.sources || []).map((source) => [source.id || sourceId(source.city, source.mode || ""), source]));
  const jobs = [
    { city: "臺北市", datasetUrl: DATASETS.taipei, mode: "結構化開放資料", run: () => csvDataset("臺北市", DATASETS.taipei, since, until) },
    { city: "桃園市", datasetUrl: DATASETS.taoyuan, mode: "結構化開放資料", run: () => csvDataset("桃園市", DATASETS.taoyuan, since, until) },
    { city: "臺中市", datasetUrl: DATASETS.taichung, mode: "結構化開放資料", run: () => taichung(since, until) },
    { city: "臺南市", datasetUrl: DATASETS.tainan, mode: "結構化開放資料", run: () => tainan(since, until) },
  ];
  const results = await Promise.all(jobs.map(async (job) => {
    // 每個請求各自有限時；單一城市或季度失敗不影響其他來源。
    try { return { job, items: await job.run() }; }
    catch (error) { return { job, error }; }
  }));
  const records = []; const sources = [];
  const finishSource = (source) => {
    const id = source.id || sourceId(source.city, source.mode);
    const before = previousSources.get(id);
    const ok = /^已/.test(source.status) && !/失敗/.test(source.status);
    const anySuccess = ok || /部分/.test(source.status);
    return { ...source, id, channel: source.channel || (/食藥署/.test(source.mode) ? "食藥署轉載" : "直接收錄"), ok, lastSuccessAt: anySuccess ? now.toISOString() : before?.lastSuccessAt || previous.updatedAt || null };
  };
  for (const { job, items, error } of results) {
    const old = (previous.records || []).filter(item => item.city === job.city && item.sourceLayer === '地方衛生局直接資料' && within(item.date, since, until));
    const current = error ? { records: [], successfulUrls: [], failures: [{ url: job.datasetUrl, ...failureInfo(error) }], discoveryFailed: true }
      : Array.isArray(items) ? { records: items, successfulUrls: [...new Set(items.map(item => item.url))], failures: [] } : items;
    const merged = preserveFailedResources(current, old, now, previous.updatedAt);
    records.push(...merged.records.map((item) => ({ ...item, layer: "local", channel: "直接收錄" })));
    const fallbackCount = new Set(current.records.filter(item => item.fallbackReason).map(item => item.url)).size;
    const before = previousSources.get(sourceId(job.city, job.mode));
    const coverage = current.coverage || before?.coverage || null;
    const coverageNote = coverage?.from ? datasetCoverageNote(coverage, period) : before?.coverage?.note || "未能確認資料集涵蓋日期";
    sources.push(finishSource({ city: job.city, datasetUrl: job.datasetUrl, mode: job.mode, channel: "直接收錄",
      status: current.failures.length ? current.successfulUrls.length ? '部分內容取得失敗' : '本次更新失敗' : fallbackCount ? '已連線（使用官方 CSV 備援）' : '已連線',
      recordCount: merged.records.length, retainedCount: merged.retainedCount,
      coverage: coverage ? { from: coverage.from, to: coverage.to, note: coverageNote } : { note: coverageNote },
      message: [failureSummary(current.failures), longOutageNote(current.failures, before, now), merged.retainedCount ? `保留上次成功資料 ${merged.retainedCount} 筆（原擷取時間保留）` : '', fallbackCount ? `${fallbackCount} 份主要連結失敗，已使用同份官方 CSV` : '', coverageNote, current.failures.length ? '未取得的資料仍待確認，不能視為沒有違規' : ''].filter(Boolean).join('；'), failures: current.failures }));
  }
  const healthNews = await collectHealthBureauNews(until, since, previous.records || []).catch(error => {
    const kept = (previous.records || []).filter(item => item.sourceLayer === '食藥署國內衛生局新聞' && within(item.date, since, until)).map((item) => ({ ...item, retainedFromPrevious: true }));
    return { records: kept, source: { city: '全國', datasetUrl: 'https://www.fda.gov.tw/tc/csmNews.aspx', mode: '食藥署國內衛生局新聞自動收集', status: '本次更新失敗', recordCount: kept.filter(item => item.matchable !== false).length, message: `${failureInfo(error).label}；保留上次成功資料，未取得資料仍待確認` } };
  });
  records.push(...healthNews.records.map((item) => ({ ...item, layer: "local", channel: "食藥署轉載" })));
  sources.push(finishSource({ ...healthNews.source, id: "local-fda-relay", channel: "食藥署轉載", coverage: { from: period.start, to: period.end, note: "食藥署「國內衛生局新聞」集中轉載各縣市衛生局新聞稿；只收錄標題含風險事件詞者" } }));
  const localAnnouncements = await collectLocalAnnouncements(until, since, previous.records || []);
  for (const result of localAnnouncements) {
    const id = result.source.id || sourceId(result.source.city, result.source.mode || "");
    const { source, removedUrls } = classifyRemovedPages(result.source, previousSources.get(id), now);
    records.push(...result.records.map((item) => ({ ...item, layer: "local", channel: "直接收錄", ...(removedUrls.has(item.url) && item.parseStatus === "failed" ? { reason: `官方已移除此公告頁（自 ${source.missingSince[item.url].slice(0, 10)} 起持續找不到網頁），未找到唯一的新網址；保留待確認，不作違規判定`, officialRemoved: true } : {}) })));
    sources.push(finishSource({ ...source, channel: "直接收錄", coverage: { from: period.start, to: period.end, note: "逐篇解析地方衛生局公告正文與 PDF 附件" } }));
  }
  const unique = [...new Map(records.map((item) => [`${compact(item.city)}|${compact(item.product)}|${compact(item.company)}|${item.date}|${compact(item.reason)}|${item.url}`, item])).values()]
    .sort((a, b) => b.date.localeCompare(a.date));
  const corrected = applyLocalCorrections(unique, await loadLocalCorrections());
  const cities = cityCoverage(corrected, sources, period);
  await writeFile(OUTPUT, JSON.stringify({ updatedAt: now.toISOString(), periodStart: period.start, periodEnd: period.end, records: corrected, sources, cities }));
  return { records: corrected, sources, cities };
}
