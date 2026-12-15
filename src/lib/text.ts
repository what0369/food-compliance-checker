export const clean = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();

/** 比對用：轉小寫、全形轉半形、移除空白與標點符號。 */
export const compact = (value: unknown) =>
  String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[臺]/g, "台")
    .replace(/[\s　\p{P}\p{S}]/gu, "");

const COMPANY_SUFFIX = /(股份有限公司|有限公司|有限責任|企業社|實業社|商行|商號|行號|公司|工廠|食品廠|合作社|co(rp)?(oration)?|ltd|inc|limited|spa|srl|gmbh)$/g;

/** 業者核心名稱：去除公司型態字尾（重複去除，例如「XX 食品股份有限公司」→「XX食品」）。 */
export function companyCore(value: unknown) {
  let core = compact(value);
  for (let i = 0; i < 3; i += 1) {
    const next = core.replace(COMPANY_SUFFIX, "");
    if (next === core) break;
    core = next;
  }
  return core;
}

/** 一個欄位可能有多個名稱，例如「東森健康生醫股份有限公司/王O麟」或「A、B」。 */
export function splitNames(value: unknown) {
  return clean(value)
    .split(/[\/／、;；|｜]|(?:\s+及\s+)/)
    .map(clean)
    .filter((name) => name.length > 0 && !/^[a-z]?O+[a-z]?$/i.test(name) && !/^[\p{Script=Han}]O[\p{Script=Han}]*$/u.test(name));
}

export const unique = <T,>(items: T[]) => [...new Set(items)];
