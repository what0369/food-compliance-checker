import { clean, compact, companyCore, splitNames, unique } from "./text";
import type { AliasEntry, Candidate, Evidence, MatchType, NewsItem, OfficialItem, Relation, Result, Status, UploadRow } from "./types";

/* ---------------- 名稱變體與別名 ---------------- */

type Variant = { original: string; core: string; via: "input" | "alias"; aliasFrom?: string; evidenceUrl?: string };

/** 依別名表展開名稱；原始名稱一律保留，別名只標示 via=alias。 */
export function expandAliases(name: string, aliases: AliasEntry[]): Variant[] {
  const original = clean(name);
  const core = companyCore(original);
  if (!core) return [];
  const variants: Variant[] = [{ original, core, via: "input" }];
  for (const entry of aliases) {
    const cores = entry.names.map(companyCore);
    if (!cores.includes(core)) continue;
    entry.names.forEach((alias, index) => {
      if (cores[index] && cores[index] !== core) variants.push({ original: alias, core: cores[index], via: "alias", aliasFrom: original, evidenceUrl: entry.evidenceUrl });
    });
  }
  return [...new Map(variants.map((item) => [item.core, item])).values()];
}

/** 名稱比對：完全相同 > 有依據別名 > 簡稱（只列候選，不能認定為同一法人）。 */
export function nameMatch(query: Variant, candidateName: string, allowAbbreviation: boolean): MatchType | null {
  const target = companyCore(candidateName);
  if (!target || !query.core) return null;
  if (target === query.core) return query.via === "alias" ? "alias" : "exact";
  if (!allowAbbreviation || query.via === "alias") return null;
  const q = query.core;
  // 簡稱：查詢詞為對方名稱開頭（例如「協發」→「協發行」），或 3 字以上且被包含。
  const isHanOnly = /^[\p{Script=Han}]+$/u.test(q);
  if (q.length >= 2 && target.startsWith(q) && (isHanOnly || q.length >= 3)) return "abbreviation";
  if (q.length >= 3 && target.includes(q)) return "abbreviation";
  return null;
}

/* ---------------- 商品、品類與批號 ---------------- */

export function strongProductMatch(left: string, right: string) {
  const a = compact(left);
  const b = compact(right);
  if (!a || !b) return false;
  if (a === b) return a.length >= 2;
  const shorter = Math.min(a.length, b.length);
  const longer = Math.max(a.length, b.length);
  return shorter >= 4 && shorter / longer >= 0.6 && (a.includes(b) || b.includes(a));
}

/** 原料／品類家族：同業者的官方紀錄與清單商品或內容物屬同一家族時，提示加強查證原料。 */
export const INGREDIENT_FAMILIES: string[][] = [
  ["花椒", "麻辣", "椒麻"], ["辣椒", "辣椒粉", "辣油", "辣醬", "川辣"], ["胡椒"], ["咖哩", "薑黃"],
  ["芝麻", "麻油", "麻醬"], ["花生"], ["杏仁", "腰果", "核桃", "堅果"], ["橄欖油"], ["沙拉油", "大豆油", "調和油", "食用油", "植物油"],
  ["苦茶油", "茶籽油"], ["牛肉", "牛"], ["豬肉", "豬"], ["雞肉", "雞精", "雞"], ["鱈魚", "魚"], ["蝦"], ["蟹"],
  ["米", "米果", "米餅"], ["茶葉", "茶"], ["咖啡"], ["蜂蜜"], ["燕窩"], ["蛋"], ["乳", "奶", "奶粉"], ["菇", "菌"],
  ["紅麴"], ["海藻", "海帶", "紫菜"], ["黃豆", "大豆", "豆漿", "豆干"], ["麵粉", "小麥"], ["柑橘", "柳橙"], ["草莓"],
];

function familiesOf(text: string) {
  const value = compact(text);
  return INGREDIENT_FAMILIES.map((family, index) => family.some((term) => value.includes(compact(term))) ? index : -1).filter((index) => index >= 0);
}

export function sharedIngredient(rowText: string, recordText: string) {
  const left = new Set(familiesOf(rowText));
  const shared = familiesOf(recordText).find((index) => left.has(index));
  return shared === undefined ? "" : INGREDIENT_FAMILIES[shared][0];
}

const normalizeLot = (value: string) => compact(value).toUpperCase();

/** 從官方紀錄文字抽出批號／批次／有效日期。 */
export function extractLots(text: string) {
  const found: string[] = [];
  const source = String(text || "").normalize("NFKC");
  for (const match of source.matchAll(/(?:批號|批次|生產批號|Lot\s*(?:No\.?|Number)?|LOT)\s*[:：為是]?\s*([A-Za-z0-9][A-Za-z0-9\-_/.]{2,30})/gi)) found.push(match[1]);
  for (const match of source.matchAll(/(?:有效日期|有效期限|保存期限|賞味期限)\s*[:：為是]?\s*(\d{2,4}[./\-年]\d{1,2}[./\-月]\d{1,2})/g)) found.push(`EXP${match[1]}`);
  return unique(found.map((item) => item.replace(/[.。,，]$/, "")).filter((item) => item.length >= 3));
}

export function lotsOverlap(rowLot: string, recordLots: string[]) {
  const wanted = splitNames(rowLot).map(normalizeLot).filter((item) => item.length >= 3);
  if (!wanted.length || !recordLots.length) return null;
  const have = recordLots.map(normalizeLot);
  return wanted.some((lot) => have.some((item) => item === lot || item.endsWith(lot) || lot.endsWith(item)));
}

/* ---------------- 官方紀錄比對 ---------------- */

export type OfficialMatch = { item: OfficialItem; relation: Exclude<Relation, "news">; basis: string; matchType?: MatchType; matchedName?: string; queryName?: string };

const RELATION_RANK: Record<Relation, number> = { sameLot: 5, sameProduct: 4, supplyChain: 3, sameParty: 2, news: 1 };

function recordParties(item: OfficialItem) {
  return unique([...splitNames(item.company), ...splitNames(item.manufacturer)]);
}

function recordLotsOf(item: OfficialItem) {
  return item.lots?.length ? item.lots : extractLots([item.product, item.reason, item.action].join(" "));
}

const matchLabel = (type: MatchType, query: Variant, matched: string) =>
  type === "exact" ? `名稱「${matched}」相符`
    : type === "alias" ? `依別名表「${query.aliasFrom}」＝「${query.original}」，對應紀錄「${matched}」（保留原始名稱，仍須確認同一品牌／法人）`
      : `簡稱「${query.original}」與「${matched}」相符，只列為候選，不能認定為同一法人`;

export function officialMatches(row: UploadRow, items: OfficialItem[], aliases: AliasEntry[] = []): OfficialMatch[] {
  const keyword = clean(row.keyword);
  const partyInputs = [row.supplier, row.manufacturer, keyword].map(clean).filter(Boolean);
  const brandInputs = [row.brand, keyword].map(clean).filter(Boolean);
  const productInputs = [row.product, keyword].map(clean).filter(Boolean);
  const partyVariants = partyInputs.flatMap((name) => expandAliases(name, aliases)).filter((item) => item.core.length >= 2);
  const brandVariants = brandInputs.flatMap((name) => expandAliases(name, aliases)).filter((item) => item.core.length >= 2);
  const rowText = [row.product, row.contents, keyword].join(" ");
  const matches: OfficialMatch[] = [];

  for (const item of items) {
    if (item.matchable === false) continue;
    const parties = recordParties(item);
    let party: { type: MatchType; query: Variant; matched: string } | null = null;
    for (const query of partyVariants) {
      // 簡稱比對只用於關鍵字與短名稱（2–5 字）；完整公司名稱必須完全相同或有別名依據。
      const allowAbbr = query.original === keyword || query.core.length <= 5;
      for (const name of parties) {
        const type = nameMatch(query, name, allowAbbr);
        if (type && (!party || rankType(type) > rankType(party.type))) party = { type, query, matched: name };
      }
    }
    let brand: { type: MatchType; query: Variant; matched: string } | null = null;
    for (const query of brandVariants) {
      const brandNames = unique([...splitNames(item.brand), ...splitNames(item.company)]);
      for (const name of brandNames) {
        const type = nameMatch(query, name, query.original === keyword || query.core.length <= 5);
        if (type && (!brand || rankType(type) > rankType(brand.type))) brand = { type, query, matched: name };
      }
      // 品牌常寫在商品名稱中（例如「萬歲牌堅果…」）
      // 關鍵字出現在商品名稱中時，無法分辨是品牌還是商品，交由商品比對處理。
      if (!brand && query.original !== keyword && query.core.length >= 2 && compact(item.product).includes(query.core)) brand = { type: query.via === "alias" ? "alias" : "exact", query, matched: query.original };
    }
    // 業者與品牌都有對到時，採用較強的一種（例如市招「漢堡王」完全相符，優於公司名稱的簡稱相符）。
    const who = party && brand ? (rankType(brand.type) > rankType(party.type) ? brand : party) : party || brand;
    // 官方紀錄常把多個商品寫在同一欄，或在商品名前冠上品牌（例如「老協珍熬雞精、…滴雞精」）。
    const brandCores = [...brandVariants, ...partyVariants].map((variant) => variant.core).filter((core) => core.length >= 2);
    const recordProducts = unique([item.product, item.importItem || "", ...splitNames(item.product)].map((name) => {
      let core = compact(name);
      for (const brandCore of brandCores) if (core.startsWith(brandCore) && core.length > brandCore.length + 1) core = core.slice(brandCore.length);
      return core;
    }).filter(Boolean));
    const productHit = productInputs.some((name) => {
      if (!name) return false;
      const core = compact(name);
      if (recordProducts.some((candidate) => strongProductMatch(core, candidate))) return true;
      // 已確認業者／品牌時，3 字以上商品名被紀錄商品名包含即視為同商品；關鍵字查詢同理。
      // 關鍵字若已對到業者／品牌，就不再因為品牌字樣出現在商品名中而升級為「同商品」。
      const allowContain = name === keyword ? !who : Boolean(who);
      return allowContain && core.length >= 3 && recordProducts.some((candidate) => candidate.includes(core));
    });
    let relation: OfficialMatch["relation"] | null = null;
    let basis = "";
    if (productHit && who) {
      const lotResult = lotsOverlap(row.lot, recordLotsOf(item));
      relation = lotResult ? "sameLot" : "sameProduct";
      basis = `${matchLabel(who.type, who.query, who.matched)}，且商品名稱相符；` + (lotResult ? "批號亦相符，請立即核對該批次" : lotResult === false ? "但批號不同，請核對是否同批" : "批號不明，須核對批號與規格");
    } else if (productHit) {
      relation = "sameProduct";
      basis = "商品名稱相符，但業者／品牌尚未確認；批號不明，須人工核對";
    } else if (who) {
      const ingredient = sharedIngredient(rowText, `${item.product} ${item.importItem || ""}`);
      if (ingredient) {
        relation = "supplyChain";
        basis = `${matchLabel(who.type, who.query, who.matched)}；官方紀錄商品「${item.product}」與清單商品同屬「${ingredient}」原料／品類，建議核對原料來源或索取該批檢驗報告`;
      } else {
        relation = "sameParty";
        basis = `${matchLabel(who.type, who.query, who.matched)}；官方紀錄是其他商品「${item.product}」，只列為品牌／業者追蹤，不代表本商品違規`;
      }
    }
    if (relation) matches.push({ item, relation, basis, matchType: who?.type, matchedName: who?.matched, queryName: who?.query.original });
  }
  return matches.sort((a, b) => RELATION_RANK[b.relation] - RELATION_RANK[a.relation] || rankType(b.matchType) - rankType(a.matchType) || b.item.date.localeCompare(a.item.date));
}

function rankType(type?: MatchType) { return type === "exact" ? 3 : type === "alias" ? 2 : type === "abbreviation" ? 1 : 0; }

/* ---------------- 新聞比對 ---------------- */

function newsNames(item: NewsItem) {
  return unique([...(item.companies || []), ...(item.manufacturers || []), ...(item.importers || []), ...(item.suppliers || []), ...(item.retailers || []), ...(item.otherCompanies || []), ...(item.brands || [])]);
}

export function newsMatches(row: UploadRow, items: NewsItem[], aliases: AliasEntry[] = []) {
  const keyword = clean(row.keyword);
  const names = [row.supplier, row.manufacturer, row.brand, keyword].map(clean).filter(Boolean);
  const variants = names.flatMap((name) => expandAliases(name, aliases)).filter((item) => item.core.length >= 2);
  const products = [row.product].map(compact).filter((item) => item.length >= 4);
  const hits: { item: NewsItem; basis: string; matchType: MatchType; matched: string }[] = [];
  const seenEvents = new Set<string>();
  for (const item of items) {
    const eventKey = item.eventId || item.canonicalUrl || item.url;
    if (seenEvents.has(eventKey)) continue;
    const title = compact(item.title);
    const body = compact([item.note, ...(item.products || []), ...newsNames(item), ...(item.evidence || [])].join(" "));
    let hit: { basis: string; matchType: MatchType; matched: string } | null = null;
    for (const query of variants) {
      const minimum = /^[\p{Script=Han}]+$/u.test(query.core) ? 2 : 3;
      if (query.core.length < minimum) continue;
      const inTitle = title.includes(query.core);
      const inBody = body.includes(query.core);
      if (!inTitle && !inBody) continue;
      const matchType: MatchType = query.via === "alias" ? "alias" : "exact";
      const where = inTitle ? "新聞標題" : "新聞內文解析欄位";
      hit = { matchType, matched: query.original, basis: query.via === "alias" ? `${where}出現「${query.original}」（依別名表對應「${query.aliasFrom}」）；屬新聞線索，須開啟原文核對` : `${where}出現「${query.original}」；屬新聞線索，須開啟原文核對是否為同一品牌或業者` };
      break;
    }
    if (!hit) {
      const product = products.find((name) => title.includes(name) || (item.products || []).some((p) => strongProductMatch(p, name)));
      if (product) hit = { matchType: "exact", matched: row.product, basis: `新聞提及商品「${row.product}」；屬新聞線索，須核對品牌與業者` };
    }
    if (hit) { hits.push({ item, ...hit }); seenEvents.add(eventKey); }
    if (hits.length >= 5) break;
  }
  return hits;
}

/* ---------------- 彙整結果 ---------------- */

const STATUS_BY_RELATION: Record<Relation, Status> = {
  sameLot: "同商品／同批次",
  sameProduct: "同商品，批次不明或不同",
  supplyChain: "原料或供應鏈線索",
  sameParty: "同業者或品牌的其他商品",
  news: "一般新聞線索",
};

const NOTE_BY_STATUS: Record<Status, string> = {
  "同商品／同批次": "官方紀錄的商品與批號均與清單相符；請立即核對該批次並依內部程序處理。",
  "同商品，批次不明或不同": "官方紀錄與商品名稱相符，但批號不明或不同；請核對批號、規格與業者，不能直接認定為同一批次。",
  "原料或供應鏈線索": "建議加強查證：同業者曾有相關原料或品類紀錄，不代表本商品違規；建議核對原料來源或索取目前供貨批次檢驗報告。",
  "同業者或品牌的其他商品": "建議加強查證：只有品牌或業者相同，官方事件是其他商品；列為品牌／業者追蹤，不得因此判定本商品違規。",
  "一般新聞線索": "新聞僅為補充線索，不等同官方違規；須開啟原文並核對事件、日期與同一性。",
  "目前收錄資料未發現相關紀錄": "目前收錄資料未發現相關紀錄；不代表絕對沒有違規，請一併查看來源覆蓋狀態。",
  "資料不足": "至少需要商品、品牌、供應商或製造商名稱之一。",
};

export function makeQuery(row: UploadRow) {
  return unique([row.keyword, row.brand, row.product, row.supplier, row.manufacturer].map(clean).filter(Boolean)).slice(0, 3).join(" ");
}

export function checkRow(row: UploadRow, officialItems: OfficialItem[], newsItems: NewsItem[], aliases: AliasEntry[] = []): Result {
  const query = makeQuery(row);
  if (!query) return { ...row, query, status: "資料不足", count: 0, latest: "—", note: NOTE_BY_STATUS["資料不足"], evidence: [], candidates: [] };
  const official = officialMatches(row, officialItems, aliases).slice(0, 8);
  const news = newsMatches(row, newsItems, aliases);
  const evidence: Evidence[] = [
    ...official.map<Evidence>(({ item, relation, basis, matchType, matchedName, queryName }) => ({
      relation, kind: item.kind, title: item.product || item.company, date: item.date, source: [item.authority, item.channel].filter(Boolean).join("｜"), url: item.url, basis, matchType, matchedName, queryName,
      reason: item.reason, recordCompany: [item.company, item.manufacturer].filter(Boolean).join("／"), recordProduct: item.product, recordBrand: item.brand,
      lots: recordLotsOf(item), importItem: item.importItem, media: item.media, action: item.action, attachmentUrl: item.attachmentUrl,
    })),
    ...news.map<Evidence>(({ item, basis, matchType, matched }) => ({
      relation: "news", kind: item.manual ? "人工核准新聞線索" : item.parseStatus === "parsed" ? "新聞（內文已解析）" : "新聞（僅取得標題）", title: item.title, date: item.date,
      source: item.source || "新聞", url: item.articleUrl || item.url, basis, matchType, matchedName: matched,
      parsedProducts: item.products, parsedCompanies: newsNames(item), evidenceSentence: item.evidence?.[0], parseStatus: item.parseStatus,
      otherSources: (item.eventSources || []).filter((source) => source.url !== (item.articleUrl || item.url)),
    })),
  ];
  const candidateMap = new Map<string, Candidate>();
  for (const match of official) {
    if (!match.matchedName || !match.matchType || match.matchType === "exact") continue;
    const key = `${match.matchedName}|${match.matchType}`;
    const current = candidateMap.get(key);
    candidateMap.set(key, { name: match.matchedName, matchType: match.matchType, via: match.queryName || "", count: (current?.count || 0) + 1 });
  }
  const best = evidence.reduce<Relation | null>((top, item) => !top || RELATION_RANK[item.relation] > RELATION_RANK[top] ? item.relation : top, null);
  const status: Status = best ? STATUS_BY_RELATION[best] : "目前收錄資料未發現相關紀錄";
  const dates = evidence.map((item) => item.date).filter(Boolean).sort().reverse();
  return { ...row, query, status, count: evidence.length, latest: dates[0] || "—", note: NOTE_BY_STATUS[status], evidence, candidates: [...candidateMap.values()] };
}

export const STATUS_ORDER: Status[] = ["同商品／同批次", "同商品，批次不明或不同", "原料或供應鏈線索", "同業者或品牌的其他商品", "一般新聞線索", "目前收錄資料未發現相關紀錄", "資料不足"];
export const ADVISE_VERIFY: Status[] = ["原料或供應鏈線索", "同業者或品牌的其他商品"];
