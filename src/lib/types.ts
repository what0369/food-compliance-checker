export type FieldKey = "product" | "brand" | "supplier" | "manufacturer" | "contents" | "lot" | "taxId" | "adUrl" | "claimText";

export type UploadRow = {
  product: string;
  contents: string;
  supplier: string;
  brand: string;
  manufacturer: string;
  lot: string;
  taxId: string;
  adUrl: string;
  claimText: string;
  keyword?: string;
  sheet?: string;
  rowNumber?: number;
};

export type OfficialItem = {
  kind: string;
  product: string;
  company: string;
  date: string;
  authority: string;
  reason: string;
  url: string;
  manufacturer?: string;
  brand?: string;
  media?: string;
  action?: string;
  city?: string;
  sourceLayer?: string;
  /** central：食藥署中央資料；local：地方衛生局（直接或轉載） */
  layer?: "central" | "local";
  /** 直接收錄／食藥署轉載 */
  channel?: string;
  sourceId?: string;
  matchable?: boolean;
  parseStatus?: string;
  lots?: string[];
  importItem?: string;
  origin?: string;
  attachmentUrl?: string;
  retainedFromPrevious?: boolean;
  lastRetrievedAt?: string;
  correctionIssueUrl?: string;
  correctionNote?: string;
  correctionApprovedAt?: string;
};

export type NewsSourceRef = { title: string; url: string; source: string; date: string };

export type NewsItem = {
  title: string;
  url: string;
  articleUrl?: string;
  canonicalUrl?: string;
  date: string;
  source: string;
  region?: string;
  manual?: boolean;
  note?: string;
  products?: string[];
  companies?: string[];
  brands?: string[];
  manufacturers?: string[];
  importers?: string[];
  suppliers?: string[];
  retailers?: string[];
  otherCompanies?: string[];
  evidence?: string[];
  parseStatus?: "parsed" | "titleOnly";
  parseMessage?: string;
  eventId?: string;
  eventSources?: NewsSourceRef[];
  correctionIssueUrl?: string;
  correctionNote?: string;
  correctionApprovedAt?: string;
  approvedAt?: string;
  issueUrl?: string;
  originalParsedEntities?: Partial<Record<"products" | "companies" | "brands" | "manufacturers" | "importers" | "suppliers" | "retailers" | "otherCompanies" | "evidence", string[]>>;
};

export type AliasEntry = {
  id: string;
  type: "brand" | "company";
  names: string[];
  evidenceUrl: string;
  evidenceNote?: string;
};

export type Relation = "sameLot" | "sameProduct" | "sameParty" | "supplyChain" | "news";
export type MatchType = "exact" | "alias" | "abbreviation";

export type Status =
  | "同商品／同批次"
  | "同商品，批次不明或不同"
  | "原料或供應鏈線索"
  | "同業者或品牌的其他商品"
  | "一般新聞線索"
  | "目前收錄資料未發現相關紀錄"
  | "資料不足";

export type Evidence = {
  relation: Relation;
  kind: string;
  title: string;
  date: string;
  source: string;
  url: string;
  basis: string;
  matchType?: MatchType;
  matchedName?: string;
  queryName?: string;
  reason?: string;
  recordCompany?: string;
  recordProduct?: string;
  recordBrand?: string;
  lots?: string[];
  importItem?: string;
  media?: string;
  action?: string;
  attachmentUrl?: string;
  parsedProducts?: string[];
  parsedCompanies?: string[];
  evidenceSentence?: string;
  parseStatus?: "parsed" | "titleOnly";
  otherSources?: NewsSourceRef[];
};

export type Candidate = { name: string; matchType: MatchType; via: string; count: number };

export type Result = UploadRow & {
  status: Status;
  count: number;
  latest: string;
  note: string;
  query: string;
  evidence: Evidence[];
  candidates: Candidate[];
};

export type SourceStatus = {
  id: string;
  name: string;
  group: "central" | "local" | "news" | "manual";
  city?: string;
  channel: string;
  status: string;
  ok: boolean;
  recordCount: number;
  lastSuccessAt?: string | null;
  coverage?: { from?: string; to?: string; note?: string };
  message?: string;
  url?: string;
  failures?: { url: string; code?: string; label: string }[];
};

export type Manifest = {
  version: string;
  generatedAt: string;
  period: { start: string; end: string };
  sources: SourceStatus[];
  counts: Record<string, number>;
};
