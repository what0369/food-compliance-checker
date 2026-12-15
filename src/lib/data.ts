import type { AliasEntry, Manifest, NewsItem, OfficialItem, SourceStatus } from "./types";

export type CityCoverage = { city: string; channels: string[]; directStatus: string; directCount: number; relayCount: number; note: string };
export type LocalSource = SourceStatus & { city: string; mode: string; datasetUrl: string; retainedCount?: number };
export type SiteData = {
  manifest: Manifest | null;
  official: { ads: OfficialItem[]; imports: OfficialItem[]; recalls: OfficialItem[]; sources: SourceStatus[]; updatedAt: string };
  local: { records: OfficialItem[]; sources: LocalSource[]; cities: CityCoverage[]; updatedAt: string };
  news: { items: NewsItem[]; updatedAt: string; status?: string; eventCount?: number };
  manual: { items: NewsItem[]; updatedAt: string };
  aliases: AliasEntry[];
  loadErrors: string[];
};

let cache: Promise<SiteData> | null = null;

async function getJson<T>(name: string, fallback: T, errors: string[]): Promise<T> {
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}data/${name}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json() as T;
  } catch (error) {
    errors.push(`${name}：${error instanceof Error ? error.message : "讀取失敗"}`);
    return fallback;
  }
}

export function loadSiteData(force = false) {
  if (!cache || force) {
    cache = (async () => {
      const errors: string[] = [];
      const [manifest, official, local, news, manual, aliases] = await Promise.all([
        getJson<Manifest | null>("manifest.json", null, errors),
        getJson<Partial<SiteData["official"]>>("official.json", {}, errors),
        getJson<Partial<SiteData["local"]>>("local-official.json", {}, errors),
        getJson<Partial<SiteData["news"]>>("news.json", {}, errors),
        getJson<Partial<SiteData["manual"]>>("manual-news.json", {}, errors),
        getJson<{ items?: AliasEntry[] }>("aliases.json", {}, errors),
      ]);
      const tagCentral = (items: OfficialItem[] | undefined, sourceId: string) => (items || []).map((item) => ({ ...item, layer: "central" as const, sourceId: item.sourceId || sourceId }));
      return {
        manifest,
        official: { ads: tagCentral(official.ads, "ads"), imports: tagCentral(official.imports, "imports").map((item) => ({ ...item, kind: item.kind === "不符合食品資訊" ? "邊境查驗不合格" : item.kind, importItem: item.importItem || item.product })), recalls: tagCentral(official.recalls, "recalls"), sources: official.sources || [], updatedAt: official.updatedAt || "" },
        local: { records: (local.records || []).map((item) => ({ ...item, layer: "local" as const })), sources: local.sources || [], cities: local.cities || [], updatedAt: local.updatedAt || "" },
        news: { items: news.items || [], updatedAt: news.updatedAt || "", status: news.status, eventCount: news.eventCount },
        manual: { items: (manual.items || []).map((item) => ({ ...item, manual: true })), updatedAt: manual.updatedAt || "" },
        aliases: aliases.items || [],
        loadErrors: errors,
      };
    })();
  }
  return cache;
}

export function officialRecords(data: SiteData) {
  return [...data.official.ads, ...data.official.imports, ...data.official.recalls, ...data.local.records.filter((item) => item.matchable !== false)];
}

/** 人工核准新聞優先；同網址只留一筆。 */
export function newsRecords(data: SiteData) {
  const seen = new Set<string>();
  return [...data.manual.items, ...data.news.items].filter((item) => {
    const key = item.canonicalUrl || item.articleUrl || item.url;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 查核結果要顯示的覆蓋缺口：來源失敗、部分失敗或資料集尚未涵蓋查核期間。 */
export function coverageWarnings(data: SiteData) {
  const warnings: string[] = [];
  if (data.loadErrors.length) warnings.push(`部分資料檔無法讀取（${data.loadErrors.join("；")}）`);
  for (const source of data.manifest?.sources || []) {
    if (!source.ok) warnings.push(`${source.name}：${source.status}${source.lastSuccessAt ? `（沿用 ${new Date(source.lastSuccessAt).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei" })} 成功資料）` : ""}`);
    else if (source.coverage?.note && /尚未公布|無直接資料/.test(source.coverage.note)) warnings.push(`${source.name}：${source.coverage.note}`);
  }
  for (const city of data.local.cities) if (city.directStatus === "尚未接通") warnings.push(`${city.city}衛生局網站尚未直接接通，只有食藥署轉載資料`);
  return warnings;
}
