import { INTAKE_URL } from "../config";

export type SubmitResult = { ok: boolean; status: "created" | "existing" | "pending" | "invalid" | "rate_limited" | "busy" | "error" | "rejected" | "legacy"; message: string; issueNumber?: number | null };

const TRACKING = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|yclid|igshid|mc_cid|mc_eid|ocid|cmpid|ref|ref_src|ref_url|from|feature|share|shared|spm|_ga|outputType|amp|output|s_cid|cid|srcid|track|tracking|campaign)$/i;

/** 與更新程式、Apps Script 相同的網址標準化規則。 */
export function canonicalUrl(input: string) {
  let url: URL;
  try { url = new URL(input.trim()); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  url.hash = ""; url.protocol = "https:";
  url.hostname = url.hostname.toLowerCase().replace(/^(m\.|amp\.)/, "");
  if (/news\.google\.com$/.test(url.hostname)) { url.search = ""; return url.href; }
  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key);
  url.pathname = url.pathname.replace(/\/amp\/?$/i, "/").replace(/\/+$/, "") || "/";
  const sorted = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  url.search = sorted.length ? `?${new URLSearchParams(sorted)}` : "";
  return url.href;
}

function clientId() {
  try {
    const key = "fcc-client-id";
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const value = crypto.randomUUID();
    localStorage.setItem(key, value);
    return value;
  } catch { return "anon"; }
}

/** 送往匿名提交端點。以 text/plain 傳 JSON，避免 CORS 預檢。 */
export async function submitToIntake(payload: Record<string, unknown>, fetcher: typeof fetch = (...args) => fetch(...args)): Promise<SubmitResult> {
  const response = await fetcher(INTAKE_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ ...payload, clientId: clientId(), website: "" }), redirect: "follow" });
  const text = await response.text();
  try { return JSON.parse(text) as SubmitResult; }
  catch { return { ok: response.ok, status: "legacy", message: response.ok ? "已送出，但提交入口仍是舊版，無法回傳審核狀態；請管理者更新 Apps Script。" : "送出失敗，請稍後再試。" }; }
}
