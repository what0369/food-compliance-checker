import { clean } from "./text";
import type { FieldKey, UploadRow } from "./types";

export type FieldDef = { key: FieldKey; label: string; synonyms: string[]; identity: boolean; optional?: boolean };

/** 常見欄名。比對時會去除空白、全形與括號內說明。 */
export const FIELD_DEFS: FieldDef[] = [
  { key: "product", label: "商品名稱", identity: true, synonyms: ["品項名稱", "產品名稱", "商品名稱", "子產品名稱", "品名", "產品", "商品", "貨品名稱", "料號名稱", "物料名稱", "商品品名", "product", "productname", "item", "itemname"] },
  { key: "brand", label: "品牌", identity: true, synonyms: ["品牌完整名稱", "品牌名稱", "品牌", "商家名稱", "牌名", "brand"] },
  { key: "supplier", label: "供應商／業者", identity: true, synonyms: ["供應商名稱", "供應商", "供貨商", "廠商名稱", "廠商", "公司登記名稱", "公司名稱", "業者名稱", "業者", "商戶名稱", "提案公司", "vendor", "supplier", "suppliername"] },
  { key: "manufacturer", label: "製造商／進口商", identity: true, synonyms: ["製造商／進口商名稱", "製造商/進口商名稱", "製造商名稱", "製造商", "製造廠", "進口商名稱", "進口商", "代工廠", "manufacturer", "importer"] },
  { key: "contents", label: "內容物／原料", identity: false, synonyms: ["完整內容物", "內容物名稱", "內容物", "成分", "原料", "原物料", "主要原料", "ingredients"] },
  { key: "lot", label: "批號", identity: false, optional: true, synonyms: ["批號", "批次", "生產批號", "lot", "lotno", "batch", "有效日期", "有效期限"] },
  { key: "taxId", label: "統一編號（選填）", identity: false, optional: true, synonyms: ["統一編號", "統編", "營利事業統一編號", "taxid"] },
  { key: "adUrl", label: "商品／廣告網址（選填）", identity: false, optional: true, synonyms: ["商品／廣告網址", "商品/廣告網址", "廣告網址", "商品網址", "產品網址", "網址", "連結", "url"] },
  { key: "claimText", label: "宣稱文字（選填）", identity: false, optional: true, synonyms: ["購物頁宣稱文字", "廣告宣稱文字", "宣稱文字", "廣告文字", "功效宣稱"] },
];

/** 不屬於名稱欄位的字樣（例如「供應商代碼」「廠商地址」）。 */
const NOT_NAME = /代碼|代號|編號|地址|電話|傳真|聯絡|窗口|email|信箱|日期|數量|金額|單價|價格|規格|單位|備註|狀態|類別|分類/i;

export const normalizeHeader = (value: unknown) =>
  String(value ?? "").normalize("NFKC").toLowerCase().replace(/[（(][^）)]*[）)]/g, "").replace(/[\s　_\-:：*＊]/g, "").replace(/[／/]/g, "/");

type HeaderHit = { field: FieldKey; strength: number };

export function headerHits(header: unknown): HeaderHit[] {
  const value = normalizeHeader(header);
  if (!value) return [];
  const hits: HeaderHit[] = [];
  for (const def of FIELD_DEFS) {
    let strength = 0;
    for (const synonym of def.synonyms) {
      const target = normalizeHeader(synonym);
      if (value === target) strength = Math.max(strength, 3);
      else if (value.includes(target) && target.length >= 2) strength = Math.max(strength, 2);
    }
    const idField = def.key === "lot" || def.key === "taxId" || def.key === "adUrl";
    if (strength && !idField && NOT_NAME.test(value)) strength = 0;
    if (strength) hits.push({ field: def.key, strength });
  }
  // 「製造商／進口商名稱」同時包含「名稱」等字，優先保留最強者。
  const best = Math.max(0, ...hits.map((hit) => hit.strength));
  return hits.filter((hit) => hit.strength === best);
}

export type Mapping = Partial<Record<FieldKey, number>>;
export type SheetReport = {
  name: string;
  status: "read" | "skipped" | "needsMapping";
  reason: string;
  headerRowIndex: number;
  headers: string[];
  mapping: Mapping;
  ambiguous: { field: FieldKey; columns: number[] }[];
  unrecognized: number[];
  rowCount: number;
  skippedRows: number;
  rows: UploadRow[];
};

const isEmptyRow = (cells: unknown[]) => cells.every((cell) => !clean(cell));

function analyzeHeaderRow(cells: unknown[]) {
  const byField = new Map<FieldKey, { column: number; strength: number }[]>();
  const conflictColumns: number[] = [];
  cells.forEach((cell, column) => {
    const hits = headerHits(cell);
    if (hits.length > 1) conflictColumns.push(column);
    for (const hit of hits) byField.set(hit.field, [...(byField.get(hit.field) || []), { column, strength: hit.strength }]);
  });
  return { byField, conflictColumns };
}

function scoreRow(cells: unknown[]) {
  const { byField } = analyzeHeaderRow(cells);
  const identity = FIELD_DEFS.filter((def) => def.identity && byField.has(def.key)).length;
  return identity ? identity * 10 + byField.size : 0;
}

/** 從工作表（二維陣列）辨識表頭與欄位。manual 為使用者手動指定的欄位對應。 */
export type ManualSheet = { headerRowIndex?: number; mapping?: Mapping; skip?: boolean };

export function analyzeSheet(name: string, aoa: unknown[][], manual?: ManualSheet): SheetReport {
  const base = { name, headerRowIndex: -1, headers: [] as string[], mapping: {} as Mapping, ambiguous: [] as SheetReport["ambiguous"], unrecognized: [] as number[], rowCount: 0, skippedRows: 0, rows: [] as UploadRow[] };
  if (manual?.skip) return { ...base, status: "skipped", reason: "使用者選擇略過這張工作表" };
  const rows = aoa.filter((cells) => Array.isArray(cells));
  if (!rows.some((cells) => !isEmptyRow(cells))) return { ...base, status: "skipped", reason: "空白工作表" };

  let headerRowIndex = manual?.headerRowIndex ?? -1;
  if (headerRowIndex < 0) {
    let bestScore = 0;
    rows.slice(0, 30).forEach((cells, index) => {
      const score = scoreRow(cells);
      if (score > bestScore) { bestScore = score; headerRowIndex = index; }
    });
  }
  if (headerRowIndex < 0) {
    const firstFilled = rows.findIndex((cells) => !isEmptyRow(cells));
    return { ...base, status: "needsMapping", headerRowIndex: firstFilled, headers: (rows[firstFilled] || []).map((cell) => clean(cell)), reason: "找不到可辨識的商品、品牌或業者欄名，請手動指定欄位" };
  }

  const headerCells = rows[headerRowIndex] || [];
  const headers = headerCells.map((cell, index) => clean(cell) || `第 ${index + 1} 欄`);
  const { byField, conflictColumns } = analyzeHeaderRow(headerCells);
  const mapping: Mapping = {};
  const ambiguous: SheetReport["ambiguous"] = [];
  for (const def of FIELD_DEFS) {
    const candidates = (byField.get(def.key) || []).sort((a, b) => b.strength - a.strength);
    if (!candidates.length) continue;
    const top = candidates.filter((item) => item.strength === candidates[0].strength);
    if (top.length > 1) ambiguous.push({ field: def.key, columns: top.map((item) => item.column) });
    else if (conflictColumns.includes(top[0].column) && (byField.get(def.key) || []).length === 1) ambiguous.push({ field: def.key, columns: [top[0].column] });
    else mapping[def.key] = top[0].column;
  }
  // 同一欄被多個欄位認領（例如「品牌／供應商」）時交由使用者決定。
  const claimed = new Map<number, FieldKey[]>();
  for (const [field, column] of Object.entries(mapping) as [FieldKey, number][]) claimed.set(column, [...(claimed.get(column) || []), field]);
  for (const [column, fields] of claimed) if (fields.length > 1) for (const field of fields) { delete mapping[field]; ambiguous.push({ field, columns: [column] }); }

  const finalMapping: Mapping = manual?.mapping ? { ...manual.mapping } : mapping;
  const finalAmbiguous = manual?.mapping ? [] : ambiguous;
  const used = new Set(Object.values(finalMapping));
  const unrecognized = headers.map((_, index) => index).filter((index) => !used.has(index) && clean(headerCells[index]));
  const hasIdentity = FIELD_DEFS.some((def) => def.identity && finalMapping[def.key] !== undefined);

  const report = { ...base, headerRowIndex, headers, mapping: finalMapping, ambiguous: finalAmbiguous, unrecognized };
  if (!hasIdentity) return { ...report, status: "needsMapping", reason: finalAmbiguous.length ? "欄位有歧義，請選擇正確欄位" : "未對應到商品、品牌或業者欄位，請手動指定" };
  if (finalAmbiguous.some((item) => FIELD_DEFS.find((def) => def.key === item.field)?.identity)) return { ...report, status: "needsMapping", reason: `欄位有歧義：${finalAmbiguous.map((item) => `${FIELD_DEFS.find((def) => def.key === item.field)?.label}可能是 ${item.columns.map((column) => `「${headers[column]}」`).join("或")}`).join("；")}` };

  const dataRows = rows.slice(headerRowIndex + 1);
  const headerKey = headerCells.map(normalizeHeader).join("|");
  const parsed: UploadRow[] = [];
  let skippedRows = 0;
  dataRows.forEach((cells, offset) => {
    if (isEmptyRow(cells)) return;
    if (cells.map(normalizeHeader).join("|") === headerKey) { skippedRows += 1; return; }
    const get = (field: FieldKey) => { const column = finalMapping[field]; return column === undefined ? "" : clean(cells[column]); };
    const row: UploadRow = { product: get("product"), brand: get("brand"), supplier: get("supplier"), manufacturer: get("manufacturer"), contents: get("contents"), lot: get("lot"), taxId: get("taxId"), adUrl: get("adUrl"), claimText: get("claimText"), sheet: name, rowNumber: headerRowIndex + offset + 2 };
    if (!row.product && !row.brand && !row.supplier && !row.manufacturer) { skippedRows += 1; return; }
    parsed.push(row);
  });
  if (!parsed.length) return { ...report, status: "skipped", reason: "有表頭但沒有可查核的資料列", skippedRows };
  const notes = [finalAmbiguous.length ? `選填欄位有歧義已略過：${finalAmbiguous.map((item) => FIELD_DEFS.find((def) => def.key === item.field)?.label).join("、")}` : "", skippedRows ? `略過 ${skippedRows} 列缺少名稱或重複表頭的列` : ""].filter(Boolean).join("；");
  return { ...report, status: "read", reason: notes || (manual?.mapping ? "已依手動指定欄位讀取" : "已自動辨識表頭"), rowCount: parsed.length, skippedRows, rows: parsed };
}

export type WorkbookLike = { SheetNames: string[]; Sheets: Record<string, unknown>; Workbook?: { Sheets?: { name?: string; Hidden?: number }[] } };
export type SheetToAoa = (sheet: unknown) => unknown[][];

export function analyzeWorkbook(workbook: WorkbookLike, toAoa: SheetToAoa, manual: Record<string, ManualSheet> = {}) {
  const reports = workbook.SheetNames.map((name) => {
    const hidden = workbook.Workbook?.Sheets?.find((sheet) => sheet.name === name)?.Hidden;
    const report = analyzeSheet(name, toAoa(workbook.Sheets[name]), manual[name]);
    return hidden && report.status === "read" ? { ...report, reason: `${report.reason}（隱藏工作表）` } : report;
  });
  return { reports, rows: reports.flatMap((report) => report.status === "read" ? report.rows : []) };
}
