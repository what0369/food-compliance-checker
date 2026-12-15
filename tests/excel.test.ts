import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { analyzeSheet, analyzeWorkbook } from "../src/lib/excel";

const toAoa = (sheet: unknown) => XLSX.utils.sheet_to_json<unknown[]>(sheet as XLSX.WorkSheet, { header: 1, defval: "", blankrows: true });

function workbook(sheets: Record<string, unknown[][]>) {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  // 經過實際 xlsx 寫入／讀取，確保與使用者上傳的檔案相同路徑。
  return XLSX.read(XLSX.write(book, { type: "array", bookType: "xlsx" }), { type: "array" });
}

describe("多工作表 Excel", () => {
  it("自動辨識不同位置的表頭、合併多工作表，並說明略過原因", () => {
    const book = workbook({
      "說明": [["本檔為採購清單"], ["請勿修改"]],
      "供應商A": [["2026 年採購清單"], [], ["品名", "供應商名稱", "批號", "統編"], ["白胡椒粉", "協發行有限公司", "L001", "12345678"], ["", "", "", ""], ["黑胡椒粒", "協發行有限公司", "", ""]],
      "供應商B": [["產品名稱", "品牌", "製造商／進口商名稱", "商品/廣告網址"], ["純橄欖油", "奧利塔", "某進口商", "https://shop.example/1"]],
      "空白": [],
      "只有表頭": [["產品名稱", "供應商"]],
    });
    const { reports, rows } = analyzeWorkbook(book, toAoa);
    const byName = Object.fromEntries(reports.map((report) => [report.name, report]));
    expect(rows).toHaveLength(3);
    expect(byName["供應商A"].status).toBe("read");
    expect(byName["供應商A"].headerRowIndex).toBe(2);
    expect(rows[0]).toMatchObject({ product: "白胡椒粉", supplier: "協發行有限公司", lot: "L001", taxId: "12345678", sheet: "供應商A", rowNumber: 4 });
    expect(byName["供應商B"].rows[0]).toMatchObject({ brand: "奧利塔", manufacturer: "某進口商", adUrl: "https://shop.example/1" });
    expect(byName["空白"]).toMatchObject({ status: "skipped", reason: "空白工作表" });
    expect(byName["只有表頭"]).toMatchObject({ status: "skipped" });
    expect(byName["說明"].status).toBe("needsMapping");
  });

  it("欄位歧義時要求使用者選擇，指定後可讀取", () => {
    const aoa = [["品牌／供應商", "商品代碼", "數量"], ["老協珍", "A01", "3"]];
    const first = analyzeSheet("歧義", aoa);
    expect(first.status).toBe("needsMapping");
    expect(first.ambiguous.map((item) => item.field).sort()).toEqual(["brand", "supplier"]);
    const fixed = analyzeSheet("歧義", aoa, { headerRowIndex: 0, mapping: { brand: 0 } });
    expect(fixed.status).toBe("read");
    expect(fixed.rows[0].brand).toBe("老協珍");
  });

  it("無法辨識的欄名可手動指定", () => {
    const aoa = [["名稱A", "名稱B"], ["熬雞精", "老協珍"]];
    expect(analyzeSheet("自訂", aoa).status).toBe("needsMapping");
    const fixed = analyzeSheet("自訂", aoa, { headerRowIndex: 0, mapping: { product: 0, brand: 1 } });
    expect(fixed.rows[0]).toMatchObject({ product: "熬雞精", brand: "老協珍" });
  });

  it("統編與網址為選填，缺少時仍可讀取", () => {
    const report = analyzeSheet("最少欄位", [["商品名稱"], ["熬雞精"]]);
    expect(report.status).toBe("read");
    expect(report.rows[0].taxId).toBe("");
  });
});

describe("略過工作表", () => {
  it("使用者可略過不需要的工作表，其他工作表照常讀取", () => {
    const book = workbook({ "2027優化": [["項目", "說明"], ["A", "B"]], "供應商": [["商品名稱", "供應商名稱"], ["熬雞精", "老協珍股份有限公司"]] });
    const { reports, rows } = analyzeWorkbook(book, toAoa, { "2027優化": { skip: true } });
    expect(reports.find((r) => r.name === "2027優化")).toMatchObject({ status: "skipped", reason: "使用者選擇略過這張工作表" });
    expect(rows).toHaveLength(1);
  });
});
