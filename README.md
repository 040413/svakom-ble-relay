# SVAKOM ST462D iOS 蓝牙中继方案（Railway MCP + GitHub Pages + Bluefy）

一套零电脑常开、纯手机即可运行的 iOS 蓝牙控制中继方案：
- **后端**：`server.js` 部署在 **Railway**，同时提供 MCP 接口（兼容 SSE `/sse` 与 Streamable HTTP `/mcp`）和 WebSocket 中继 `/ws`。
- **前端**：`docs/index.html` 部署在 **GitHub Pages**，用 iPhone 的 **Bluefy** 浏览器打开，负责连接蓝牙玩具 + Railway + 无声音频后台保活。

---

## 第一步：上传代码到 GitHub（1 分钟）

1. 登录 [GitHub](https://github.com)（没有账号先注册一个）。
2. 点击右上角 **+** -> **New repository**，仓库名填 `svakom-ble-relay`，设为 **Public**（GitHub Pages 免费版需要 Public），点击 **Create repository**。
3. 在新仓库页面点击 **uploading an existing file**，把本项目里的以下文件上传上去（保持 `docs/index.html` 在 `docs` 文件夹内）：
   - `package.json`
   - `railway.json`
   - `server.js`
   - `README.md`
   - `docs/index.html`
4. 点击 **Commit changes** 保存。

---

## 第二步：部署 MCP 中继服务器到 Railway（2 分钟）

1. 打开 [Railway](https://railway.app)，用 **GitHub 账号登录**。
2. 点击 **New Project** -> **Deploy from GitHub repo** -> 选择刚刚创建的 `svakom-ble-relay`。
3. 等待自动构建完成（看到绿色 **Online** 即可）。
4. 点击该服务 -> **Settings** -> **Networking** -> **Generate Domain**，会生成一个类似 `https://svakom-ble-relay-xxxx.up.railway.app` 的公网域名。
5. （可选，建议）在 **Variables** 里添加一个环境变量 `RELAY_TOKEN`，值随便设一个密码（比如 `mysecret123`），防止别人连上你的中继。
6. 在浏览器打开你的 Railway 域名，如果看到 `{"ok":true,"service":"svakom-ble-mcp-relay",...}`，说明后端部署成功！

---

## 第三步：开启 GitHub Pages 发布 Bluefy 网页（1 分钟）

1. 回到 GitHub 你的 `svakom-ble-relay` 仓库。
2. 点击顶部 **Settings** -> 左侧 **Pages**。
3. 在 **Build and deployment** -> **Source** 选择 **Deploy from a branch**。
4. Branch 选择 `main`，文件夹选择 **`/docs`**，点击 **Save**。
5. 等 1 分钟刷新页面，顶部会出现你的中继网页地址，类似：`https://你的用户名.github.io/svakom-ble-relay/`。

---

## 第四步：在 iPhone Bluefy 中连接（1 分钟）

1. 在 App Store 下载免费浏览器 **Bluefy - Web BLE Browser**。
2. 开启手机蓝牙，**长按开机 SVAKOM ST462D**（确保它没有被官方 App 占着连接）。
3. 打开 **Bluefy**，访问第三步生成的 GitHub Pages 网址（需要开梯子）。
4. 在网页上依次操作：
   - **第 1 栏**：填入你的 Railway 域名（如果设了 `RELAY_TOKEN` 也填上），点 **连接服务器** -> 状态变绿「已连接」。
   - **第 2 栏**：点 **扫描并连接蓝牙**，在弹窗里选择你的 ST462D -> 状态变绿「已连接」。
   - **第 4 栏（先本地测试）**：点击「通道3 低档」「通道1 低档」「通道2 低档」或「5504 50%」，看看玩具哪个指令有反应，测试完点「⛔ 全部停止」。
   - **第 3 栏**：点击 **开启后台保活**（⚠️ 注意：**不要**和小手机/糯叽叽自带的保活同时开启，会冲突）。

---

## 第五步：在小手机 / 糯叽叽中配置 MCP

在小手机 / 糯叽叽的 MCP 设置里新增一个远程 MCP 服务器：

- **SSE 模式地址**：`https://你的域名.up.railway.app/sse`
- **Streamable HTTP 模式地址**：`https://你的域名.up.railway.app/mcp`
- 如果设置了 `RELAY_TOKEN`，在地址末尾加上 `?token=你的密码`（例如 `https://你的域名.up.railway.app/sse?token=mysecret123`）。

连上后，AI 就能看到 5 个工具：`toy_status`、`toy_set_speed`、`toy_set_pattern`、`toy_stop`、`toy_send_hex`。直接对 AI 说「检查玩具状态」或「开到 30%」即可！

---

## 关于 SVAKOM ST462D 协议测试说明

- 本项目默认使用 SVAKOM 安全控制通道 `FFE0` / `FFE1`，并已内置防护**严禁写入 `AE00`/`AE01`（OTA 刷机通道）**。
- ST462D 支持多马达（吮吸/伸缩/震动），不同固件的通道号可能略有差异：
  1. 连上蓝牙后，先看网页最下方 **「5. 运行日志」** 里的 `发现服务:` 和 `蓝牙回包 (Notify):`。
  2. 如果点击「通道1/2/3 低档」时有反应，记住对应的通道号，以后直接让 AI 用那个 `channel` 控制即可。
  3. 如果连上 `FFE0/FFE1` 后发送指令玩具只回包（如 `55 FF ...`）但不动，或者服务列表里没有 `FFE0`，把日志截图或复制发给我，我帮你适配 ST462D 的准确指令格式！
