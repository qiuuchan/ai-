const http = require('http');
const path = require('path');
const fs = require('fs');
const { webContents, clipboard } = require('electron');

const DEFAULT_PORT = 9230;
const PORT_RANGE_END = 9240;
const REQUEST_TIMEOUT_MS = 10000;

let stateAccessors = null;
let server = null;
let pendingRequests = new Map();
let requestIdCounter = 0;

// Load root .env if present so we can reuse Midscene credentials for vision.
const rootEnvPath = path.join(__dirname, '..', '..', '..', '..', '.env');
if (fs.existsSync(rootEnvPath)) {
  try {
    const envText = fs.readFileSync(rootEnvPath, 'utf-8');
    for (const line of envText.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx <= 0 || line.startsWith('#')) continue;
      const key = line.slice(0, idx).trim();
      const value = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch (e) {}
}

function setStateAccessors(accessors) {
  stateAccessors = accessors;
}

function getAccounts() {
  return stateAccessors?.getAccounts ? stateAccessors.getAccounts() : [];
}

function getWebviewMap() {
  return stateAccessors?.getWebviewMap ? stateAccessors.getWebviewMap() : {};
}

function getMainWindow() {
  return stateAccessors?.getMainWindow ? stateAccessors.getMainWindow() : null;
}

function getSessionData() {
  return stateAccessors?.getSessionData ? stateAccessors.getSessionData() : { openTabs: [], activeTabId: null };
}

function getRemoteDebugPort() {
  return process.env.AIAM_REMOTE_DEBUG_PORT || '9223';
}

function getBridgeToken() {
  return process.env.AIAM_BRIDGE_TOKEN || '';
}

function isTokenValid(req) {
  const configured = getBridgeToken();
  if (!configured) return true; // public if no token configured
  const auth = req.headers['authorization'] || '';
  const match = auth.match(/^Bearer\s+(\S+)$/i);
  return match && match[1] === configured;
}

function sendCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res, statusCode, data) {
  if (res.writableEnded || res.destroyed) return;
  try {
    sendCorsHeaders(res);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.writeHead(statusCode);
    res.end(JSON.stringify(data));
  } catch (e) {
    // Client disconnected; ignore EPIPE.
  }
}

function sendError(res, statusCode, error) {
  sendJson(res, statusCode, { ok: false, error: String(error || 'unknown error') });
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function getWebContentsByAccountId(accountId) {
  const map = getWebviewMap();
  for (const [wcId, accId] of Object.entries(map)) {
    if (accId === accountId) {
      try {
        const wc = webContents.fromId(Number(wcId));
        if (wc && !wc.isDestroyed()) return wc;
      } catch (e) {}
    }
  }
  return null;
}

function sendRendererCommand(command, accountId, data = null) {
  return new Promise((resolve, reject) => {
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) {
      return reject(new Error('Main window not available'));
    }
    const requestId = `req_${Date.now()}_${++requestIdCounter}`;
    const timeout = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error('Renderer command timeout'));
    }, REQUEST_TIMEOUT_MS);

    pendingRequests.set(requestId, { resolve, reject, timeout });
    mainWindow.webContents.send('ai-bridge-command', { requestId, command, accountId, data });
  });
}

function handleBridgeReply(event, { requestId, ok, error }) {
  const pending = pendingRequests.get(requestId);
  if (!pending) return;
  pendingRequests.delete(requestId);
  clearTimeout(pending.timeout);
  if (ok) pending.resolve();
  else pending.reject(new Error(error || 'Renderer command failed'));
}

async function openaiCompatibleRequest(messages, options = {}) {
  const baseUrl = process.env.MIDSCENE_MODEL_BASE_URL || process.env.MIDSCENE_API_URL || '';
  const apiKey = process.env.MIDSCENE_MODEL_API_KEY || process.env.MIDSCENE_API_KEY || '';
  const model = process.env.MIDSCENE_MODEL_NAME || options.model || 'qwen3.6-flash';
  if (!baseUrl || !apiKey) {
    throw new Error('Vision model not configured; set MIDSCENE_MODEL_BASE_URL and MIDSCENE_MODEL_API_KEY');
  }
  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  const body = {
    model,
    messages,
    max_tokens: options.maxTokens || 512,
    temperature: options.temperature ?? 0.1
  };
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify(body)
    });
  } catch (e) {
    throw new Error(`fetch failed: ${e.message || e} (url: ${url})`);
  }
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Vision API error ${response.status}: ${text.slice(0, 500)}`);
  }
  const json = await response.json();
  return json.choices?.[0]?.message?.content || '';
}

async function visionLocate(wc, description) {
  const image = await wc.capturePage();
  const base64 = image.toDataURL().replace(/^data:image\/\w+;base64,/, '');
  const messages = [
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: `在截图中找到"${description}"。只返回JSON：{"found": true/false, "x": 整数, "y": 整数}，坐标是相对于截图左上角的中心点像素坐标。` +
                `如果找不到，返回 {"found": false, "x": 0, "y": 0}。不要返回任何其他文字。`
        },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${base64}` } }
      ]
    }
  ];
  const raw = await openaiCompatibleRequest(messages, { temperature: 0.05 });
  const match = raw.match(/\{[\s\S]*\}/);
  let result = { found: false, x: 0, y: 0 };
  try {
    if (match) result = JSON.parse(match[0]);
  } catch (e) {}
  return result;
}

async function executeJs(wc, code, userGesture = false) {
  return await wc.executeJavaScript(code, userGesture);
}

const routes = [
  {
    method: 'GET',
    path: /^\/api\/status$/,
    public: true,
    handler: async (req, res, _matches) => {
      const session = getSessionData();
      sendJson(res, 200, {
        ok: true,
        bridge: true,
        remoteDebugPort: getRemoteDebugPort(),
        openTabs: session.openTabs || [],
        activeTabId: session.activeTabId || null
      });
    }
  },
  {
    method: 'GET',
    path: /^\/api\/accounts$/,
    handler: async (req, res, _matches) => {
      sendJson(res, 200, { ok: true, accounts: getAccounts() });
    }
  },
  {
    method: 'POST',
    path: /^\/api\/accounts\/([^/]+)\/open$/,
    handler: async (req, res, matches) => {
      await sendRendererCommand('open', matches[1]);
      sendJson(res, 200, { ok: true, action: 'open' });
    }
  },
  {
    method: 'POST',
    path: /^\/api\/accounts\/([^/]+)\/close$/,
    handler: async (req, res, matches) => {
      await sendRendererCommand('close', matches[1]);
      sendJson(res, 200, { ok: true, action: 'close' });
    }
  },
  {
    method: 'POST',
    path: /^\/api\/accounts\/([^/]+)\/activate$/,
    handler: async (req, res, matches) => {
      await sendRendererCommand('activate', matches[1]);
      sendJson(res, 200, { ok: true, action: 'activate' });
    }
  },
  {
    method: 'POST',
    path: /^\/api\/accounts\/([^/]+)\/navigate$/,
    handler: async (req, res, matches) => {
      const body = await parseBody(req);
      const url = body.url;
      if (!url || typeof url !== 'string') {
        return sendError(res, 400, 'Missing or invalid "url" in body');
      }
      const wc = getWebContentsByAccountId(matches[1]);
      if (!wc) return sendError(res, 404, 'Account webview not found or not opened');
      await wc.loadURL(url);
      sendJson(res, 200, { ok: true, action: 'navigate', url });
    }
  },
  {
    method: 'POST',
    path: /^\/api\/accounts\/([^/]+)\/evaluate$/,
    handler: async (req, res, matches) => {
      const body = await parseBody(req);
      const code = body.code;
      if (!code || typeof code !== 'string') {
        return sendError(res, 400, 'Missing or invalid "code" in body');
      }
      const wc = getWebContentsByAccountId(matches[1]);
      if (!wc) return sendError(res, 404, 'Account webview not found or not opened');
      let result;
      if (body.frameUrl) {
        const targetUrl = String(body.frameUrl);
        let frame = null;
        for (const f of wc.mainFrame.framesInSubtree) {
          try {
            if (f.url && f.url.includes(targetUrl)) {
              frame = f;
              break;
            }
          } catch (e) {}
        }
        if (!frame) return sendError(res, 404, `Frame not found matching: ${targetUrl}`);
        result = await frame.executeJavaScript(code, true);
      } else {
        result = await executeJs(wc, code, true);
      }
      sendJson(res, 200, { ok: true, action: 'evaluate', result });
    }
  },
  {
    method: 'GET',
    path: /^\/api\/accounts\/([^/]+)\/screenshot$/,
    handler: async (req, res, matches) => {
      const accountId = matches[1];
      const wc = getWebContentsByAccountId(accountId);
      if (!wc) return sendError(res, 404, 'Account webview not found or not opened');
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const format = url.searchParams.get('format') || 'json';
      // Background/inactive webviews may render at 0x0 or hang on capture.
      // Briefly activate the target tab, capture, then restore the previous active tab.
      const session = getSessionData();
      const previousActive = session.activeTabId || null;
      let image;
      try {
        if (previousActive !== accountId) {
          await sendRendererCommand('activate', accountId);
          // Give the renderer a tick to resize and composite.
          await new Promise(r => setTimeout(r, 150));
        }
        image = await wc.capturePage();
      } finally {
        if (previousActive && previousActive !== accountId) {
          try {
            await sendRendererCommand('activate', previousActive);
          } catch (e) {}
        }
      }
      if (format === 'png') {
        const png = image.toPNG();
        if (res.writableEnded || res.destroyed) return;
        sendCorsHeaders(res);
        res.setHeader('Content-Type', 'image/png');
        res.writeHead(200);
        res.end(png);
      } else {
        const base64 = image.toDataURL();
        sendJson(res, 200, { ok: true, action: 'screenshot', format: 'png', dataUrl: base64 });
      }
    }
  },
  {
    method: 'POST',
    path: /^\/api\/accounts\/([^/]+)\/click$/,
    handler: async (req, res, matches) => {
      const body = await parseBody(req);
      const wc = getWebContentsByAccountId(matches[1]);
      if (!wc) return sendError(res, 404, 'Account webview not found or not opened');
      if (body.selector) {
        const js = `
          const el = document.querySelector(${JSON.stringify(body.selector)});
          if (!el) throw new Error('Element not found: ' + ${JSON.stringify(body.selector)});
          el.click();
        `;
        if (body.frameUrl) {
          const targetUrl = String(body.frameUrl);
          let frame = null;
          for (const f of wc.mainFrame.framesInSubtree) {
            try { if (f.url && f.url.includes(targetUrl)) { frame = f; break; } } catch (e) {}
          }
          if (!frame) return sendError(res, 404, `Frame not found matching: ${targetUrl}`);
          await frame.executeJavaScript(js, true);
        } else {
          await executeJs(wc, js, true);
        }
      } else if (typeof body.x === 'number' && typeof body.y === 'number') {
        wc.sendInputEvent({ type: 'mouseDown', x: body.x, y: body.y, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', x: body.x, y: body.y, button: 'left', clickCount: 1 });
      } else {
        return sendError(res, 400, 'Provide "selector" or numeric "x" and "y"');
      }
      sendJson(res, 200, { ok: true, action: 'click', selector: body.selector, x: body.x, y: body.y });
    }
  },
  {
    method: 'POST',
    path: /^\/api\/accounts\/([^/]+)\/drag$/,
    handler: async (req, res, matches) => {
      const body = await parseBody(req);
      const wc = getWebContentsByAccountId(matches[1]);
      if (!wc) return sendError(res, 404, 'Account webview not found or not opened');
      const x = body.x, y = body.y, deltaX = body.deltaX, deltaY = body.deltaY, steps = body.steps || 10;
      if (typeof x !== 'number' || typeof y !== 'number' || typeof deltaX !== 'number' || typeof deltaY !== 'number') {
        return sendError(res, 400, 'Provide numeric "x", "y", "deltaX", "deltaY"');
      }
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      for (let i = 1; i <= steps; i++) {
        await new Promise(r => setTimeout(r, 16));
        wc.sendInputEvent({ type: 'mouseMove', x: x + (deltaX * i / steps), y: y + (deltaY * i / steps) });
      }
      await new Promise(r => setTimeout(r, 50));
      wc.sendInputEvent({ type: 'mouseUp', x: x + deltaX, y: y + deltaY, button: 'left' });
      sendJson(res, 200, { ok: true, action: 'drag', x, y, deltaX, deltaY });
    }
  },
  {
    method: 'POST',
    path: /^\/api\/accounts\/([^/]+)\/fill$/,
    handler: async (req, res, matches) => {
      const body = await parseBody(req);
      const value = body.value;
      if (value === undefined || value === null) {
        return sendError(res, 400, 'Missing "value" in body');
      }
      const wc = getWebContentsByAccountId(matches[1]);
      if (!wc) return sendError(res, 404, 'Account webview not found or not opened');
      if (body.selector) {
        // Escape non-ASCII chars so the injected code survives GBK/legacy encodings.
        const safeValue = String(value).replace(/[^\x00-\x7F]/g, ch => {
          const hex = ch.charCodeAt(0).toString(16).padStart(4, '0');
          return '\\u' + hex;
        });
        const js = `
          const el = document.querySelector(${JSON.stringify(body.selector)});
          if (!el) throw new Error('Element not found: ' + ${JSON.stringify(body.selector)});
          el.focus();
          el.select && el.select();
          el.value = '${safeValue}';
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        `;
        if (body.frameUrl) {
          const targetUrl = String(body.frameUrl);
          let frame = null;
          for (const f of wc.mainFrame.framesInSubtree) {
            try { if (f.url && f.url.includes(targetUrl)) { frame = f; break; } } catch (e) {}
          }
          if (!frame) return sendError(res, 404, `Frame not found matching: ${targetUrl}`);
          try {
            await frame.executeJavaScript(js, true);
          } catch (e) {
            return sendError(res, 500, `Frame evaluate failed: ${e?.message || e}`);
          }
        } else {
          await executeJs(wc, js, true);
        }
      } else if (typeof body.x === 'number' && typeof body.y === 'number') {
        // Focus via click, select all, then insert text via webContents.insertText.
        // This bypasses page-encoding issues that corrupt JS-set .value on GBK pages.
        wc.sendInputEvent({ type: 'mouseDown', x: body.x, y: body.y, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', x: body.x, y: body.y, button: 'left', clickCount: 1 });
        await new Promise(r => setTimeout(r, 80));
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'a', modifiers: ['control'] });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'a', modifiers: ['control'] });
        await new Promise(r => setTimeout(r, 50));
        wc.insertText(String(value));
        await new Promise(r => setTimeout(r, 50));
      } else {
        return sendError(res, 400, 'Provide "selector" or numeric "x" and "y"');
      }
      sendJson(res, 200, { ok: true, action: 'fill', selector: body.selector, x: body.x, y: body.y });
    }
  },
  {
    method: 'POST',
    path: /^\/api\/accounts\/([^/]+)\/wait$/,
    handler: async (req, res, matches) => {
      const body = await parseBody(req);
      const wc = getWebContentsByAccountId(matches[1]);
      if (!wc) return sendError(res, 404, 'Account webview not found or not opened');
      if (body.selector) {
        const timeout = body.timeout || 10000;
        const start = Date.now();
        while (Date.now() - start < timeout) {
          const found = await executeJs(wc, `!!document.querySelector(${JSON.stringify(body.selector)})`);
          if (found) return sendJson(res, 200, { ok: true, action: 'wait', selector: body.selector, found: true });
          await new Promise(r => setTimeout(r, 300));
        }
        sendJson(res, 200, { ok: true, action: 'wait', selector: body.selector, found: false });
      } else if (typeof body.ms === 'number') {
        await new Promise(r => setTimeout(r, body.ms));
        sendJson(res, 200, { ok: true, action: 'wait', ms: body.ms });
      } else {
        return sendError(res, 400, 'Provide "selector" or "ms"');
      }
    }
  },
  {
    method: 'POST',
    path: /^\/api\/accounts\/([^/]+)\/locate$/,
    handler: async (req, res, matches) => {
      const body = await parseBody(req);
      const description = body.description;
      if (!description || typeof description !== 'string') {
        return sendError(res, 400, 'Missing "description" in body');
      }
      const wc = getWebContentsByAccountId(matches[1]);
      if (!wc) return sendError(res, 404, 'Account webview not found or not opened');
      let result = { found: false, x: 0, y: 0, method: 'none' };
      if (body.selector) {
        try {
          const js = `
            const el = document.querySelector(${JSON.stringify(body.selector)});
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          `;
          let rect = null;
          if (body.frameUrl) {
            const targetUrl = String(body.frameUrl);
            let frame = null;
            for (const f of wc.mainFrame.framesInSubtree) {
              try { if (f.url && f.url.includes(targetUrl)) { frame = f; break; } } catch (e) {}
            }
            if (frame) rect = await frame.executeJavaScript(js, true);
          } else {
            rect = await executeJs(wc, js, true);
          }
          if (rect) {
            result = { found: true, x: rect.x, y: rect.y, method: 'dom' };
          }
        } catch (e) {}
      }
      if (!result.found) {
        const vision = await visionLocate(wc, description);
        if (vision.found) {
          result = { found: true, x: vision.x, y: vision.y, method: 'vision' };
        }
      }
      sendJson(res, 200, { ok: true, action: 'locate', ...result });
    }
  },
  {
    method: 'POST',
    path: /^\/api\/accounts\/([^/]+)\/request-help$/,
    handler: async (req, res, matches) => {
      const body = await parseBody(req);
      const message = body.message || '需要人工协助';
      const timeout = body.timeout || 300000;
      // Activate the account tab and show a modal dialog through the renderer.
      await sendRendererCommand('activate', matches[1]);
      const result = await sendRendererCommand('requestHelp', matches[1], { message, timeout });
      sendJson(res, 200, { ok: true, action: 'request-help', result });
    }
  }
];

function findRoute(method, urlPath) {
  for (const route of routes) {
    if (route.method !== method) continue;
    const matches = urlPath.match(route.path);
    if (matches) return { route, matches };
  }
  return null;
}

function createRequestHandler() {
  return async (req, res) => {
    let aborted = false;
    req.on('close', () => { if (req.aborted) aborted = true; });

    if (req.method === 'OPTIONS') {
      sendCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const found = findRoute(req.method, url.pathname);
    if (!found) {
      return sendError(res, 404, `Route not found: ${req.method} ${url.pathname}`);
    }

    if (!found.route.public && !isTokenValid(req)) {
      return sendError(res, 401, 'Unauthorized: missing or invalid Authorization Bearer token');
    }

    try {
      await found.route.handler(req, res, found.matches);
    } catch (e) {
      if (!aborted && !res.writableEnded && !res.destroyed) {
        try {
          console.error('[ai-bridge] request error:', e.message);
        } catch (_) {}
        sendError(res, 500, e.message);
      }
    }
  };
}

function tryListen(port, maxPort) {
  return new Promise((resolve, reject) => {
    server = http.createServer(createRequestHandler());
    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE' && port < maxPort) {
        console.log(`[ai-bridge] port ${port} in use, trying ${port + 1}`);
        tryListen(port + 1, maxPort).then(resolve).catch(reject);
      } else {
        reject(err);
      }
    });
    server.listen(port, '127.0.0.1', () => {
      console.log(`[ai-bridge] listening on http://127.0.0.1:${port}`);
      resolve(port);
    });
  });
}

async function start() {
  if (process.env.AIAM_BRIDGE_DISABLED === '1') {
    console.log('[ai-bridge] disabled by AIAM_BRIDGE_DISABLED=1');
    return;
  }
  const startPort = Number(process.env.AIAM_BRIDGE_PORT) || DEFAULT_PORT;
  try {
    await tryListen(startPort, PORT_RANGE_END);
  } catch (e) {
    console.error('[ai-bridge] failed to start:', e.message);
  }
}

function stop() {
  if (server) {
    server.close();
    server = null;
  }
}

module.exports = {
  setStateAccessors,
  start,
  stop,
  handleBridgeReply
};
