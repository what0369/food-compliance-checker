import { describe, expect, it } from "vitest";
import { checkRow, expandAliases, extractLots, officialMatches } from "../src/lib/matching";
import type { AliasEntry, NewsItem, OfficialItem, UploadRow } from "../src/lib/types";

const row = (patch: Partial<UploadRow>): UploadRow => ({ product: "", contents: "", supplier: "", brand: "", manufacturer: "", lot: "", taxId: "", adUrl: "", claimText: "", ...patch });
const record = (patch: Partial<OfficialItem>): OfficialItem => ({ kind: "地方衛生局官方食安事件", product: "", company: "", date: "2026-03-01", authority: "臺北市政府衛生局", reason: "", url: "https://example.gov.tw/a", ...patch });
const aliases: AliasEntry[] = [{ id: "olitalia", type: "brand", names: ["Olitalia", "奧利塔"], evidenceUrl: "https://example.com/brand" }];

describe("簡稱與別名", () => {
  it("輸入「協發」可找到「協發行」，但只列為候選", () => {
    const items = [record({ product: "白胡椒粉", company: "協發行有限公司" })];
    const result = checkRow(row({ keyword: "協發" }), items, []);
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0].matchType).toBe("abbreviation");
    expect(result.evidence[0].basis).toContain("不能認定為同一法人");
    expect(result.candidates).toEqual([expect.objectContaining({ name: "協發行有限公司", matchType: "abbreviation" })]);
  });

  it("完整公司名稱不會用簡稱亂配到其他公司", () => {
    const items = [record({ product: "白胡椒粉", company: "協發行有限公司" })];
    expect(officialMatches(row({ supplier: "協發行銷顧問股份有限公司" }), items)).toHaveLength(0);
  });

  it("奧利塔／Olitalia 以別名找到候選，並保留原始名稱", () => {
    const variants = expandAliases("奧利塔", aliases);
    expect(variants.map((item) => item.original)).toEqual(["奧利塔", "Olitalia"]);
    const items = [record({ kind: "不符合食品資訊", product: "PURE OLIVE OIL", brand: "OLITALIA", company: "某進口商有限公司" })];
    const result = checkRow(row({ product: "純橄欖油", brand: "奧利塔" }), items, [], aliases);
    expect(result.evidence[0].matchType).toBe("alias");
    expect(result.evidence[0].basis).toContain("奧利塔");
    expect(result.brand).toBe("奧利塔");
  });

  it("別名也用於新聞比對", () => {
    const news: NewsItem[] = [{ title: "Olitalia 橄欖油檢出礦物油 下架", url: "https://news.example/1", date: "2026-02-01", source: "測試" }];
    const result = checkRow(row({ brand: "奧利塔" }), [], news, aliases);
    expect(result.status).toBe("一般新聞線索");
    expect(result.evidence[0].basis).toContain("別名");
  });
});

describe("同品牌不同商品與批號", () => {
  const items = [record({ product: "白醬鱈魚米漢堡", company: "老協珍股份有限公司", reason: "檢出李斯特菌，批號：A20260301", brand: "老協珍" })];

  it("同品牌其他商品只列為品牌追蹤", () => {
    const result = checkRow(row({ product: "熬雞精", brand: "老協珍" }), items, []);
    expect(result.status).toBe("同業者或品牌的其他商品");
    expect(result.note).toContain("建議加強查證");
    expect(result.evidence[0].basis).toContain("品牌／業者追蹤");
  });

  it("同商品同批次", () => {
    expect(extractLots(items[0].reason)).toContain("A20260301");
    const result = checkRow(row({ product: "白醬鱈魚米漢堡", brand: "老協珍", lot: "A20260301" }), items, []);
    expect(result.status).toBe("同商品／同批次");
  });

  it("同商品但批號不同或不明", () => {
    expect(checkRow(row({ product: "白醬鱈魚米漢堡", brand: "老協珍", lot: "B999" }), items, []).status).toBe("同商品，批次不明或不同");
    expect(checkRow(row({ product: "白醬鱈魚米漢堡", brand: "老協珍" }), items, []).status).toBe("同商品，批次不明或不同");
  });

  it("同業者曾有花椒粉邊境不合格，查到其他含花椒產品時提示原料", () => {
    const border = [record({ kind: "邊境查驗不合格", product: "花椒粉", company: "香料進口有限公司", importItem: "花椒粉", lots: ["L123"] })];
    const result = checkRow(row({ product: "麻辣鍋底", contents: "牛油、花椒、辣椒", supplier: "香料進口有限公司" }), border, []);
    expect(result.status).toBe("原料或供應鏈線索");
    expect(result.evidence[0].basis).toContain("花椒");
  });

  it("官方紀錄商品名冠品牌或多品項並列時，仍判為同商品", () => {
    const ads = [record({ kind: "違規食品廣告", product: "老協珍熬雞精、芳茲日月養生滴雞精", company: "老協珍股份有限公司/陳O威" })];
    expect(checkRow(row({ product: "熬雞精", brand: "老協珍" }), ads, []).status).toBe("同商品，批次不明或不同");
    expect(checkRow(row({ product: "滴雞精禮盒", brand: "老協珍" }), ads, []).status).not.toBe("同商品，批次不明或不同");
  });

  it("以品牌關鍵字查詢時，品牌出現在商品名中只列品牌追蹤", () => {
    const ads = [record({ kind: "違規食品廣告", product: "老協珍熬雞精", company: "老協珍股份有限公司" })];
    expect(checkRow(row({ keyword: "老協珍" }), ads, []).status).toBe("同業者或品牌的其他商品");
    expect(checkRow(row({ keyword: "熬雞精" }), ads, []).status).toBe("同商品，批次不明或不同");
  });

  it("查「漢堡王」可找到名冊中的「台鋼漢堡王…(市招：漢堡王)」", () => {
    const items = [record({ product: "臺北市政府衛生局公布114年第2波散裝飲冰品及配料抽驗結果", company: "台鋼漢堡王股份有限公司士林門市部", brand: "漢堡王" })];
    const result = checkRow(row({ keyword: "漢堡王" }), items, []);
    expect(result.evidence).toHaveLength(1);
    expect(result.status).toBe("同業者或品牌的其他商品");
    expect(result.evidence[0].matchType).toBe("exact");
    expect(result.evidence[0].basis).toContain("名稱「漢堡王」相符");
  });

  it("未命中時顯示目前收錄資料未發現相關紀錄", () => {
    expect(checkRow(row({ product: "原味燕麥片", supplier: "日常食品股份有限公司" }), items, []).status).toBe("目前收錄資料未發現相關紀錄");
  });
});

describe("新聞事件合併", () => {
  it("同一事件多家媒體只算一次，其他來源附在證據中", () => {
    const sources = [{ title: "A", url: "https://a.example/1", source: "A報", date: "2026-02-01" }, { title: "B", url: "https://b.example/1", source: "B報", date: "2026-02-01" }];
    const news: NewsItem[] = [
      { title: "協發行胡椒粉不合格 下架", url: "https://a.example/1", date: "2026-02-01", source: "A報", eventId: "e1", eventSources: sources },
      { title: "協發行胡椒粉不合格遭下架", url: "https://b.example/1", date: "2026-02-01", source: "B報", eventId: "e1", eventSources: sources },
    ];
    const result = checkRow(row({ supplier: "協發行有限公司" }), [], news);
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0].otherSources).toHaveLength(1);
  });
});

describe("名冊業者查詢", () => {
  it("查「御華興」可找到販售業者，查「好好傳統粿店」可找到來源廠商", () => {
    const items = [record({ product: "發粿", company: "御華興食品股份有限公司饒河分公司", manufacturer: "好好傳統粿店", reason: "玫瑰紅B陽性" })];
    expect(checkRow(row({ keyword: "御華興" }), items, []).evidence).toHaveLength(1);
    expect(checkRow(row({ keyword: "好好傳統粿店" }), items, []).evidence).toHaveLength(1);
    expect(checkRow(row({ product: "發粿", supplier: "御華興" }), items, []).status).toBe("同商品，批次不明或不同");
  });
});
