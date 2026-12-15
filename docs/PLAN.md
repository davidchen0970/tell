# tell — 即時聊天雛形建置計畫

> 狀態：步驟 0 ~ 5 完成，可在瀏覽器實際操作；步驟 6（端到端指令化）待進行
> 建立：2026-12-15
> 工作目錄：`/home/david/codes/github/tell`（目前為空目錄）

## 一、已確定的決策

| 項目 | 決定 | 意涵 |
| :--- | :--- | :--- |
| 範圍 | 最小雛形 | 免密碼登入，單一公開房間，記憶體儲存 |
| 即時傳輸層 | 自建 WebSocket 後端 | 獨立 Node 程序，資料完全自主 |
| WebSocket 庫 | 原生 `ws` 套件 | 標準協議；重連、心跳、房間需自行實作 |
| 前端框架 | Vite + React | 純客戶端應用，前後端徹底分離 |
| 部署 | 先只跑本地開發 | 可跑長連線，不需受限於 serverless 時限 |

### 選擇 Vite 帶來的 1 個實質好處

Vite 的 dev server 支援 WebSocket 代理（`server.proxy` 的 `ws: true`），因此前端可以只連 `ws://localhost:5173/ws`，由 Vite 轉發到後端的 4000 端口。好處是前後端對瀏覽器而言同源，未來搬到正式環境時，只要把同一條路徑交給 Nginx 或 Caddy 反代即可，前端程式碼 1 字都不用改。

這是 Next.js 做不到的事 —— 它的 rewrites 不處理 socket 升級請求。

## 二、架構

```
瀏覽器
  │  ws://localhost:5173/ws
  ▼
Vite dev server（5173）── 靜態資源 + HMR + WebSocket 代理
  │  ws://127.0.0.1:4000/ws
  ▼
即時伺服器（4000）：Node + ws，獨立程序，不進 Vite 建置管線
  │
  ├─ hub      連線註冊、房間成員、廣播
  └─ history  記憶體 ring buffer，保留最近 200 條
```

`npm run dev` 用 `concurrently` 同時啟動 2 個程序。

## 三、目錄結構

刻意扁平。最小雛形不預先拆 monorepo，等真的有第 2 個消費端再拆。

```
tell/
  package.json              # 單一套件；dev script 起 2 個程序
  vite.config.ts            # React 外掛、Tailwind 外掛、/ws 代理
  tsconfig.json             # paths：@shared/* → shared/*
  .env.example              # VITE_WS_PATH=/ws、VITE_WS_PORT=4000
  index.html
  shared/
    protocol.ts             # ★ 前後端唯一的訊息合約（判別聯集 + 常數）
    validate.ts             # 進入伺服器的每 1 條訊息都要過驗證
  server/
    index.ts                # 啟動、origin 檢查、HTTP 健康檢查、優雅關閉
    hub.ts                  # 連線註冊、身分分配、在線名單、廣播
    history.ts              # ring buffer 與依 id 補發
  src/
    main.tsx
    App.tsx
    components/
      NameGate.tsx          # 暱稱門檻
      Chat.tsx              # 主容器：串接 hook 與列表
      MessageBubble.tsx
      SystemNotice.tsx
      PresenceList.tsx
      ConnectionBanner.tsx  # 連線中／重連中／已失聯 的橫幅
    hooks/
      useChatSocket.ts      # ★ 連線狀態機、重連、待送佇列
    lib/
      identity.ts           # localStorage 中的 tempId 與暱稱
    styles.css
```

`shared/` 由前後端共用同一份原始碼（Vite 與 tsx 都能直接編譯），這讓協議只可能有一種版本。

## 四、通訊協議（步驟 2 的產出預覽）

全部為 JSON 文字訊息，以 `type` 欄位作判別。**客戶端送來的任何內容都視為不可信任**，伺服器端一律過 `shared/validate.ts` 後才進入房間廣播。

### 客戶端 → 伺服器

| type | 載荷 | 說明 |
| :--- | :--- | :--- |
| `hello` | `tempId`、`name` | 連線後第 1 句，16 秒內未送達即斷線 |
| `chat` | `clientMsgId`、`text` | `text` 上限 1,000 字元 |
| `ping` | — | 上層心跳，與 ws 控制訊框心跳並存 |

### 伺服器 → 客戶端

| type | 載荷 | 說明 |
| :--- | :--- | :--- |
| `welcome` | `self`、`members`、`history`、`serverTime` | 對 `hello` 的回應，也是重連後的快照 |
| `chat` | `id`、`senderId`、`senderName`、`text`、`sentAt` | 廣播；自己也有一份，用以取得伺服器 id 與時間 |
| `members` | `members` | 在線名單變動，含加入／離開 |
| `system` | `id`、`text`、`sentAt` | 「某某加入了房間」 |
| `error` | `code`、`message`、`clientMsgId?` | 拒收時帶回 `clientMsgId`，讓氣泡標記失敗 |

`clientMsgId` 是樂觀更新的關鍵：客戶端送出時立刻顯示氣泡，收到同 id 的 `chat` 或 `error` 才改狀態。少了它，自己發的訊息會「消失一下再出現」。

## 五、選了原生 `ws` 之後必須自己實作的 4 件事

這是該選擇的代價，明確列出以免事後才發現漏掉：

1. **斷線重連**：指數退避，0.5 s → 1 s → 2 s → 4 s，上限 8 s，並加 0 ~ 250 ms 隨機抖動，避免伺服器重啟時所有分頁同時打回來。
2. **心跳與死連線回收**：用 ws 的控制訊框（`ws.ping()` 與 `pong` 事件），伺服器每 30 s 掃一輪，1 輪未回應即 `terminate()`。少了這步，斷網的瀏覽器會永久佔著在線名單。
3. **訊息驗證**：無 schema 驗證機制，需在 `shared/validate.ts` 手寫型別守衛，涵蓋欄位存在、型別、長度與控制字元過濾。
4. **重連後的訊息補發**：客戶端記住最後收到的訊息 id，重連後的 `hello` 帶上它；伺服器若範圍仍在 buffer 內就補 delta，否則回傳整段最近 200 條。

## 六、我會預先處理的 3 個坑

* **React StrictMode 雙重掛載**：開發模式下 effect 執行 2 次，WebSocket 開而複關，症狀是「收得到自己的訊息但收不到別人的」或訊息重複。`useChatSocket` 需在 cleanup 確實關閉，並以 ref 守住重複連線。
* **WebSocket 不吃 CORS**：任何網頁都能對 4000 端口發起連線。即使只是本地開發，伺服器仍要檢查 `req.headers.origin` 白名單，避免之後搬到公網即成風險。
* **自動捲動**：使用者往上翻歷史時，新訊息不該把畫面硬拉到底。需「僅在距底部 80 px 內才捲動」的判斷。

## 七、功能驗收標準

做完逐條打勾，避免「看起來做完了但實際不通」：

- [ ] 開 2 個不同瀏覽器，輸入不同暱稱，雙向收訊延遲低於 100 ms。
- [ ] 某人加入或離開時，房內其他人看到系統提示，在線名單即時更新。
- [ ] 手動關掉伺服器再啟動，客戶端在 10 s 內自動重連並補回歷史訊息。
- [ ] 重新整理頁面後保留同一身分（`tempId` 與暱稱在 localStorage）。
- [ ] 斷線期間輸入並送出訊息，重連後自動補送且順序正確、不重複。
- [ ] 送出 5,000 字訊息被伺服器拒收，氣泡標示失敗並顯示原因，頁面不卡死。
- [ ] 同名使用者進入房間時自動加後綴，兩者可分辨。
- [ ] 網路面板中看不到任何 1 條未經伺服器確認卻顯示為已送出的訊息。

## 八、明確不做的項目，以及之後接回的位置

| 不做的項目 | 理由 | 之後怎麼接回 |
| :--- | :--- | :--- |
| 帳號與密碼 | 最小雛形只需可辨識的身分 | 換掉 `NameGate`，改由簽發 token，在 `hello` 階段驗證 |
| 訊息持久化 | 記憶體足夠，重啟即清 | `history.ts` 抽成介面，另做 SQLite 實作即可替換 |
| 多房間 | 1 個預設房間已能驗證架構 | `hub.ts` 的 Map 以 `roomId` 分組 |
| 橫向擴展 | 本地單程序 | 多實例時引入 Redis 公佈，或改採有狀態設計 |
| 圖片與檔案上傳 | 傳輸協議不同 | 走 HTTP 上傳，ws 只傳定位資訊 |
| 已讀回報與輸入中提示 | 不影響架構 | 加 2 個訊息 `type`，並節流（不低於 2 s 1 次） |
| 訊息編輯與刪除 | 需要版本與權限模型 | 協議加 `rev` 欄位後再討論 |

## 九、版本控制

Repo 位置就是工作目錄本身：`/home/david/codes/github/tell`，主分支 `main`。

### 順序要求

**先寫 `.gitignore`，再執行第 1 次 commit。** `.env` 會被 Vite 讀取，一旦誤提交就得清歷史。

### `.gitignore` 內容

```gitignore
# 相依
node_modules/

# 建置產物
dist/
dist-ssr/
*.tsbuildinfo
.vite/

# 環境變數（含 .local 覆寫）
.env
.env.*.local

# 執行期與編輯器
server/data/
*.log
.DS_Store
.idea/
.vscode/*
!.vscode/extensions.json
```

`server/data/` 在最小雛形階段用不到（記憶體儲存），但第八節換 SQLite 時資料會落在這裡，先佔好位置可避免事後誤提交資料庫檔。

### 檢查點 commit 對照表

只有 `git init` 不構成追蹤 —— 如果最終是 1 個「把整個專案加進去」的 commit，等於沒有歷史。因此每個步驟完成後各提交 1 次：

| 檢查點 | commit 訊息 | 此時已可獨立驗證 |
| :--- | :--- | :--- |
| 步驟 0 | `chore: 初始化 repo 與忽略規則` | `git status` 乾淨 |
| 步驟 1 | `chore: Vite + React + Tailwind 骨架` | `npm run dev` 同時起 2 個程序 |
| 步驟 2 | `feat(shared): 定義聊天協議與訊息驗證` | — |
| 步驟 3 | `feat(server): WebSocket 伺服器、心跳回收與廣播` | wscat 手工連得上並收到 `welcome` |
| 步驟 4 | `feat(hooks): 連線狀態機、退避重連與樂觀更新` | 拔網路線再插回，橫幅顯示重連 |
| 步驟 5 | `feat(ui): 聊天介面與在線名單` | 第七節驗收全部打勾 |
| 步驟 6 | `test: 補上斷線重連的回歸情境` | 驗收全綠 |

步驟 3 結束時就能用 wscat 獨立驗收後端，不必等前端 —— 這是把協議放在 `shared/` 的實際回報。

### 已知的小坑

`npm create vite@latest . -- --template react-ts` 在非空目錄會提示並詢問如何處理。此時目錄已有 `.git` 與 `.gitignore`，選「忽略並繼續」即可，它不會動到 `.git`。若要完全避開這個互動，就由 agent 直接寫出專案檔案（內容只有 index.html、vite.config.ts、tsconfig.json、src/main.tsx 幾個檔）。

## 十、執行順序

0. **初始化 repo**：寫 `.gitignore` → `git init -b main` → 第 1 次 commit。
1. **初始化工具鏈**：Vite（React + TypeScript）、Tailwind、`concurrently`、`ws` 與 `tsx`，確認 `npm run dev` 同時起 2 個程序。
2. **定案協議**：寫 `shared/protocol.ts` 與 `shared/validate.ts`。**這一步完成後先停下來給你看**，確認合約再往後做，避免前後端同時改協議。
3. **WebSocket 伺服器**：origin 檢查、`hello` 逾時、身分分配、心跳回收、廣播、健康檢查端點。
4. **`useChatSocket`**：狀態機 `idle → connecting → open → reconnecting`，加上退避重連、待送佇列、樂觀更新。
5. **UI**：`NameGate`、訊息串、氣泡、`PresenceList`、`ConnectionBanner`、自動捲動。
6. **驗證**：按第七節逐條打勾，並用瀏覽器網路面板觀察 1 次完整的斷線重連。

預估：步驟 1 約 15 分鐘，步驟 2 約 20 分鐘，步驟 3 ~ 5 為主要工作量，全部完成約 2 ~ 3 小時。

## 十一、依賴清單

精簡到必要，最小雛形不引入狀態管理庫與 UI 元件庫。

| 套件 | 用途 |
| :--- | :--- |
| `react`、`react-dom` | UI |
| `ws` | WebSocket 伺服端 |
| `zod` | `shared/validate.ts` 的型別守衛（也可純手寫，端看偏好） |
| `vite`、`@vitejs/plugin-react` | 開發伺服器與建置 |
| `typescript`、`tsx` | 型別與伺服端即時執行 |
| `tailwindcss`、`@tailwindcss/vite` | 樣式；若想零構建設定，可改成 1 個 `styles.css` |
| `concurrently` | 1 條命令起 2 個程序 |

## 十二、尚未決定、需要留意的 1 件事

`hub.ts` 的在線名單在最小雛形中以 `tempId` 為鍵。同一人開 2 個分頁會被視為 2 個成員。若要視為同 1 人，需要在 `hello` 之後綁定帳號 —— 這與第八節「帳號與密碼」是同一件事，我建議留到第 2 版。

**實作結果**：維持原判斷，同一人開 2 個分頁仍是 2 個成員，未合併。

## 十三、執行紀錄

### 步驟進度

| 步驟 | 內容 | 狀態 | commit |
| :--- | :--- | :--- | :--- |
| 0 | 初始化 repo 與忽略規則 | 完成 | `45bc496` |
| 1 | Vite + React + Tailwind 骨架 | 完成 | `99b9f20` |
| 2 | 協議、驗證、正則化 | 完成 | `47336da` `ad1566f` `d259287` `6e12457` |
| — | 協定文件 | 新增（原計畫無） | `a70c20a` `154e80e` `4dac5cc` |
| 3 | 伺服端：origin、容忍、心跳、廣播、速限 | 完成 | `a6ac8cf` `53f91c5` `4690f48` `cf59193` |
| 4 | `useChatSocket`：狀態機、退避重連、樂觀更新 | 完成 | `2f33b01` `14affeb` `1a8fdfe` `3f9cbd5` `ee17d70` `47f2a01` |
| 5 | UI | 完成 | `722fdf6` |
| 6 | 端到端回歸指令化 | 待進行 | — |

第九節的檢查點 commit 對照表仍然有效，只是步驟 2 與 3 各自拆得比原計畫更細。

### 與原計畫不同的 4 個決定

1. **不引入 `zod`**（第十一節列為可選）。協議只有 3 個上行與 6 個下行型別，判別聯集本身已經是定義；再寫一份 schema 就有了第 2 份需要同步的真相。改由 `shared/validate.ts` 手寫守衛，以型別為準。
2. **測試提前到步驟 2、3 一起做**，而非原規劃的步驟 6。理由是協議與房間邏輯的邊界情況全部是「不寫測試就看不見」的那一類，等到步驟 6 再補只會變成一份補交的功課。
3. **新增 `docs/PROTOCOL.md`**。原始碼不帶註解之後，設計判斷需要另一個落點。它的實際價值立刻兌現：把協議寫成白紙黑字的時序時，發現了 `ChatEntry` 缺少 `clientMsgId` 這個真實缺口。
4. **伺服端對 socket 只依賴 4 個方法的窄介面** `SocketLike`，不吃 `ws` 的型別。原計畫沒有這一層，但它讓測試可以用純物件取代 socket，也確保房間邏輯不會滲漏傳輸層細節。

### 途中發現並修掉的問題

| 問題 | 性質 | 處理 |
| :--- | :--- | :--- |
| 協定層與傳輸層共用一個長度上限，`text_too_long` 分支永遠進不去 | 真實缺陷 | 拆成兩層，新增 `payload_too_large`；把「協議層最壞情況必須小於傳輸層上限」寫成斷言 |
| `ChatEntry` 沒有 `clientMsgId`，樂觀氣泡只能靠文字比對認領 | 真實缺陷 | 一律帶回 `clientMsgId`；回歸保護在 hub 測試 |
| 心跳逾時用 `close(1008)` 不會釋放半開連接 | 真實缺陷 | 改用 `terminate()` |
| 寫檔時 `\uXXXX` 被解碼成裸控制字元存入源檔 | 工具行為 | 改用碼點判斷，原始碼只含可見字元 |
| TypeScript 7 已移除 `baseUrl` | 版本踩點 | `paths` 改用 `./shared/*` 相對路徑 |
| `import { OPEN } from 'ws'` 不存在 | 版本踩點 | 改走 `WebSocket.OPEN`；這個錯誤同時讓 dev 命令整組退出 |
| 崩潰後遺留的 vite 進程讓下次 `dev` 被 `command-lock` 擋下 | 開發環境 | 需手動清掉殘留進程 |

### 目前驗證手段

| 手段 | 覆蓋 | 狀態 |
| :--- | :--- | :--- |
| `npm run typecheck` | 全部原始碼，嚴格選項（含 `noUncheckedIndexedAccess`） | 通過 |
| `npm test` | 協議 30 項 + 房間邏輯 50 項 + 連線狀態機 30 項，共 110 項 | 全綠，約 170 ms |
| `npm run build` | 前端可打包（含 Tailwind 產出） | 通過，235 KB / gzip 74 KB |
| 端到端腳本 | 經 Vite 代理的雙向收發、來源攔截、binary 影格、框架超限、速限、真實重連補發 | 19 項全綠 |
| 優雅關閉腳本 | SIGTERM 後客戶端先收到 `server_closing`，再以 1001 收線 | 5 項全綠 |

端到端驗證還順手擋掉 2 個腳手架陷阱，值得記下來：等待條件只在收到訊息時重算，
所以「等待連線關閉」永遠超時；`cd X && node … &` 的 `$!` 拿到的是子 shell 而
不是 node，SIGTERM 會打錯對象並留下孤兒進程（要用 `exec` 或只用括號包住命令）。
這兩個都不是產品缺陷，但都會讓人誤判成缺陷。

端到端腳本目前放在倉庫外，尚未固化成 `npm run` 的指令。步驟 6 要決定的事是：
把它放進 `tests/e2e/` 並讓它自己起一個伺服端實例，還是維持手動執行。

## 十四、已知限制

這些是刻意保留的，不是遺漏。每條都寫明觸發條件與日後接回的位置。

| 限制 | 觸發條件 | 取捨理由 | 日後怎麼改 |
| :--- | :--- | :--- | :--- |
| 斷線重連後極少數訊息可能重複 | 送出後、收到回執前斷線 | 寧可重複也不能靜默丟失；實現上重發是零成本的，去重要額外狀態 | 服務端按 `(senderId, clientMsgId)` 短期去重，需把 id 保留到斷線一段時間後 |
| 名稱後綴只看當前在線成員 | 兩個同名者，其中一個離開後另一人重新整理 | 不必維護 tempId 到名稱的映射，避開過期與併發註冊兩類 bug | 要固定名字就得引入帳號 |
| 同一人開 2 個分頁算 2 個成員 | 同瀏覽器多開 | 沒有可信任的身分來源 | 同「帳號與密碼」 |
| 服務端不做 HTML 跳脫 | 若前端改用 `innerHTML` 渲染 | 兩端都做會變成輸入 `&` 看到 `&amp;` | 保持 React 文字節點即可；改渲染方式時必須回頭補 |
| 歷史只留在內存 | 服務端重啟 | 最小雛形不需要持久層 | `history.ts` 已是接口形狀，換 SQLite 實作即可 |
| 單一公開房間 | 永遠 | 一間已足夠驗證架構 | `hub` 以 roomId 分組 |

另外有一條約束值得放在顯眼處，因為它同時被前端與後端依賴：
`clientMsgId` 與 `tempId` 必須符合 `ID_PATTERN`（`[A-Za-z0-9_-]{1,64}`）。
前端生成 id 時若混入非 ASCII 字元，訊息會在服務端解析階段就被拒收，
報出來的是 `invalid_type` 而不是「id 不合法」——排查時很容易誤判方向。
