# 食品安全合規查核

台灣食安與採購同仁用來查詢商品、品牌或供應商是否涉及官方違規紀錄、邊境查驗不合格、回收下架事件，或值得人工查證的新聞。全部使用 GitHub Pages、GitHub Actions 與免費公開資料，沒有付費 API。

網站：https://what0369.github.io/food-compliance-checker/

## 使用方式

| 功能 | 說明 |
|---|---|
| 單筆查核 | 輸入商品名、品牌、供應商名稱或簡稱（例：「協發」可找到「協發行」）。簡稱、品牌、別名相符只列為**候選**，不能直接認定為同一法人、商品或批次。 |
| Excel 批次 | 支援原本格式、多工作表；自動找表頭與常見欄名。無法辨識或有歧義的欄位會請你指定，並列出每張工作表「已讀取／略過／待指定」及原因。統編、商品／廣告網址為選填。檔案只在瀏覽器解析，不會上傳。 |
| 查核期間 | 台灣時間「前一年度 1 月 1 日至查詢當日」，跨年自動調整。 |
| 品牌別名 | `public/data/aliases.json`，每筆必須附公開依據網址；比對時保留原始名稱。 |

### 查核結果分類

| 分類 | 意義 |
|---|---|
| 同商品／同批次 | 官方紀錄商品與清單批號都相符 |
| 同商品，批次不明或不同 | 商品相符，但批號不明或不同 |
| 原料或供應鏈線索 | 同業者曾有相關原料／品類紀錄（例：花椒粉邊境不合格 → 含花椒產品）→ **建議加強查證** |
| 同業者或品牌的其他商品 | 只列為品牌／業者追蹤 → **建議加強查證** |
| 一般新聞線索 | 新聞僅供人工查證，非官方認定 |
| 目前收錄資料未發現相關紀錄 | 不等於保證合格；來源失敗或官方尚未公布的期間會一併顯示 |

## 資料來源

| 層級 | 來源 | 收錄方式 |
|---|---|---|
| 中央 | 食藥署違規食品廣告（資料集 6949） | 開放資料，每日 |
| 中央 | 食藥署邊境查驗不合格（資料集 6133） | 開放資料，含進口品項、批號（如有） |
| 中央 | 食藥署新聞 API（回收、下架、不合格、食安公告） | `https://www.fda.gov.tw/DataAction`，全文抽取業者、商品、批號 |
| 地方 | 臺北、桃園、臺中、臺南開放資料 | 直接收錄；臺南 JSON 失敗改用同資源官方 CSV；揭露資料集實際涵蓋日期 |
| 地方 | 新北、高雄公告與 PDF | 直接收錄，逐篇解析；缺正文、附件損壞、掃描檔列「待確認」 |
| 地方 | 食藥署「國內衛生局新聞」 | 食藥署轉載（花蓮、臺東目前只有這個管道） |
| 新聞 | Google 新聞 RSS 關鍵字 | 解碼原始網址、去除追蹤參數、同網址只留一筆、同事件多來源合併 |
| 人工 | 同事提交、管理者核准 | 免登入提交 → 待審 → 核准才寫入 |

每個來源（或每一季檔案）獨立處理：成功的先收錄；暫時性失敗會重試；失敗時保留上次成功資料與原擷取時間，並區分「連線逾時／原頁失效／附件無法解析／資料格式無法解析」。各來源狀態寫在 `public/data/manifest.json`，網站「資料來源」頁會顯示。

## 自動更新與發布

```
每日排程（台灣 08:20）或手動執行「每日更新公開資料」
  → 測試 → 更新各來源 → 保存資料（git push）
  → 呼叫「發布網站」部署剛保存的那個提交
  → 讀取正式網站的 manifest.json 與資料檔，核對資料時間與筆數
```

- 內建 `GITHUB_TOKEN` 推送不會觸發 `push` 事件，所以更新與核准流程都直接以 `workflow_call` 呼叫發布流程，不依賴 `push`。
- 發布後的 `scripts/verify-live.mjs` 會重試約 10 分鐘，直到正式站的 `generatedAt`、各資料檔筆數與首頁 JS 都和本次建置一致，否則流程失敗。

## 提交與審核

```
同事（免登入）→ Apps Script 公開端點 → 建立「待審」Issue
管理者 → 網站「管理審核」頁 → 勾選核准 → GitHub Actions「核准待審案件」
       → 驗證觸發者是管理者 → 寫入資料 → 關閉案件 → 發布並核對正式站
管理者 → 勾選「拒絕並關閉」→ 只留言、加標籤、關閉；不寫入、不發布
```

- 公開端點只會建立待審案件，會驗證輸入、限制頻率（全域 10 分鐘 30 件、同一使用者 10 分鐘 5 件、同內容 10 分鐘 1 件），並檢查重複（已收錄 → 提示已有紀錄；有待審 → 提示已有待審案件）。
- 核准不看 Issue 作者帳號，只能由管理者以 `workflow_dispatch` 觸發；流程內再檢查 `triggering_actor` 是否列在 repository variable `ADMIN_LOGINS`（未設定時只接受擁有者）。
- 人工修正存在 `local-corrections.json`、`news-corrections.json`，每日更新後重新套用並保留原始解析；審核紀錄存在 `review-log.json`。

### 管理者需要的設定（一次）

1. **管理者憑證**（瀏覽器管理頁用）：GitHub → Settings → Developer settings → Fine-grained tokens → 只選本儲存庫，權限 **Issues: Read and write**、**Actions: Read and write**。
2. **提交端點憑證**（Apps Script 用，與上面分開）：只選本儲存庫，權限只給 **Issues: Read and write**。建議用另一個帳號建立。
3. **Apps Script**：把 `apps-script/IntakeCore.js` 與 `apps-script/Code.js` 貼到原本的 Apps Script 專案（兩個檔案），在「專案設定 → 指令碼屬性」新增 `GITHUB_TOKEN`、`GITHUB_REPO`=`what0369/food-compliance-checker`、`SITE_URL`=`https://what0369.github.io/food-compliance-checker/`，再用「管理部署作業 → 編輯 → 新版本」部署（網址不變）。
4. （選用）Settings → Secrets and variables → Actions → Variables 新增 `ADMIN_LOGINS`，例如 `what0369`。
5. Settings → Pages 的 Source 設為 **GitHub Actions**。

## 開發

```bash
pnpm install
pnpm test          # vitest（比對、Excel、審核）＋ node:test（來源、送審、流程）
pnpm dev
node scripts/update-data.mjs   # 需可連到政府網站
```
