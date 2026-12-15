import { describe, expect, it } from "vitest";
import { createReviewClient, reviewKind } from "../src/lib/review";
import { canonicalUrl } from "../src/lib/submit";

function recorder() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    calls.push({ method: init.method || "GET", path: url.replace("https://api.github.com", ""), body: init.body ? JSON.parse(String(init.body)) : undefined });
    return init.method === "POST" && url.endsWith("/dispatches") ? new Response(null, { status: 204 }) : new Response(JSON.stringify({}), { status: 200 });
  }) as typeof fetch;
  return { calls, fetcher };
}

describe("管理審核", () => {
  it("拒絕只留言、加標籤、關閉案件，不觸發任何流程或寫入資料", async () => {
    const { calls, fetcher } = recorder();
    await createReviewClient("t", fetcher).reject(7, "非食品事件");
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /repos/what0369/food-compliance-checker/issues/7/comments",
      "POST /repos/what0369/food-compliance-checker/issues/7/labels",
      "PATCH /repos/what0369/food-compliance-checker/issues/7",
    ]);
    expect(JSON.stringify(calls)).not.toMatch(/dispatches|contents|pages/);
    expect((calls[0].body as { body: string }).body).toContain("非食品事件");
  });

  it("核准以 workflow_dispatch 一次送出多件", async () => {
    const { calls, fetcher } = recorder();
    await createReviewClient("t", fetcher).approve([3, 5]);
    expect(calls[0].path).toBe("/repos/what0369/food-compliance-checker/actions/workflows/review-approve.yml/dispatches");
    expect(calls[0].body).toEqual({ ref: "main", inputs: { issues: "3,5" } });
  });

  it("只辨識三種審核類型", () => {
    expect(reviewKind({ title: "新聞線索：abc" })).toBe("news");
    expect(reviewKind({ title: "修正每日資料更新" })).toBeNull();
  });

  it("前端網址標準化與更新程式一致（去追蹤參數）", () => {
    expect(canonicalUrl("http://news.example.com/a/1/?utm_source=line&id=3#x")).toBe("https://news.example.com/a/1?id=3");
  });
});
