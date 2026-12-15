import { createHash } from "node:crypto";

const TRACKING_PARAMS = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|yclid|igshid|mc_cid|mc_eid|ocid|cmpid|ref|ref_src|ref_url|from|feature|share|shared|spm|_ga|__twitter_impression|outputType|amp|output|s_cid|cid|srcid|track|tracking|campaign)$/i;

/** 標準化新聞網址：去除追蹤參數、片段、AMP 路徑與結尾斜線。Google 新聞轉址網址保留原樣（需先解碼）。 */
export function canonicalUrl(input) {
  let url;
  try { url = new URL(String(input || "").trim()); } catch { return String(input || "").trim(); }
  if (!/^https?:$/.test(url.protocol)) return url.href;
  url.hash = "";
  url.protocol = "https:";
  url.hostname = url.hostname.toLowerCase().replace(/^(www\.|m\.|amp\.)/, (prefix) => prefix === "www." ? "www." : "");
  if (/news\.google\.com$/i.test(url.hostname)) { url.search = ""; return url.href; }
  for (const key of [...url.searchParams.keys()]) if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
  url.pathname = url.pathname.replace(/\/amp\/?$/i, "/").replace(/\/+$/, "") || "/";
  const sorted = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  url.search = sorted.length ? `?${new URLSearchParams(sorted)}` : "";
  return url.href;
}

const compact = (value) => String(value ?? "").normalize("NFKC").toLowerCase().replace(/[\s　\p{P}\p{S}]/gu, "");

/** 去除標題尾端「 - 媒體名稱」與常見前綴。 */
export function titleCore(title) {
  return compact(String(title || "").replace(/\s+[-|｜–—]\s+[^-|｜–—]{1,20}$/, "").replace(/^[【\[［(（][^】\]］)）]{1,12}[】\]］)）]/, ""));
}

function bigrams(text) {
  const set = new Set();
  for (let index = 0; index < text.length - 1; index += 1) set.add(text.slice(index, index + 2));
  return set;
}

export function titleSimilarity(a, b) {
  const left = bigrams(titleCore(a)); const right = bigrams(titleCore(b));
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const gram of left) if (right.has(gram)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

const dayDiff = (a, b) => Math.abs(new Date(`${a}T00:00:00Z`) - new Date(`${b}T00:00:00Z`)) / 86_400_000;

function entityKeys(item) {
  return [...(item.products || []), ...(item.manufacturers || []), ...(item.importers || []), ...(item.suppliers || []), ...(item.brands || [])]
    .map(compact).filter((key) => key.length >= 4);
}

/** 新聞的唯一鍵：已解碼原文網址優先，否則用來源網址。 */
export const newsKey = (item) => canonicalUrl(item.articleUrl || item.url);

/** 同一網址只留一筆；同一事件（3 日內標題高度相似，或同一明確商品／業者且標題相近）合併成 eventId，保留各媒體來源。 */
export function groupNewsEvents(items) {
  const byUrl = new Map();
  for (const item of items) {
    const key = newsKey(item);
    const current = byUrl.get(key);
    // 保留資訊較完整者（已解析優先），但不丟失人工修正。
    if (!current || (current.parseStatus !== "parsed" && item.parseStatus === "parsed")) byUrl.set(key, { ...current, ...item, canonicalUrl: key });
  }
  const unique = [...byUrl.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const parent = unique.map((_, index) => index);
  const find = (index) => parent[index] === index ? index : (parent[index] = find(parent[index]));
  for (let i = 0; i < unique.length; i += 1) {
    for (let j = i + 1; j < unique.length; j += 1) {
      if (dayDiff(unique[i].date, unique[j].date) > 3) { if (unique[j].date < unique[i].date) break; continue; }
      const similarity = titleSimilarity(unique[i].title, unique[j].title);
      const sharedEntity = entityKeys(unique[i]).some((key) => entityKeys(unique[j]).includes(key));
      if (similarity >= 0.6 || (sharedEntity && similarity >= 0.35)) parent[find(j)] = find(i);
    }
  }
  const groups = new Map();
  unique.forEach((item, index) => { const root = find(index); groups.set(root, [...(groups.get(root) || []), item]); });
  const result = [];
  for (const members of groups.values()) {
    const ordered = [...members].sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.canonicalUrl).localeCompare(String(b.canonicalUrl)));
    const eventId = createHash("sha256").update(ordered[0].canonicalUrl).digest("hex").slice(0, 12);
    const eventSources = ordered.map((item) => ({ title: item.title, url: item.articleUrl || item.url, source: item.source || "", date: item.date }));
    for (const item of members) result.push({ ...item, eventId, eventSize: members.length, eventSources: members.length > 1 ? eventSources : undefined });
  }
  return result.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
