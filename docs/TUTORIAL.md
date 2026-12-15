# 手動操作導覽

這份只講操作：怎麼把開發環境拉起來、親眼看過房間的規則、以及在介面還沒有入口的狀態下
怎麼手動走完整個帳號驗證。協議細節在 [PROTOCOL](PROTOCOL.md)，取捨的理由在
[DECISIONS](DECISIONS.md)，現況數字在 [STATUS](STATUS.md)，怎麼停與常見錯誤寫在這裡。

## 一、啟動開發環境

### 需要什麼

* Node 24 以上：`node -v` 要達到 24 或更高，因為歷史與憑證存在 SQLite，用的是 Node 內建的
  `node:sqlite`。
* 相依套件：`npm ci`（有 `package-lock.json` 時用它，結果可重現）。
* 不需要 `.env`。不存在的設定檔不會讓啟動失敗，所有值都有可用的預設值。

### 啟動

```bash
npm run dev
```

這會在同一個終端機起 2 個進程：前端開發伺服器在 5173、即時伺服端在 4000。想分別看兩邊
的輸出就開 2 個終端機，一條 `npm run dev:web`、一條 `npm run dev:server`——第四節要從伺服端
的輸出裡讀驗證碼，分開跑會比較好用。

### 怎麼知道真的起來了

伺服端會印 3 行，第 1 行就是它綁在哪：

```
[ws] 即時伺服器於 http://127.0.0.1:4000/ws
[ws] epoch <8 位代幣>，允許來源 http://localhost:5173、http://127.0.0.1:5173
[ws] 歷史存放於 <倉庫路徑>/server/data/tell.db
```

前端那邊會印 `VITE v8.4.3  ready in …` 與一行 `Local: http://127.0.0.1:5173/`。
它寫的位址就是 `DEV_HOST` 與 `DEV_PORT` 這 2 個常數的值，不是猜的：綁定位址、開發代理與
測試都讀同 1 組常數，所以「印出來的位址」跟「連得上的位址」必定一致。

瀏覽器開 http://127.0.0.1:5173/ 或 http://localhost:5173/ 都能看到同一個房間；
注意這 2 個寫法在瀏覽器眼裡是 2 個不同的網域，cookie 不會互通（第四節會用到這件事）。

要機器判讀就用健康檢查：

```bash
curl -s http://127.0.0.1:4000/health
```

```json
{"ok":true,"epoch":"<8 位代幣>","members":0,"connections":0,"historySize":0}
```

`members` 是人數、`connections` 是連線數，2 個不一樣的東西（同一帳號開 2 個分頁就是
2 條連線、1 個人）。`/health` 只在 4000 上有，5173 不轉發它，所以打 5173 會拿到頁面 HTML
而不是 JSON——那不是壞了，是那個路徑本來就歸前端開發伺服器。

### 停下來

`Ctrl-C` 一次就夠：`npm run dev` 用的啟動器是「其中 1 個收到終止訊號就收掉另一個」。
即時伺服端收到訊號會先給所有客戶端 1 句再關，所以瀏覽器上看到的是「伺服器關閉」而不是
無聲斷線。

## 二、啟動會撞到的 3 件事

### 1. 連接埠已經被佔用

第 2 次啟動伺服端會看到：

```
Error: listen EADDRINUSE: address already in use 127.0.0.1:4000
```

先確認是誰在佔用，再決定要留哪 1 個：

```bash
ss -ltnp | grep -E ':4000|:5173'
pgrep -af 'tsx watch|vite'
```

要換埠就在 `.env` 或環境變數裡改 `PORT=4321`，開發代理的目標會自動跟著走，不需要改第 2 處。
不要用比對字串很寬的 `pkill -f` 去殺進程：那個比對也會命中你正在輸入的那條指令自己，
實測過把自己的 shell 一起收掉。

### 2. 同一個專案的第二個前端開發伺服器

前端開發伺服器有專案鎖，第 2 個會直接拒絕啟動而不是換埠：

```
Error: Found another Vite dev process for this project at http://127.0.0.1:5173/ (PID 123456).
Pass --bypass-lock to bypass this check.
```

這是設計而不是故障。正確做法是用已經在跑的那個，或先把它收掉再重啟；`--bypass-lock` 只留給
你真的要知道兩份能不能同時跑的那 1 次。

### 3. 改了 .env 卻沒生效

設定是在啟動時讀 1 次（`--env-file-if-exists`），改完要重啟進程。第 2 節第 1 項那條
`EADDRINUSE` 也是同一類：它代表你以為換了埠、其實那個進程用的還是舊值。

## 三、親眼看房間的規則

### 同名會加後綴

開 2 個視窗都取同一個名字，第 2 個會拿到帶後綴的名稱，第 1 個不受影響。後綴是因為名稱只是
顯示用途——拒收會讓第 2 個人完全進不了房間。

### 誰進誰出，其他人看得到

自己看不到自己的進入公告，但其他人會看到；關掉其中 1 個視窗，另一個視窗會看到
「○○ 離開了房間」。同一個人還沒驗證時，2 個視窗就是 2 個成員（第 4 節會看到驗證之後不同）。

### 重啟伺服端不會清掉歷史

歷史與序號存在 SQLite。重啟伺服端後重新整理瀏覽器，應該只補到你錯過的幾則，而不是整個重繪；
`/health` 的 `historySize` 不會歸零。想看清這件事，`rm -f server/data/tell.db` 再重啟就是一個
乾淨的起點（那是開發資料，隨時可丟）。

## 四、手動走一遍帳號驗證

介面目前沒有任何驗證入口，所以要靠指令。這段會把 4 個端點、驗證碼的生命週期、限速、
以及「驗證過之後房間哪裡不一樣」全部親手跑過 1 次。

### 4 個端點

| 端點 | 方法 | 成功時 |
| :--- | :--- | :--- |
| `/verify/request` | `POST` | `202` 空回應，不論這個地址之前有沒有申請過 |
| `/verify/confirm` | `POST` | `200 {"verified":true}`，並用 `Set-Cookie` 給你 1 份憑證 |
| `/verify/session` | `GET` | `200 {"verified":true}` 或 `{"verified":false}` |
| `/verify/session` | `DELETE` | `204`，並讓憑證過期 |

地址與驗證碼的細節（長度、效期、失敗原因的形狀）在 [PROTOCOL](PROTOCOL.md)。

### 一步步做

下面 4 條指令假設伺服端在 4000、你的地址是 `you@example.com`，`-c`/`-b` 讓 curl 自己管
cookie 檔。

1. 申請驗證碼：

   ```bash
   curl -is -X POST http://127.0.0.1:4000/verify/request \
     -d '{"address":"you@example.com"}' | head -1
   ```

   看到 `HTTP/1.1 202 Accepted`。驗證碼不會透過網路寄出，它印在伺服端那台的輸出裡，
   該行會標明是開發用途。若你把伺服端輸出導向檔案：

   ```bash
   npm run dev:server > /tmp/tell-dev-server.log 2>&1 &
   grep '\[mail\]' /tmp/tell-dev-server.log | tail -1 | grep -oE '[0-9]{6}$'
   ```

2. 確認驗證碼並拿到憑證（把 `123456` 換成上 1 步讀到的 6 位數字）：

   ```bash
   curl -is -c /tmp/tell-cookies.txt -X POST http://127.0.0.1:4000/verify/confirm \
     -d '{"address":"you@example.com","code":"123456"}' | grep -iE '^HTTP|set-cookie'
   ```

   會看到 `200` 與 1 行 `set-cookie: tell.session=…; Max-Age=2592000; HttpOnly;
   SameSite=Strict; Path=/`。`HttpOnly` 代表前端程式讀不到它，`Max-Age=2592000` 就是 30 天。

3. 查現在的狀態、以及讓同一個驗證碼再用 1 次：

   ```bash
   curl -s -b /tmp/tell-cookies.txt http://127.0.0.1:4000/verify/session
   curl -s -X POST http://127.0.0.1:4000/verify/confirm \
     -d '{"address":"you@example.com","code":"123456"}'
   ```

   第 1 條是 `{"verified":true}`；第 2 條是 `403 {"verified":false,"reason":"invalid_code"}`，
   因為驗證碼用過就作廢。

4. 簽出：

   ```bash
   curl -is -b /tmp/tell-cookies.txt -X DELETE http://127.0.0.1:4000/verify/session \
     | grep -iE '^HTTP|set-cookie'
   ```

   `204`，同一行 `set-cookie` 換成 `Max-Age=0`。之後 `GET /verify/session` 回到
   `{"verified":false}`。

### 你會親身遇到的 3 條規則

* **60 秒內重複申請會吃 429**，回應裡帶著 `retryAfterMs`，那是它要你等多久，不是建議值。
* **壞形狀與沒權限是不同件事**：地址不合法是 `400 invalid_request`，來源不在白名單是
  `403`，限速才是 `429`。這 3 種都不回答「這個地址存不存在」。
* **驗證碼有 10 分鐘壽命、用過即失效、重新申請會讓舊的那份作廢**，所以第 2 步失敗最常見的
  原因是你重新申請過、手上那枚已經作廢，而不是打錯字。

### 讓瀏覽器也帶著憑證進房間

憑證是給瀏覽器用的，但介面沒有按鈕，所以目前只能手動把它放進瀏覽器的 cookie 裡：

1. 用第 2 步拿到 `tell.session` 的值。
2. 打開 http://127.0.0.1:5173/，在開發者工具的儲存面板把 name 為 `tell.session`、
   value 為該值的 cookie 加在**你正在瀏覽的那個網域**上（`127.0.0.1` 與 `localhost` 是
   2 個不同的 jar，加錯了等於沒加）。
3. 重新整理，再開第 2 個分頁重新整理。

會看到的結果（這段是實測過的，不是預期）：同一帳號的 2 個分頁在在場名單上只有 1 筆，
該筆帶著 `verified: true`，未驗證的成員完全沒有這個欄位；關掉其中 1 個分頁不會出現離開
公告，關到最後 1 個才會。名冊上不會出現你的地址，也不會出現任何可追蹤的帳號識別符。

這是過渡做法，不是介面設計；按鈕做完之後這一節就該消失（見 [ROADMAP](ROADMAP.md) 第 2 節）。

## 五、提交前要跑的指令

| 指令 | 在做什麼 |
| :--- | :--- |
| `npm run typecheck` | 全部原始碼的型別檢查 |
| `npm test` | 單元測試，不開連接埠，秒級跑完 |
| `npm run test:e2e` | 端到端測試，自己起伺服端實例 |
| `npm run check` | 文字、中英文件同步、狀態數字是否過期 |
| `npm run status` | 重新產生狀態數字（不要手改那段數字） |
| `npm run build` | 打包，同時會跑型別檢查 |

端到端有 1 條要經前端開發代理，只有在開發伺服器在場時才跑，否則回報**跳過**而不是通過。
「跳過」與「通過」必須分得開，否則那條用例只會提供虛假的安全感。

## 六、出錯時的排查順序

| 症狀 | 先查 | 大多數時候意味著 |
| :--- | :--- | :--- |
| 頁面一直顯示連線中 | `curl -s http://127.0.0.1:4000/health` 有沒有回應 | 伺服端沒起來，或它綁的位址與代理目標不是同 1 個 |
| `EADDRINUSE` | `ss -ltnp \| grep 4000` | 已經有一個伺服端在跑，先收掉或換埠 |
| 啟動就被專案鎖擋下 | 錯誤訊息裡那個 PID | 同一個專案已有 1 個前端開發伺服器 |
| 申請一直回 `429` | 回應裡的 `retryAfterMs` | 撞到限速，不是程式壞了 |
| 驗證一直回 `invalid_code` | 是否重新申請過、是否過了 10 分鐘 | 舊的那枚已被作廢 |
| 驗證成功但房間沒反應 | cookie 加在哪個網域、有沒有重新整理 | 網域對不上，或即時連線是在驗證之前建立的 |
| 改了 `.env` 沒反應 | 進程有沒有重啟 | 設定只在啟動時讀 1 次 |

## 七、這份文件刻意不寫的事實

同一個事實只留 1 個落點，所以這裡不放：可設定的環境變數清單（在
[README](../README.md) 的設定節）、限制值的數字（在 [PROTOCOL](PROTOCOL.md)）、
測試數量與涵蓋範圍（在 [STATUS](STATUS.md)，由指令產生，抄 1 遍就有了第 2 份會過期的真相）、
以及「為什麼選這個不選那個」（在 [DECISIONS](DECISIONS.md)）。
