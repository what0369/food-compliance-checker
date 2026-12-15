import test from "node:test";
import assert from "node:assert/strict";
import { canonicalUrl, groupNewsEvents } from "./lib/news-events.mjs";

test("去除追蹤參數並標準化網址", () => {
  assert.equal(canonicalUrl("http://www.example.com/news/123/?utm_source=fb&fbclid=x&id=9#top"), "https://www.example.com/news/123?id=9");
  assert.equal(canonicalUrl("https://news.example.com/a/amp/?ocid=1"), "https://news.example.com/a");
});

test("同網址只留一筆；不同媒體同事件合併為同一 eventId", () => {
  const items = groupNewsEvents([
    { title: "協發行白胡椒粉檢出蘇丹紅 衛生局下架 - A報", url: "https://a.example/n/1?utm_source=x", date: "2026-03-01", source: "A報" },
    { title: "協發行白胡椒粉檢出蘇丹紅 衛生局下架 - A報", url: "https://a.example/n/1", date: "2026-03-01", source: "A報", parseStatus: "parsed" },
    { title: "白胡椒粉驗出蘇丹紅！協發行產品遭衛生局下架 - B報", url: "https://b.example/2", date: "2026-03-02", source: "B報" },
    { title: "台中市抽驗手搖飲 29家不合格 - C報", url: "https://c.example/3", date: "2026-03-02", source: "C報" },
  ]);
  assert.equal(items.length, 3);
  assert.equal(items.find((item) => item.source === "A報").parseStatus, "parsed");
  const a = items.find((item) => item.source === "A報"); const b = items.find((item) => item.source === "B報"); const c = items.find((item) => item.source === "C報");
  assert.equal(a.eventId, b.eventId);
  assert.notEqual(a.eventId, c.eventId);
  assert.equal(a.eventSize, 2);
  assert.equal(a.eventSources, undefined, "來源清單不重複寫入檔案");
});
