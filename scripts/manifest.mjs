import { readFile, writeFile } from "node:fs/promises";
import { canonicalUrl } from "./lib/news-events.mjs";

import { dataFile } from "./lib/paths.mjs";
const read = async (name, fallback) => JSON.parse(await readFile(dataFile(name), "utf8").catch(() => JSON.stringify(fallback)));

/**
 * manifest.json：正式站驗證與「資料來源」頁共用。
 * 部署後會讀取正式站的 manifest，比對 generatedAt 與各項筆數，確認正式站已使用這次更新的資料。
 */
export async function buildManifest(now, period, failedGroups = []) {
  const [pkg, official, local, news, manual] = await Promise.all([
    readFile(new URL("../package.json", import.meta.url), "utf8").then(JSON.parse),
    read("official.json", {}), read("local-official.json", { records: [], sources: [] }), read("news.json", { items: [] }), read("manual-news.json", { items: [] }),
  ]);
  const groupFailed = (group) => failedGroups.includes(group);
  const markGroup = (sources, group) => groupFailed(group)
    ? sources.map((source) => ({ ...source, ok: false, status: "本次更新流程失敗", message: `更新程式發生錯誤，網站沿用上次成功資料；${source.message || ""}` }))
    : sources;
  const centralSources = markGroup(official.sources || [], "official");
  const localSources = markGroup((local.sources || []).map((source) => ({ ...source, group: "local", name: `${source.city}｜${source.mode}` })), "local");
  const newsSource = {
    id: "news-daily", name: "每日新聞（Google 新聞 RSS 關鍵字）", group: "news", channel: "新聞線索", url: "https://news.google.com/",
    ok: !groupFailed("news") && news.status === "已連線", status: groupFailed("news") ? "本次更新流程失敗" : news.status || (news.available ? "已連線" : "本次更新失敗"),
    recordCount: (news.items || []).length, lastSuccessAt: news.lastSuccessAt || news.updatedAt || null,
    coverage: { from: period.start, to: period.end, note: `只保留標題含風險事件詞的新聞；${news.parsedCount || 0} 篇解析內文、${news.titleOnlyCount || 0} 篇僅取得標題；合併為 ${news.eventCount || 0} 個事件` },
    message: news.failedQueries ? `${news.failedQueries} 組關鍵字查詢失敗，保留上次成功資料` : undefined,
  };
  const manualSource = { id: "news-manual", name: "人工核准新聞", group: "manual", channel: "人工審核", url: "", ok: !groupFailed("manual"), status: groupFailed("manual") ? "本次更新流程失敗" : "已連線", recordCount: (manual.items || []).length, lastSuccessAt: manual.updatedAt || null };
  const localRecords = local.records || [];
  const sources = [...centralSources, ...localSources, newsSource, manualSource];
  return {
    version: pkg.version,
    generatedAt: now.toISOString(),
    period: { start: period.start, end: period.end },
    sources,
    cities: local.cities || [],
    counts: {
      ads: (official.ads || []).length,
      imports: (official.imports || []).length,
      recalls: (official.recalls || []).length,
      testing: (official.testing || []).length,
      localRaw: localRecords.length,
      localMatchable: localRecords.filter((item) => item.matchable !== false).length,
      localPending: localRecords.filter((item) => item.parseStatus === "failed").length,
      localNoEvidence: localRecords.filter((item) => item.matchable === false && item.parseStatus !== "failed").length,
      news: (news.items || []).length,
      newsEvents: news.eventCount || 0,
      manual: (manual.items || []).length,
    },
    allSourcesOk: sources.every((source) => source.ok),
  };
}

export async function writeManifest(now, period, failedGroups = []) {
  const manifest = await buildManifest(now, period, failedGroups);
  const [news, manual] = await Promise.all([read("news.json", { items: [] }), read("manual-news.json", { items: [] })]);
  // 供匿名提交端點檢查重複網址；只含網址，不含其他內容。
  const urls = [...new Set([...(news.items || []), ...(manual.items || [])].flatMap((item) => [item.url, item.articleUrl, item.canonicalUrl]).filter(Boolean).map(canonicalUrl))].sort();
  await writeFile(dataFile("url-index.json"), JSON.stringify({ generatedAt: manifest.generatedAt, urls }));
  await writeFile(dataFile("manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}
