import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = await mkdtemp(join(tmpdir(), "fcc-testing-"));
const { parseTestingPage, splitOwner, isNoteworthy, testingRecord, crawlTesting, monthsBetween } = await import("./update-fda-testing.mjs");

const td = (v) => `<td class="'txt_C'">${v}</td>`;
const row = (cells) => `<tr>${cells.map(td).join("")}</tr>`;
const page = (total, rows) => `<p>共有 <span>${total}</span> 筆搜尋結果</p><table class="rwd-table" cellpadding="0"><thead><tr><th>項次</th></tr></thead><tbody>${rows.map(row).join("")}</tbody></table>`;
const PASS = ["1", "全聯實業股份有限公司基隆中和分公司", "基隆市中山區中和路77號", "胡蘿蔔", "115  -9    -1    ", "農藥殘留", "合格", "", "", ""];
const WATCH = ["2", "詠誠烘焙原料行", "台中市西區公德里精誠路319號1樓", "花生粉", "115  -8    -5    ", "真菌毒素", "-", "", "", "初抽驗不合格，複抽驗時現場無花生粉可供抽驗，列為加強管理"];
const FAIL = ["3", "阿潭ㄟ店中園店(綠旺有限公司)", "桃園市中壢區中園路112號", "高麗菜", "115 -7 -2", "農藥殘留", "不合格", "食品安全衛生管理法第15條", "6萬元", "已限期改正"];

test("解析查核及檢驗平台頁面（真實欄位格式）", () => {
  const parsed = parseTestingPage(page("64,892", [PASS, WATCH, FAIL]));
  assert.equal(parsed.total, 64892);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[1].note, WATCH[9]);
});

test("只收錄不合格、加強管理或裁罰；業者與市招寫法相反時自動判斷", () => {
  const [pass, watch, fail] = parseTestingPage(page(3, [PASS, WATCH, FAIL])).rows;
  assert.equal(isNoteworthy(pass), false);
  assert.equal(isNoteworthy(watch), true);
  assert.equal(isNoteworthy(fail), true);
  assert.deepEqual(splitOwner("香港隆華燒臘店(香港隆華燒臘小廚)"), { company: "香港隆華燒臘店", brand: "香港隆華燒臘小廚" });
  assert.deepEqual(splitOwner("阿潭ㄟ店中園店(綠旺有限公司)"), { company: "綠旺有限公司", brand: "阿潭ㄟ店中園店" });
  const record = testingRecord(fail);
  assert.equal(record.date, "2026-07-02");
  assert.equal(record.authority, "桃園市政府衛生局");
  assert.match(record.reason, /農藥殘留：不合格；違反 食品安全衛生管理法第15條/);
  assert.match(record.action, /裁罰金額 6萬元/);
  assert.match(record.url, /OwnerName=/);
  assert.equal(testingRecord(watch).city, "臺中市");
});

test("依月份分段、頁數上限回補，下次接續；筆數沒變的已完成月份略過", async () => {
  const period = { start: "2026-11-01", end: "2026-12-20" };
  assert.deepEqual(monthsBetween(period.start, period.end), ["2026-11", "2026-12"]);
  const requests = [];
  const pages = { "2026/12/01": [[FAIL, PASS], [PASS]], "2026/11/01": [[PASS, WATCH], [PASS, PASS], [PASS]] };
  const totals = { "2026/12/01": 3, "2026/11/01": 5 };
  const read = async (url) => {
    requests.push(url);
    const params = new URL(url).searchParams;
    const key = params.get("dateS");
    return page(totals[key], pages[key][Number(params.get("idx") || 0)] || []);
  };
  const first = await crawlTesting(period, {}, { read, budget: 3, delay: 0, pageSize: 2 });
  assert.equal(first.pagesRead, 3);
  assert.equal(first.months["2026-12"].complete, true);
  assert.equal(first.months["2026-11"].complete, false, "上限用完，11 月尚未讀完");
  assert.equal(first.months["2026-11"].nextIdx, 1);
  assert.deepEqual(first.records.map((r) => r.product), ["高麗菜"]);
  requests.length = 0;
  const second = await crawlTesting(period, { months: first.months }, { read, budget: 10, delay: 0, pageSize: 2 });
  assert.equal(second.months["2026-11"].complete, true);
  assert.deepEqual(second.records.map((r) => r.product).sort(), ["花生粉", "高麗菜"]);
  assert.equal(requests.filter((u) => u.includes("2026%2F12%2F01")).length, 1, "12 月筆數沒變，只讀第 1 頁確認");
  totals["2026/12/01"] = 4; pages["2026/12/01"] = [[FAIL, PASS], [PASS, FAIL]];
  const third = await crawlTesting(period, { months: second.months }, { read, budget: 10, delay: 0, pageSize: 2 });
  assert.equal(third.months["2026-12"].records.length, 2, "筆數改變時重新讀取該月");
});

test("讀取失敗時保留上次完成的月份資料", async () => {
  const period = { start: "2026-12-01", end: "2026-12-20" };
  const done = { months: { "2026-12": { complete: true, count: 3, range: "2026/12/01-2026/12/31", records: [{ product: "舊紀錄" }] } } };
  const result = await crawlTesting(period, done, { read: async () => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }, budget: 5, delay: 0 });
  assert.deepEqual(result.records.map((r) => r.product), ["舊紀錄"]);
  assert.equal(result.failures[0].label, "連線逾時");
});

test("真實 HTML：每列沒有 </tr>、欄位以 HTML 實體編碼，仍能完整解析", () => {
  const enc = (text) => [...text].map((ch) => /[\x20-\x7e]/.test(ch) ? ch : `&#${ch.codePointAt(0)};`).join("");
  const cell = (v) => `<td class=&#39;txt_C&#39; >${enc(v)}</td>`;
  const html = `共有<span class="nabred"> 2054 </span>筆搜尋結果</p>\r\n<table class="rwd-table" cellpadding="0" cellspacing="0">\r\n<thead>\r\n<tr><th class='txt_C'width=4% >項次</th><th class='txt_C' >備註</th></tr>\r\n</thead>\r\n<tbody>\r\n`
    + `<tr>${["1", "祥鑫山海產行", "嘉義市西區育人路438巷282號", "冷凍台灣鯛魚片(活魚生鯛魚肉)", "115  -8    -26   ", "重金屬", "合格", "", "", ""].map(cell).join("")}`
    + `<tr>${["2", "詠誠烘焙原料行", "台中市西區公德里精誠路319號1樓", "花生粉", "115  -8    -5    ", "真菌毒素", "-", "", "", "初抽驗不合格，複抽驗時現場無花生粉可供抽驗，列為加強管理"].map(cell).join("")}`
    + `<tr>${["3", "某商行", "臺北市中正區", "冬瓜茶", "115 -8 -1", "食品微生物", "合格", "", "", ""].map(cell).join("")}</tr>\r\n</tbody></table>`;
  const parsed = parseTestingPage(html);
  assert.equal(parsed.total, 2054);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[1].name, "詠誠烘焙原料行");
  assert.equal(parsed.rows.filter(isNoteworthy).length, 1);
});

test("結果為「-」時理由只寫檢驗項目", () => {
  const record = testingRecord({ name: "詠誠烘焙原料行", address: "台中市西區", product: "花生粉", date: "115 -8 -5", item: "真菌毒素", result: "-", law: "", fine: "", note: "列為加強管理" });
  assert.equal(record.reason, "真菌毒素");
});
