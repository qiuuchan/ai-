# 豆包管理器 AI Bridge

`AI Bridge` 是豆包管理器（`doubao/resources/app-asar-extracted/`）内置的一个轻量 HTTP 控制层。启动应用后，它会自动在本地监听一个 TCP 端口，外部脚本或 MCP 客户端可以通过 REST API 驱动账号标签的打开、关闭、激活，以及对指定账号 webview 截图、执行 JS、导航 URL。

## 启动与配置

在 `doubao/` 目录下执行：

```powershell
npm start
```

控制台会输出类似：

```text
[ai-bridge] listening on http://127.0.0.1:9230
```

### 环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `AIAM_BRIDGE_PORT` | AI Bridge 监听端口 | `9230` |
| `AIAM_BRIDGE_DISABLED` | 设置为 `1` 则禁用 Bridge | - |
| `AIAM_REMOTE_DEBUG_PORT` | Electron CDP 调试端口 | `9223` |

端口被占用时，Bridge 会自动尝试 `9231` ~ `9240`。

## API 列表

### GET /api/status

获取 Bridge 与当前会话状态。

```bash
curl http://127.0.0.1:9230/api/status
```

响应示例：

```json
{
  "ok": true,
  "bridge": true,
  "remoteDebugPort": "9223",
  "openTabs": ["acc_xxx"],
  "activeTabId": "acc_xxx"
}
```

### GET /api/accounts

列出所有账号。

```bash
curl http://127.0.0.1:9230/api/accounts
```

响应示例：

```json
{
  "ok": true,
  "accounts": [
    {
      "id": "acc_xxx",
      "platform": "doubao",
      "platformName": "豆包",
      "name": "豆包-1",
      "url": "https://www.doubao.com/chat/...",
      "createdAt": "..."
    }
  ]
}
```

### POST /api/accounts/:id/open

打开指定账号标签；如果已打开，则切到前台。

```bash
curl -X POST http://127.0.0.1:9230/api/accounts/acc_xxx/open
```

### POST /api/accounts/:id/close

关闭指定账号标签。

```bash
curl -X POST http://127.0.0.1:9230/api/accounts/acc_xxx/close
```

### POST /api/accounts/:id/activate

激活（显示）已打开的指定账号标签。

```bash
curl -X POST http://127.0.0.1:9230/api/accounts/acc_xxx/activate
```

### POST /api/accounts/:id/navigate

在指定账号的 webview 中导航到目标 URL。

```bash
curl -X POST http://127.0.0.1:9230/api/accounts/acc_xxx/navigate `
  -H "Content-Type: application/json" `
  -d '{"url": "https://www.doubao.com"}'
```

### POST /api/accounts/:id/evaluate

在指定账号的 webview 中执行 JavaScript 并返回结果。

```bash
curl -X POST http://127.0.0.1:9230/api/accounts/acc_xxx/evaluate `
  -H "Content-Type: application/json" `
  -d '{"code": "document.title"}'
```

响应示例：

```json
{
  "ok": true,
  "action": "evaluate",
  "result": "豆包"
}
```

### GET /api/accounts/:id/screenshot

对指定账号的当前 webview 截图，返回 PNG 的 base64 data URL。

```bash
curl http://127.0.0.1:9230/api/accounts/acc_xxx/screenshot
```

响应示例：

```json
{
  "ok": true,
  "action": "screenshot",
  "format": "png",
  "dataUrl": "data:image/png;base64,iVBORw0KGgo..."
}
```

将截图保存为文件（PowerShell）：

```powershell
$response = Invoke-RestMethod -Uri http://127.0.0.1:9230/api/accounts/acc_xxx/screenshot
$bytes = [Convert]::FromBase64String(($response.dataUrl -replace '^data:image/png;base64,'))
[System.IO.File]::WriteAllBytes("D:\\tmp\\screenshot.png", $bytes)
```

## 与 Midscene 配合

1. 先通过 `/api/accounts/:id/open` 打开目标账号。
2. 通过 `/api/accounts/:id/screenshot` 获取当前页面图像。
3. 通过 `/api/accounts/:id/evaluate` 执行具体交互（点击、输入等）。

后续可扩展为 Midscene CDP 直连该账号 webview，实现自然语言驱动。

## 故障排查

- **Bridge 未启动**：检查控制台是否有 `[ai-bridge] listening on ...`；若设置了 `AIAM_BRIDGE_DISABLED=1` 则不会启动。
- **端口冲突**：Bridge 会自动尝试后续端口；查看控制台确认最终端口。
- **账号 webview 未找到**：先调用 `/open` 打开账号标签，再执行 `navigate` / `evaluate` / `screenshot`。
- **Renderer 命令超时**：确认应用窗口已正常加载，`renderer/app.js` 已初始化完成。
