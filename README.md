# tell

英文版本：[README.en.md](README.en.md)

一個最小可操作的即時聊天網頁：輸入暱稱進入公共房間，多方同時收發消息。

不是介面快照 —— 斷線重連、離線期間補發、樂觀更新與拒收反饋都實現了，
每一塊都有對應測試。取捨與理由寫在
[docs/DECISIONS.md](docs/DECISIONS.md)，線協議的欄位語意寫在
[docs/PROTOCOL.md](docs/PROTOCOL.md)，目前狀態在
[docs/STATUS.md](docs/STATUS.md)。

## 跑起來

需要 Node 24 以上（開發時用的就是 24.x）。

```bash
npm install
npm run dev
```

開 2 個不同的瀏覽器（或 1 個普通窗口加 1 個隱私窗口）指向
<http://localhost:5173>，各自用**不同的信箱地址**登入，就能看到彼此的消息。第 1 頁是登入頁：
開發環境不會真的發信，驗證碼印在 `npm run dev` 的終端輸出裡；登入後先設定密碼、再取 1 個名字，接著就是
房間清單——還沒設密碼的帳號進不了任何房間。
同一個帳號開 2 個視窗，在房間裡只算 1 個人。

`npm run dev` 會同時起 2 個進程：

```
瀏覽器
  │  ws://localhost:5173/ws  +  http://localhost:5173/verify/*
  ▼
Vite 開發伺服器（5173）── 靜態資源 + HMR + 代理（/ws 與 /verify）
  │  ws://127.0.0.1:4000/ws  +  http://127.0.0.1:4000/verify/*
  ▼
伺服端（4000）
  ├─ hub       連線註冊、房間成員、廣播
  ├─ history   存在 SQLite 的 ring buffer，保留最近 200 則
  └─ accounts  信箱驗證碼與登入憑證，與 history 共用 1 個資料庫
```

瀏覽器只連同域的 `/ws` 與 `/verify/*`，由 Vite 轉發到 4000，所以前端原始碼裡沒有任何一處
寫著連接埠號；換成正式環境時，把同一路徑前綴交給反向代理即可，前端不用改。驗證相關的 4 個
端點與 `/ws` 同源，是因為憑證走 cookie，跨域就帶不過去。

## 驗證

```bash
npm run typecheck   # 全部原始碼，嚴格模式
npm test            # 單元測試：純同步、不開連接埠，秒級跑完
npm run test:e2e    # 端到端：自己起一個伺服端實例，含優雅關閉
npm run test:browser # 瀏覽器層：3 個內核各跑 1 次，自己起前端與伺服端
npm run check       # 文字與文件一致性檢查，含狀態數字是否過期
npm run build       # 前端打包
```

`test` 與 `test:e2e` 分開是刻意的：前者純同步、不碰網絡，改什麼都可以秒級跑一次；
後者要起進程、開連接埠，留給提交前與 CI。兩者都要過，`npm run test:all` 一次跑完。

`test:browser` 刻意不進 `test:all`：它要先裝 3 個瀏覽器內核才跑得起，而 `test:all` 的承諾是
「任何機器 clone 下來就能跑」。它是 1 條自己要按的指令，CI 另開 1 個工作執行同一條。

測試數量與涵蓋範圍不在這裡抄一份。抄 1 遍就有了第 2 份需要同步的真相，而它必定
會過期；那些數字在 [docs/STATUS.md](docs/STATUS.md)，由 `npm run status` 產生。

檢查工具講的話、CI 設定、測試標題一律英文，所以 1 份 CI 日誌整體是 ASCII；工具抓到中文詞時，
日誌裡顯示的是跳脫碼。要看原文就把 `TELL_TEXT_UNICODE=1` 放進環境再跑同 1 條指令。中文留給被
當成規格讀的東西：6 份文件、產品自己的輸出文案，以及測試裡的資料（成員名稱、訊息內容、要解析
的日誌樣式）。界線怎麼畫的規矩在 [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md)。

逐步操作（啟動、停損、驗證碼怎麼拿、驗證區塊怎麼用、在 Codespaces 裡跑）在
[docs/TUTORIAL.md](docs/TUTORIAL.md)。

端到端測試裡有一條走 Vite 代理（同一條 `WS_PATH`）。它需要 Vite 在場，所以開發
伺服器沒跑時它回報**跳過**而不是通過——這兩者必須分得開，否則那條用例會一直提供
虛假的安全感。CI 有 1 個專用工作把開發伺服器撐起來並要求它不得跳過。其餘
用例都連自己起的實例，不依賴 `npm run dev`。

## 設定

可調的 6 個值都在 `.env`（從 `.env.example` 複製），由 `npm run dev:server` 以
Node 原生的 `--env-file-if-exists` 載入：

| 變數 | 生效於 |
| :--- | :--- |
| `PORT` | 伺服端監聽的連接埠，也是開發代理的預設目標 |
| `ALLOWED_ORIGINS` | 可連線的來源白名單，逗號分隔 |
| `WS_PROXY_TARGET` | 只在要把開發代理指到別台伺服端時需要 |
| `DB_PATH` | 歷史、序號、驗證碼與憑證共用的 SQLite 檔案；設成 `:memory:` 就只活在這個進程 |
| `MAIL_TRANSPORT` | 信件傳輸方式，目前只有 `log`；填別的會直接拒絕啟動 |
| `SESSION_SECURE_COOKIE` | 設成 `1` 才給憑證加上 `Secure`。本地是 http，預設不加 |
| `ADMIN_ADDRESSES` | 逗號分隔的信箱地址；這些地址在第 1 次通過驗證碼驗證時取得管理者角色 |

連線路徑刻意不開放設定。它必須同時被前端、開發代理與伺服端同意，3 邊各讀 1 份
環境變數遲早分叉——分叉的症狀是頁面永遠卡在「連線中」，而 3 邊各自看起來都正確。
它的唯一來源是 `shared/protocol.ts` 的 `WS_PATH`，`tests/config.test.ts` 斷言代理
用的就是這一個值。驗證用的 4 條路徑同理，也共用 `WS_PROXY_TARGET` 這 1 個目標，只差在前綴
前綴換成 `http`。

## 提交慣例

commit 訊息一律英文、全 ASCII，標題寫 `<型別>: <敘述>`，正文寫為什麼與被否決的路。
把規則定成「不得含非 ASCII」而不是「盡量用英文」，是因為後者每次都要判斷，而判斷會
在趕的時候失靈。本地掛鉤啟用 1 次就好：

```bash
npm run setup:hooks
```

文件採中英雙份：中文檔是權威來源，`*.en.md` 是衍生版，對應與指紋記在
`scripts/translations.json`。改了中文而忘了補譯會被 `npm run check:docs` 擋下，不會
等到某個英文讀者讀到幾週前的版本才發現。完整規則在
[docs/CONTRIBUTING.md](docs/CONTRIBUTING.md)。

註冊與驗證目前只有伺服端：`POST /verify/request`、`POST /verify/confirm`、
`GET /verify/session`、`DELETE /verify/session`，驗證通過會拿到 1 個 httpOnly cookie。
介面上一個按鈕都還沒有，得用 curl；本地也沒有接真正的信件服務，驗證碼會印在 `npm run dev`
的日誌裡，那一行會標明是開發用途。

## 結構

```
shared/          前後端唯一的共用真相：線協議、限制值、輸入驗證與規範化
server/          WebSocket 伺服端（ws）。hub 管房間，history 管歷史與補發（SQLite）
src/lib/         連線狀態機（不碰 React、不碰 socket，因此可完整測試）
src/hooks/       狀態機與真實 WebSocket 之間的唯一接縫
src/components/  介面
tests/           單元測試；tests/e2e/ 端到端
docs/            狀態、下一步、決策、協議
scripts/         維護用檢查
```

`shared/` 是這個專案裡最重要的一個目錄：前端算「還能打幾個字」與伺服端決定
「要不要拒收」用的是同一批函數、同一組上限。兩邊各寫一份遲早會分叉，分叉後的
症狀是使用者點了送出卻被拒收，而兩邊都認為自己沒錯。

## 文件怎麼分

| 檔案 | 只寫什麼 |
| :--- | :--- |
| `README.md` | 怎麼跑、怎麼驗證 |
| `docs/STATUS.md` | 做到哪 |
| `docs/ROADMAP.md` | 下一步，以及動碼之前要先拍板的協議決策 |
| `docs/DECISIONS.md` | 為什麼這樣做，含刻意不做的事與已知限制 |
| `docs/PROTOCOL.md` | 線協議的欄位語意 |
| `docs/CONTRIBUTING.md` | 怎麼寫：提交訊息、雙份文件、翻譯忠實度 |
| `docs/TUTORIAL.md` | 怎麼動手：啟動、停下來、排錯、手動走完帳號驗證、Codespaces |

分界的判準是時效：會因為「又完成了一件事」而需要修改的內容，不寫進不會過期的
文件。所以同 1 條資訊只有 1 個落點，其他地方給連結不重複內容。

## 已知邊界

重連後極少數訊息可能重複（寧可重複也不靜默丟失）、名稱後綴只看當前在線成員、
歷史只留在記憶體、只有 1 個公開房間。每條的觸發條件與取捨理由都列在
[docs/DECISIONS.md 第五節](docs/DECISIONS.md)。
