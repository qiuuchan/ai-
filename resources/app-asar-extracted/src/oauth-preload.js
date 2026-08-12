installGooglePasskeyBypass();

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
