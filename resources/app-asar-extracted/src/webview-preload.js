const { ipcRenderer } = require('electron');

const DEBUG_LOG_ENABLED = process.env.AIAM_DEBUG_LOG === '1';
if (!DEBUG_LOG_ENABLED) {
  console.log = () => {};
}

installGooglePasskeyBypass();

console.log('[webview-preload] loaded:', location.href);

function installGooglePasskeyBypass() {
  if (typeof process !== 'undefined' && process.env?.AIAM_ENABLE_GOOGLE_PASSKEY_JS_PATCH !== '1') return;
  if (!/^(accounts\.)?google\.com$/i.test(location.hostname)) return;
  try {
    const code = `
      (function () {
        if (!/^(accounts\\.)?google\\.com$/i.test(location.hostname)) return;
        var makeError = function () {
          try {
            return new DOMException("Passkey disabled for embedded login", "NotAllowedError");
          } catch (e) {
            var err = new Error("Passkey disabled for embedded login");
            err.name = "NotAllowedError";
            return err;
          }
        };
        var wrap = function (target, name) {
          if (!target || typeof target[name] !== "function") return;
          var original = target[name].bind(target);
          var patched = function (options) {
            if (options && options.publicKey) return Promise.reject(makeError());
            return original(options);
          };
          try {
            Object.defineProperty(target, name, {
              value: patched,
              configurable: true,
              writable: true
            });
          } catch (e) {
            try { target[name] = patched; } catch (_) {}
          }
        };
        if (navigator.credentials) {
          wrap(navigator.credentials, "get");
          wrap(navigator.credentials, "create");
        }
        if (window.CredentialsContainer && window.CredentialsContainer.prototype) {
          wrap(window.CredentialsContainer.prototype, "get");
          wrap(window.CredentialsContainer.prototype, "create");
        }
        if (window.PublicKeyCredential) {
          try {
            Object.defineProperty(window.PublicKeyCredential, "isUserVerifyingPlatformAuthenticatorAvailable", {
              value: function () { return Promise.resolve(false); },
              configurable: true
            });
          } catch (e) {}
          try {
            Object.defineProperty(window.PublicKeyCredential, "isConditionalMediationAvailable", {
              value: function () { return Promise.resolve(false); },
              configurable: true
            });
          } catch (e) {}
        }
        window.__AIAM_GOOGLE_PASSKEY_BYPASS = true;
      })();
    `;
    const script = document.createElement('script');
    script.textContent = code;
    (document.documentElement || document.head || document).appendChild(script);
    script.remove();
  } catch (e) {}
}

window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  console.log('[webview-preload] postMessage:', data.type);

  if (data.type === 'electronDownload' && data.data && data.data.url) {
    const { url, backupUrl, filename } = data.data;
    if (String(url).startsWith('blob:')) {
      fetchBlobAndSend(url, filename || 'download');
      return;
    }
    ipcRenderer.sendToHost('download-request', { url, backupUrl, filename });
    return;
  }

  if (data.type === 'AIAM_DOLA_BG_REQUEST' && data.requestId && data.message) {
    ipcRenderer.sendToHost('dola-bg-request', {
      requestId: data.requestId,
      message: data.message
    });
    return;
  }

  if (data.type === 'AIAM_VIDEO_GENERATED_NOTICE') {
    ipcRenderer.sendToHost('video-generated-notice', data.data || {});
    return;
  }

  if (data.type === 'imageDataExtracted') {
    const images = (Array.isArray(data.data) ? data.data : []).map(img => ({
      type: 'image',
      url: img.no_watermark_url || img.watermark_url || img.url,
      thumbUrl: img.watermark_url || img.thumbUrl || img.no_watermark_url || img.url,
      width: img.width,
      height: img.height,
      title: img.title || img.prompt || img.description,
      source: img.source || 'image-data-extracted',
      pageUrl: location.href,
      referer: location.href
    })).filter(img => img.url);

    if (images.length > 0) {
      ipcRenderer.sendToHost('captured-resources', images);
    }
    return;
  }

  if (data.type === 'videoDataExtracted' && Array.isArray(data.data) && data.data.length > 0) {
    const videos = data.data.map(v => ({
      type: 'video',
      url: v.videoUrl || v.url || '',
      backupUrl: v.backupUrl || '',
      replaceDolaNowatermarkScan: !!v.replaceDolaNowatermarkScan,
      vid: v.vid,
      nodeId: v.nodeId,
      messageId: v.messageId,
      keySeed: v.keySeed,
      fplayUrl: v.fplayUrl || '',
      videoInfo: v.videoInfo || null,
      shareUrl: v.shareUrl || '',
      threadUrl: v.threadUrl || '',
      dolaRecordKey: v.dolaRecordKey || '',
      dolaVideoElementId: v.dolaVideoElementId,
      dolaVideoIndex: v.dolaVideoIndex,
      dolaCardId: v.dolaCardId,
      title: v.title,
      thumbUrl: v.thumbUrl,
      source: v.source,
      pageUrl: location.href,
      referer: location.href,
      width: v.width,
      height: v.height,
      definition: v.definition,
      confirmedNoWatermark: !!v.confirmedNoWatermark,
      status: v.status || (v.videoUrl || v.url ? 'ready' : 'pending')
    }));
    ipcRenderer.sendToHost('video-metadata', videos);
    return;
  }

  if (data.type === 'videoDownloadResult' && data.data) {
    const result = data.data;
    if (result.success && result.videoUrl) {
      ipcRenderer.sendToHost('captured-resources', [{
        type: 'video',
        url: result.videoUrl,
        backupUrl: result.backupUrl,
        width: result.width,
        height: result.height,
        vid: result.vid,
        nodeId: result.nodeId,
        messageId: result.messageId,
        keySeed: result.keySeed,
        dolaVideoElementId: result.dolaVideoElementId,
        dolaVideoIndex: result.dolaVideoIndex,
        dolaCardId: result.dolaCardId,
        title: result.title,
        thumbUrl: result.thumbUrl,
        source: result.source,
        pageUrl: location.href,
        referer: location.href,
        definition: result.definition,
        confirmedNoWatermark: !!result.confirmedNoWatermark
      }]);
      if (result.downloadAfterResolve) {
        ipcRenderer.sendToHost('download-request', {
          url: result.videoUrl,
          backupUrl: result.backupUrl,
          filename: result.filename || '',
          type: 'video',
          source: result.source || '',
          confirmedNoWatermark: !!result.confirmedNoWatermark
        });
      }
    } else {
      ipcRenderer.sendToHost('download-error', {
        filename: result.filename || '',
        messageId: result.messageId || '',
        error: result.error || '解析下载链接失败'
      });
    }
  }
});

async function fetchBlobAndSend(blobUrl, filename) {
  try {
    const res = await fetch(blobUrl);
    if (!res.ok) {
      ipcRenderer.sendToHost('download-error', { error: `HTTP ${res.status}`, url: blobUrl });
      return;
    }

    const buffer = await res.arrayBuffer();
    const mime = res.headers.get('content-type') || 'application/octet-stream';
    let ext = '';
    if (mime.includes('png')) ext = '.png';
    else if (mime.includes('jpeg') || mime.includes('jpg')) ext = '.jpg';
    else if (mime.includes('webp')) ext = '.webp';
    else if (mime.includes('mp4')) ext = '.mp4';
    else if (mime.includes('gif')) ext = '.gif';

    const baseName = String(filename || 'download');
    const finalFilename = /\.[a-z0-9]{2,5}$/i.test(baseName) ? baseName : baseName + ext;

    ipcRenderer.sendToHost('download-blob', {
      filename: finalFilename,
      mime,
      buffer: Array.from(new Uint8Array(buffer))
    });
  } catch (e) {
    ipcRenderer.sendToHost('download-error', { error: e.message || String(e), url: blobUrl });
  }
}
