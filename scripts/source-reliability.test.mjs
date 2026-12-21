import test from 'node:test';
import assert from 'node:assert/strict';
import { readSource, SourceError, assertReadablePage, failureInfo, settleResources, preserveFailedResources } from './source-fetch.mjs';
import { tainan } from './update-local-data.mjs';
import { exactReplacement, replaceAnnouncement, extractPdfText } from './update-local-announcements.mjs';
const now = new Date('2026-08-31T00:00:00Z');
const since = new Date('2025-01-01T00:00:00Z');
test('HTTP 200 的軟性404仍辨識原頁失效', () => {
  assert.throws(() => assertReadablePage('<script>location.href="/page/?mode=404";</script>'), error => error.code === 'missing');
  assert.doesNotThrow(() => assertReadablePage('<main>公告正文</main>'));
});
test('三類失敗分開標示', () => {
  assert.equal(failureInfo(new DOMException('timeout', 'TimeoutError')).code, 'timeout');
  assert.equal(failureInfo(new SourceError('missing', '404')).label, '原頁失效');
  assert.equal(failureInfo(new SourceError('attachment', '無文字')).label, '附件無法解析');
});
test('暫時錯誤重試，404不重試', async () => {
  let calls = 0;
  assert.equal(await readSource('https://test.invalid', { fetcher: async () => { if (++calls === 1) throw new TypeError('fetch failed'); return new Response('成功'); } }), '成功');
  assert.equal(calls, 2); calls = 0;
  await assert.rejects(readSource('https://test.invalid', { fetcher: async () => { calls++; return new Response('', { status: 404 }); } }), error => error.code === 'missing');
  assert.equal(calls, 1);
});
test('部分成功先收錄，失敗資源保留原擷取日期', async () => {
  const result = await settleResources([{ url: 'A' }, { url: 'B' }], async item => { if (item.url === 'B') throw new TypeError('fetch failed'); return [{ url: 'A', product: '新資料' }]; });
  const merged = preserveFailedResources(result, [{ url: 'A', product: '舊資料' }, { url: 'B', product: '保留' }], now, '2026-08-20');
  assert.equal(merged.records.length, 2);
  assert.equal(merged.retainedCount, 1);
  assert.equal(merged.records.find(x => x.url === 'B').lastRetrievedAt, '2026-08-20');
  assert.equal(merged.records.find(x => x.url === 'A').product, '新資料');
});
test('目錄整批故障保留全部；成功空清單不保留過期內容', () => {
  assert.equal(preserveFailedResources({ records: [], successfulUrls: [], failures: [{ url: '目錄' }], discoveryFailed: true }, [{ url: 'A' }, { url: 'B' }], now).retainedCount, 2);
  assert.equal(preserveFailedResources({ records: [], successfulUrls: ['A'], failures: [] }, [{ url: 'A' }], now).records.length, 0);
});
const firstId = 'e6f948cf-e7b9-4be9-9be4-f6d3992311d0';
const ids = [firstId, '51b3d901-697b-413f-95d6-105b868bcde5'];
test('臺南同資源 CSV 備援與民國日期轉換', async () => {
  const result = await tainan(since, now, async url => {
    if (url.includes(firstId)) return JSON.stringify({ data: [{ 抽驗日期: '1150108', 產品名稱: '測試產品', 受稽查廠商: '測試業者' }] });
    if (url.includes('/Api/')) throw new DOMException('timeout', 'TimeoutError');
    return '抽驗日期,產品名稱,受稽查廠商\r\n1150401,測試產品二,測試業者二';
  }, ids);
  assert.equal(result.records.length, 2);
  assert.equal(result.failures.length, 0);
  assert.equal(result.records[0].date, '2026-01-08');
  assert.equal(result.records[1].date, '2026-04-01');
  assert.equal(result.records[1].fallbackReason, '連線逾時');
  assert.match(result.records[1].downloadUrl, /ResourceCsvDownload/);
});
test('臺南某季完全失敗仍保留另一季', async () => {
  const result = await tainan(since, now, async url => {
    if (!url.includes(firstId)) throw new Error('fetch failed');
    return JSON.stringify({ data: [{ 抽驗日期: '1150108', 產品名稱: '測試產品' }] });
  }, ids);
  assert.equal(result.records.length, 1); assert.equal(result.failures.length, 1);
});
test('CSV回傳HTML不算成功', async () => {
  const result = await tainan(since, now, async url => url.includes('/Api/') ? '{}' : '<html>錯誤</html>', ids);
  assert.equal(result.failures.length, 2); assert.equal(result.records.length, 0);
});
test('替換網址須同標題、日期、官方來源且唯一', () => {
  const original = { title: '115年4月【後市場-農藥】', date: '2026-05-07', url: 'https://www.health.ntpc.gov.tw/article/old' };
  const good = { ...original, url: 'https://www.health.ntpc.gov.tw/article/new' };
  assert.deepEqual(exactReplacement(original, [good]), good);
  for (const bad of [{ ...good, date: '2026-05-08' }, { ...good, title: '其他農藥新聞' }, { ...good, url: 'https://example.com/article/new' }]) assert.equal(exactReplacement(original, [bad]), null);
  assert.equal(exactReplacement(original, [good, { ...good, url: 'https://www.health.ntpc.gov.tw/article/another' }]), null);
});
test('成功移除舊失敗；失敗仍保留舊成功證據', () => {
  const rows = replaceAnnouncement([{ url: 'A', parseStatus: 'failed' }, { url: 'B', parseStatus: 'parsed' }], 'A', [{ url: 'A', parseStatus: 'parsed' }]);
  assert.equal(rows.length, 2); assert.equal(rows.some(x => x.parseStatus === 'failed'), false);
  const retained = replaceAnnouncement([{ url: 'A', parseStatus: 'parsed', matchable: true }], 'A', [{ url: 'A', parseStatus: 'failed', matchable: false }]);
  assert.equal(retained.filter(x => x.matchable).length, 1); assert.equal(retained[0].retainedFromPrevious, true);
});
test('損壞PDF不能當作查無違規', async () => {
  const originalFetch = globalThis.fetch;
  try { globalThis.fetch = async () => new Response('not a pdf'); await assert.rejects(extractPdfText('https://test.invalid/file.pdf'), error => error.code === 'attachment'); }
  finally { globalThis.fetch = originalFetch; }
});

test('臺南資源 ID 由 data.gov.tw 資料集 API 動態取得，並揭露資料集涵蓋日期', async () => {
  const { tainanResourceIds, dateCoverage } = await import('./update-local-data.mjs');
  const found = await tainanResourceIds(async url => {
    assert.match(url, /data\.gov\.tw\/api\/v2\/rest\/dataset\//);
    return JSON.stringify({ result: { distribution: [{ resourceDownloadUrl: 'https://soa.tainan.gov.tw/Api/Service/Get/1f686310-c25e-47ec-b467-95a22fef8fe0', resourceFormat: 'JSON' }, { resourceDownloadUrl: 'https://data.tainan.gov.tw/File/ResourceCsvDownload/1f686310-c25e-47ec-b467-95a22fef8fe0', resourceFormat: 'CSV' }] } });
  });
  assert.ok(found.ids.includes('1f686310-c25e-47ec-b467-95a22fef8fe0'));
  assert.deepEqual(dateCoverage([{ 抽驗日期: '1131231' }, { 抽驗日期: '1130105' }]), { from: '2024-01-05', to: '2024-12-31' });
});
test('八個地方標示直接收錄／食藥署轉載／尚未接通', async () => {
  const { cityCoverage } = await import('./update-local-data.mjs');
  const period = { start: '2025-01-01', end: '2026-12-15' };
  const sources = [{ id: 'a', city: '臺北市', channel: '直接收錄', ok: true, recordCount: 0, coverage: { note: '官方資料集涵蓋 2022-01-03 至 2024-12-27，尚未公布查核期間資料（查核期間內無直接資料）' } }];
  const records = [{ city: '台北市', channel: '食藥署轉載', matchable: true }, { city: '花蓮縣', channel: '食藥署轉載', matchable: true }];
  const cities = Object.fromEntries(cityCoverage(records, sources, period).map(item => [item.city, item]));
  assert.equal(cities['臺北市'].directStatus, '直接收錄');
  assert.equal(cities['臺北市'].relayCount, 1);
  assert.match(cities['臺北市'].note, /查核期間內無直接資料/);
  assert.equal(cities['花蓮縣'].directStatus, '尚未接通');
  assert.deepEqual(cities['花蓮縣'].channels, ['尚未接通', '食藥署轉載']);
  assert.equal(Object.keys(cities).length, 8);
});
test('沒有公司字尾的店名也能從公告內文抽出（漢堡王案例）', async () => {
  const { parseHealthNewsDetail, groupedBusinessNames } = await import('./update-health-news.mjs');
  const body = '臺北市政府衛生局公布散裝冰飲及配料第二波抽驗結果，複驗仍不符規定者包括滿大人火鍋、我愛茶、漢堡王、鼎鍋鍋等8家業者，共10件產品不合格，已依食安法處3萬至4萬元罰鍰。';
  assert.deepEqual(groupedBusinessNames(body), ['滿大人火鍋', '我愛茶', '漢堡王', '鼎鍋鍋']);
  const html = `<span class="fdtitle">臺北市公布散裝冰飲第二波抽驗結果</span><h3 class="dataTitle">發布日期：2025/09/02 | 發布單位：臺北市政府衛生局</h3><div class="edit marginBot"><p>${body}</p></div>`;
  const records = parseHealthNewsDetail(html, { url: 'https://www.fda.gov.tw/tc/csmnewsContent.aspx?id=t1', title: '', date: '2025-09-02', authority: '臺北市政府衛生局' });
  assert.ok(records.some(r => r.company === '漢堡王' && r.matchable));
  const clean = parseHealthNewsDetail(html.replace(body, '抽驗50件，全數符合規定。'), { url: 'x', title: '', date: '2025-09-02', authority: '臺北市政府衛生局' });
  assert.equal(clean[0].matchable, false);
});
test('食藥署轉載公告只寫「詳如名冊」時，從附件 PDF 與照片檔名取出業者與市招（漢堡王案例）', async () => {
  const { parseHealthNewsWithAttachments, businessesFromText } = await import('./update-health-news.mjs');
  assert.deepEqual(businessesFromText('1.台鋼漢堡王股份有限公司士林門市部(市招：漢堡王).jpg'), [{ company: '台鋼漢堡王股份有限公司士林門市部', brand: '漢堡王' }]);
  assert.deepEqual(businessesFromText('3 1140620 冰品 春蘭新飲文化股份有限公司(市招：毛青茶室) 腸桿菌科'), [{ company: '春蘭新飲文化股份有限公司', brand: '毛青茶室' }]);
  assert.deepEqual(businessesFromText('臺北市政府衛生局114年飲料及冰品第2波抽驗不符合規定名冊.pdf'), []);
  const body = '第2波共計抽驗108件，檢驗結果10件不符合規定（詳如抽驗名冊），處分製造業者新臺幣3萬元以上罰鍰。';
  const link = (id, name) => `<a href="/tc/includes/GetFile.ashx?id=${id}" title="${name}(另開新視窗)">${name}</a>`;
  const html = `<span class="fdtitle">臺北市政府衛生局公布114年第2波散裝飲冰品及配料抽驗結果</span><h3 class="dataTitle">發布日期：2025/09/02 | 發布單位：臺北市政府衛生局</h3><div class="edit marginBot"><p>${body}</p></div>`
    + link('t398448', '臺北市政府衛生局114年飲料及冰品第2波抽驗符合規定名冊.pdf') + link('t398449', '臺北市政府衛生局114年飲料及冰品第2波抽驗不符合規定名冊.pdf')
    + link('t398450', '1.台鋼漢堡王股份有限公司士林門市部(市招：漢堡王).jpg') + link('t398455', '6.7.滿大人餐飲有限公司.jpg');
  const read = [];
  const records = await parseHealthNewsWithAttachments(html, { url: 'https://www.fda.gov.tw/tc/csmnewsContent.aspx?mid=267&id=t623752', title: '', date: '2025-09-02', authority: '臺北市政府衛生局' }, async (url) => { read.push(url); return '序號 抽驗日期 品名 業者\n9 1140620 紅茶 允鮮茗茶坊(市招：I love tea 松山店) 腸桿菌科'; }, async () => []);
  assert.deepEqual(read, ['https://www.fda.gov.tw/tc/includes/GetFile.ashx?id=t398449'], '只讀不符合規定名冊，不讀合格名冊');
  const byCompany = Object.fromEntries(records.map(r => [r.company, r]));
  assert.equal(byCompany['台鋼漢堡王股份有限公司士林門市部'].brand, '漢堡王');
  assert.ok(byCompany['滿大人餐飲有限公司']);
  assert.equal(byCompany['允鮮茗茶坊'].brand, 'I love tea 松山店');
  assert.ok(records.every(r => r.matchable && r.parseVersion === 6 && r.company), '不再保留沒有業者的空白紀錄');
});
test('名冊 PDF 表格跨行、含地址與檢驗值時，仍得到乾淨且不重複的業者', async () => {
  const { attachmentBusinesses } = await import('./update-health-news.mjs');
  const html = '<a href="/tc/includes/GetFile.ashx?id=t1" title="114年飲冰品第2波抽驗不符合規定名冊.pdf(另開新視窗)">x</a><a href="/tc/includes/GetFile.ashx?id=t2" title="1.台鋼漢堡王股份有限公司士林門市部(市招：漢堡王).jpg(另開新視窗)">y</a>';
  const pdf = '1 | 1140620 | 冰品 | 台鋼漢堡王股份有限公司士林門市部 | 已依食品安全衛生管理法第17\n2 | 1140620 | 紅茶 | 三德觀光大飯店股份有限公司/臺北市 | 腸桿菌科：57 CFU/mL\n3 | 1140620 | 青茶 | 春蘭新飲文化股份有限公司(市招：毛\n青茶室)/臺北市 | 腸桿菌科：19';
  const { businesses } = await attachmentBusinesses(html, 'https://www.fda.gov.tw/tc/csmnewsContent.aspx?id=t623752', async () => pdf, async () => []);
  const names = businesses.map(b => b.company).sort();
  assert.deepEqual(names, ['三德觀光大飯店股份有限公司', '台鋼漢堡王股份有限公司士林門市部', '春蘭新飲文化股份有限公司']);
  assert.equal(businesses.find(b => b.company.startsWith('台鋼')).brand, '漢堡王');
  assert.equal(businesses.find(b => b.company.startsWith('春蘭')).brand, '毛青茶室');
});
test('跨行合併黏到前一格文字時，去除前綴並保留乾淨名稱', async () => {
  const { businessesFromText } = await import('./update-health-news.mjs');
  assert.deepEqual(businessesFromText('已依食品安全衛生管理法第17茶金有限公司(市招：七盞茶江南店)', { wholeName: false }), [{ company: '茶金有限公司', brand: '七盞茶江南店' }]);
});
test('名冊 PDF 依欄位位置重建表格：跨行儲存格接回，取得販售者、來源廠商、商品與原因（御華興案例）', async () => {
  const { tableFromPdfItems } = await import('./update-local-announcements.mjs');
  const { parseHealthNewsWithAttachments } = await import('./update-health-news.mjs');
  const cell = (x, y, value) => ({ x, y, width: value.length * 9, value });
  // 模擬窄欄位：公司名稱與地址被折成多行
  const page = [
    cell(20, 700, '編號'), cell(60, 700, '抽驗日期'), cell(130, 700, '檢體名稱'), cell(200, 700, '產品類別'), cell(270, 700, '抽驗地點'), cell(380, 700, '來源廠商'), cell(490, 700, '判定結果'), cell(560, 700, '不符規定原因'), cell(680, 700, '後續處辦'),
    cell(380, 688, '及地址'),
    cell(22, 660, '1'), cell(60, 660, '115/06/25'), cell(130, 660, '發粿'), cell(200, 660, '糕粿'), cell(265, 660, '御華興食品股'), cell(375, 660, '好好傳統粿店/'), cell(490, 660, '不符規定'), cell(560, 660, '玫瑰紅B陽性'), cell(670, 660, '同批產品下架'),
    cell(265, 648, '份有限公司饒'), cell(375, 648, '臺北市松山區'), cell(670, 648, '並移送地檢署'),
    cell(265, 636, '河分公司'), cell(375, 636, '新東街51巷'),
  ];
  const rows = tableFromPdfItems([page]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['抽驗地點'], '御華興食品股份有限公司饒河分公司');
  assert.equal(rows[0]['來源廠商及地址'], '好好傳統粿店/臺北市松山區新東街51巷');
  const link = (id, name) => `<a href="/tc/includes/GetFile.ashx?id=${id}" title="${name}(另開新視窗)">${name}</a>`;
  const html = '<span class="fdtitle">臺北市政府衛生局公布 115年度中元祭祀食品抽驗結果</span><h3 class="dataTitle">發布日期：2026/08/17 | 發布單位：臺北市政府衛生局</h3><div class="edit marginBot"><p>抽驗共計30件，結果1件發粿檢出玫瑰紅B，不符合規定（詳見抽驗名冊），移請地檢署偵辦。</p></div>'
    + link('t409098', '臺北市政府衛生局115年中元祭祀食品抽驗符合規定名冊.pdf') + link('t409099', '臺北市政府衛生局115年中元祭祀食品抽驗不符合規定名冊.pdf');
  const records = await parseHealthNewsWithAttachments(html, { url: 'https://www.fda.gov.tw/tc/csmnewsContent.aspx?mid=267&id=t634598', title: '', date: '2026-08-17', authority: '臺北市政府衛生局' }, async () => { throw new Error('不應改用逐行文字'); }, async () => [page]);
  assert.equal(records.length, 1);
  assert.equal(records[0].company, '御華興食品股份有限公司饒河分公司');
  assert.equal(records[0].manufacturer, '好好傳統粿店');
  assert.equal(records[0].product, '發粿');
  assert.match(records[0].reason, /玫瑰紅B/);
  assert.match(records[0].action, /下架/);
});
test('真實名冊 PDF 座標（臺北市114年第2波飲冰品）：序號垂直置中、表頭置中內容靠左，仍能正確分列分欄', async () => {
  const { tableFromPdfItems } = await import('./update-local-announcements.mjs');
  const { businessesFromTableRows } = await import('./update-health-news.mjs');
  const { readFile } = await import('node:fs/promises');
  const items = JSON.parse(await readFile(new URL('./fixtures-taipei-ice-noncompliant.json', import.meta.url), 'utf8'));
  const rows = tableFromPdfItems([items]);
  assert.ok(rows.length >= 3);
  assert.equal(rows[0]['品名'], '綠茶(不含冰塊)');
  assert.equal(rows[0]['抽驗地點'], '台鋼漢堡王股份有限公司士林門市部(市招：漢堡王)/臺北市士林區中正路332號');
  assert.equal(rows[0]['來源商名稱及地址'], '自製');
  const businesses = businessesFromTableRows(rows, { url: 'u', name: '不符合規定名冊.pdf' });
  assert.deepEqual(businesses.slice(0, 3).map(b => [b.company, b.brand, b.product]), [
    ['台鋼漢堡王股份有限公司士林門市部', '漢堡王', '綠茶(不含冰塊)'],
    ['三德觀光大飯店股份有限公司', '', '檸檬冬瓜露'],
    ['春蘭新飲文化股份有限公司', '毛青茶室', '經典紅茶(含冰塊)'],
  ]);
  assert.match(businesses[0].reason, /腸桿菌科/);
  assert.match(businesses[0].action, /裁處/);
});
test('真實名冊 PDF 座標（臺北市115年中元祭祀食品）：三行表頭疊合，取得御華興與好好傳統粿店', async () => {
  const { tableFromPdfItems } = await import('./update-local-announcements.mjs');
  const { businessesFromTableRows } = await import('./update-health-news.mjs');
  const { readFile } = await import('node:fs/promises');
  const items = JSON.parse(await readFile(new URL('./fixtures-taipei-ghost-festival.json', import.meta.url), 'utf8'));
  const rows = tableFromPdfItems([items]);
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]), ['編號', '抽驗日期', '檢體名稱', '產品類別', '抽驗地點', '來源廠商及地址', '判定結果', '不符規定原因', '後續處辦']);
  const [business] = businessesFromTableRows(rows, { url: 'u', name: '不符合規定名冊.pdf' });
  assert.equal(business.company, '御華興食品股份有限公司饒河門市部');
  assert.equal(business.manufacturer, '好好傳統粿店');
  assert.equal(business.product, '發粿');
  assert.match(business.reason, /玫瑰紅 ?B/);
  assert.match(business.action, /下架同批/);
});
test('同一公告頁連續 7 天 404 且無唯一新網址：改標官方已移除，不再算成來源失敗，但保留待確認', async () => {
  const { classifyRemovedPages, longOutageNote } = await import('./update-local-data.mjs');
  const source = { city: '新北市', status: '部分內容取得失敗', failures: [{ url: 'https://ntpc/a', code: 'missing', label: '原頁失效' }] };
  const first = classifyRemovedPages(source, undefined, new Date('2026-12-15T00:00:00Z'));
  assert.equal(first.source.status, '部分內容取得失敗', '第一次失效仍算失敗');
  const later = classifyRemovedPages(source, first.source, new Date('2026-12-22T01:00:00Z'));
  assert.equal(later.source.status, '已連線');
  assert.ok(later.removedUrls.has('https://ntpc/a'));
  assert.match(later.source.message, /官方已移除/);
  const mixed = classifyRemovedPages({ ...source, failures: [...source.failures, { url: 'https://ntpc/b', code: 'timeout', label: '連線逾時' }] }, first.source, new Date('2026-12-22T01:00:00Z'));
  assert.equal(mixed.source.status, '部分內容取得失敗', '仍有其他失敗時維持失敗');
  assert.match(longOutageNote([{ code: 'timeout' }], { lastSuccessAt: '2026-12-14T14:23:00Z' }, new Date('2026-12-21T06:00:00Z')), /連續 6 天/);
});
