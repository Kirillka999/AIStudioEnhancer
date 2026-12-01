/**
 * MAIN-world bridge for Google AI Studio's prompt attachments store (`document_start`).
 *
 * Google AI Studio stores ALL prompt-box attachments (uploaded images/videos/audio/files,
 * pasted large text >25k chars, Google Drive files, YouTube videos, sample media,
 * recorded audio, camera photos, Figma selections, proto messages) inside a single
 * root-scoped Angular service's writable signal (`Record<string, PromptMedia> | undefined`).
 *
 * This script discovers that service purely via un-minified structural invariants
 * (`promptText`, `totalTokenCount`, `mediaResolution`, `reset`) — with zero reliance on
 * Closure-minified property names — so it survives AI Studio frontend deploys.
 *
 * Exposes a `window.postMessage` RPC protocol for the isolated content script to:
 *   - inspect current attachments & preparing/error status
 *   - detach current attachments into an in-memory stash (clearing AI Studio's shelf)
 *   - restore a stash back into AI Studio (merge for Edit, replace for Flush)
 *   - discard stashes (Cancel / SPA navigation)
 *   - receive immediate notifications whenever the attachments signal changes
 */
(function initAiStudioPromptAttachmentsBridge() {
  if (window.__aistudioEnhancerAttachmentsBridgeInstalled) return;
  window.__aistudioEnhancerAttachmentsBridgeInstalled = true;

  var REQ_SOURCE = 'aistudio-enhancer-attachments-req';
  var RES_SOURCE = 'aistudio-enhancer-attachments-res';
  var EVT_SOURCE = 'aistudio-enhancer-attachments-evt';

  var KNOWN_KINDS = {
    IMAGE: true,
    VIDEO: true,
    YOUTUBE: true,
    AUDIO: true,
    FILE: true,
  };

  var hookedClasses = typeof WeakSet === 'function' ? new WeakSet() : null;
  var capturedService = null;
  var attachmentsSignal = null;
  var stashes = new Map();
  var stashSeq = 0;
  var notifyScheduled = false;

  function isWritableSignal(fn) {
    return (
      typeof fn === 'function' &&
      typeof fn.set === 'function' &&
      typeof fn.update === 'function' &&
      typeof fn.asReadonly === 'function'
    );
  }

  function isPromptAttachmentsService(inst) {
    return Boolean(
      inst &&
        typeof inst === 'object' &&
        typeof inst.reset === 'function' &&
        typeof inst.promptText === 'function' &&
        typeof inst.totalTokenCount === 'function' &&
        typeof inst.mediaResolution === 'function',
    );
  }

  function resolveAttachmentsSignal(svc) {
    if (!svc) return null;
    if (attachmentsSignal && isWritableSignal(attachmentsSignal)) {
      return attachmentsSignal;
    }

    var keys;
    try {
      keys = Object.keys(svc);
    } catch (_) {
      return null;
    }

    var candidates = [];
    for (var i = 0; i < keys.length; i++) {
      var val;
      try {
        val = svc[keys[i]];
      } catch (_) {
        continue;
      }
      if (!isWritableSignal(val)) continue;
      var cur;
      try {
        cur = val();
      } catch (_) {
        continue;
      }
      // On the prompt service, all other writable signals hold primitives:
      // promptText (string), tokenCount (number), flags (boolean).
      // The attachments map signal is the ONLY writable signal holding undefined or a plain object.
      if (cur === undefined || (typeof cur === 'object' && cur !== null && !Array.isArray(cur))) {
        candidates.push({ key: keys[i], sig: val, cur: cur });
      }
    }

    if (candidates.length === 0) return null;

    // Prefer a candidate whose current value already looks like a PromptMedia record,
    // otherwise take the first matching undefined/object signal.
    var chosen = candidates[0].sig;
    for (var j = 0; j < candidates.length; j++) {
      var c = candidates[j].cur;
      if (c && typeof c === 'object' && Object.keys(c).length > 0) {
        chosen = candidates[j].sig;
        break;
      }
    }

    attachmentsSignal = chosen;
    wrapSignalNotifications(attachmentsSignal);
    return attachmentsSignal;
  }

  function scheduleStateBroadcast() {
    if (notifyScheduled) return;
    notifyScheduled = true;
    setTimeout(function () {
      notifyScheduled = false;
      try {
        window.postMessage(
          {
            source: EVT_SOURCE,
            type: 'attachments-changed',
            state: buildStateSnapshot(),
          },
          window.location.origin,
        );
      } catch (_) {
        /* ignore postMessage failures */
      }
    }, 16);
  }

  function wrapSignalNotifications(sig) {
    if (!sig || sig.__aseNotifyingWrapped) return;
    sig.__aseNotifyingWrapped = true;

    var origSet = sig.set;
    var origUpdate = sig.update;

    sig.set = function () {
      var result = origSet.apply(this, arguments);
      scheduleStateBroadcast();
      return result;
    };

    sig.update = function () {
      var result = origUpdate.apply(this, arguments);
      scheduleStateBroadcast();
      return result;
    };
  }

  function captureService(inst) {
    capturedService = inst;
    resolveAttachmentsSignal(inst);
    scheduleStateBroadcast();
  }

  function hookInjectableClass(cls) {
    if (typeof cls !== 'function') return;
    if (hookedClasses && hookedClasses.has(cls)) return;
    if (!cls.prototype || typeof cls.prototype.reset !== 'function') return;

    var staticKeys;
    try {
      staticKeys = Object.keys(cls);
    } catch (_) {
      return;
    }

    for (var i = 0; i < staticKeys.length; i++) {
      var prov;
      try {
        prov = cls[staticKeys[i]];
      } catch (_) {
        continue;
      }
      if (
        prov &&
        typeof prov === 'object' &&
        prov.token === cls &&
        typeof prov.factory === 'function' &&
        !prov.factory.__aseWrapped
      ) {
        if (hookedClasses) hookedClasses.add(cls);
        (function (providerDef) {
          var origFactory = providerDef.factory;
          var wrappedFactory = function () {
            var instance = origFactory.apply(this, arguments);
            try {
              if (isPromptAttachmentsService(instance)) {
                captureService(instance);
              }
            } catch (_) {
              /* ignore */
            }
            return instance;
          };
          wrappedFactory.__aseWrapped = true;
          providerDef.factory = wrappedFactory;
        })(prov);
        break;
      }
    }
  }

  function scanNamespace(ns) {
    if (!ns || typeof ns !== 'object') return;
    var keys;
    try {
      keys = Object.keys(ns);
    } catch (_) {
      return;
    }
    for (var i = 0; i < keys.length; i++) {
      var val;
      try {
        val = ns[keys[i]];
      } catch (_) {
        continue;
      }
      if (typeof val === 'function') {
        hookInjectableClass(val);
      }
    }
  }

  function onMakerSuiteReady(cb) {
    var ns = window.default_MakerSuite;
    if (!ns || typeof ns !== 'object') {
      ns = {};
      window.default_MakerSuite = ns;
    }

    if (typeof ns._ModuleManager_initialize === 'function') {
      try {
        cb(ns);
      } catch (_) {
        /* ignore */
      }
      return;
    }

    var queue = window.__aseMakerSuiteReadyCallbacks;
    if (!Array.isArray(queue)) {
      queue = [];
      window.__aseMakerSuiteReadyCallbacks = queue;
      // Zero-overhead one-shot trap on `_ModuleManager_initialize`, which base-js
      // assigns synchronously right before Angular's microtask bootstrap runs.
      try {
        Object.defineProperty(ns, '_ModuleManager_initialize', {
          configurable: true,
          enumerable: true,
          get: function () {
            return undefined;
          },
          set: function (fn) {
            delete ns._ModuleManager_initialize;
            ns._ModuleManager_initialize = fn;
            var callbacks = queue.slice();
            queue.length = 0;
            for (var i = 0; i < callbacks.length; i++) {
              try {
                callbacks[i](ns);
              } catch (_) {
                /* ignore */
              }
            }
          },
        });
      } catch (_) {
        /* ignore if non-configurable */
      }
    }
    queue.push(cb);
  }

  function installMakerSuiteHook() {
    onMakerSuiteReady(function (ns) {
      scanNamespace(ns);
    });
  }

  function getActiveRecord() {
    var sig = resolveAttachmentsSignal(capturedService);
    if (!sig) return null;
    try {
      var val = sig();
      if (!val || typeof val !== 'object') return {};
      return val;
    } catch (_) {
      return null;
    }
  }

  function inferKindFromItem(item) {
    if (!item || typeof item !== 'object') return 'FILE';
    var vals = Object.values(item);
    for (var i = 0; i < vals.length; i++) {
      var v = vals[i];
      if (typeof v === 'string' && KNOWN_KINDS[v]) {
        return v;
      }
    }
    return 'FILE';
  }

  function findStringProp(obj, propNames) {
    if (!obj || typeof obj !== 'object') return '';
    for (var i = 0; i < propNames.length; i++) {
      var v = obj[propNames[i]];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    var vals = Object.values(obj);
    for (var j = 0; j < vals.length; j++) {
      var nested = vals[j];
      if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue;
      for (var k = 0; k < propNames.length; k++) {
        var nv = nested[propNames[k]];
        if (typeof nv === 'string' && nv.trim()) return nv.trim();
      }
    }
    return '';
  }

  function findImagePreviewUrlFromItem(item, kind) {
    if (!item || typeof item !== 'object') return '';

    if (kind === 'YOUTUBE') {
      var videoId = findStringProp(item, ['videoId']);
      if (videoId) return 'https://img.youtube.com/vi/' + encodeURIComponent(videoId) + '/mqdefault.jpg';
      return '';
    }

    // Drive thumbnailLink if available
    var thumbLink = findStringProp(item, ['thumbnailLink']);
    if (thumbLink) return thumbLink;

    if (kind === 'IMAGE') {
      var vals = Object.values(item);
      for (var i = 0; i < vals.length; i++) {
        var v = vals[i];
        if (typeof v === 'string' && (v.indexOf('data:image/') === 0 || v.indexOf('blob:') === 0)) {
          return v;
        }
        if (v && typeof v === 'object' && typeof v.url === 'string') {
          if (v.url.indexOf('data:image/') === 0 || v.url.indexOf('blob:') === 0) {
            return v.url;
          }
        }
      }
    }
    return '';
  }

  function isPastedTextItem(item, name, mimeType) {
    if (mimeType && mimeType.indexOf('text/') === 0 && /^Paste\b/i.test(name || '')) {
      return true;
    }
    if (!item || typeof item !== 'object') return false;
    var vals = Object.values(item);
    for (var i = 0; i < vals.length; i++) {
      if (typeof vals[i] === 'string' && vals[i].indexOf('data:text/') === 0) {
        return true;
      }
    }
    return false;
  }

  function readDomMediaMetadata() {
    var result = [];
    try {
      var cards = document.querySelectorAll('ms-prompt-box ms-prompt-media');
      for (var i = 0; i < cards.length; i++) {
        var card = cards[i];
        var nameEl = card.querySelector('.name');
        var imgEl = card.querySelector('.preview-container img');
        var videoEl = card.querySelector('.preview-container video');
        var tokenEl = card.querySelector('[data-test-id="token-count"]');
        var statusEl = card.querySelector('[data-test-id="status"]');
        var errorEl = card.querySelector('.token-status-error, .prompt-media-item-container.has-error');
        var iconEl = card.querySelector('.thumbnail-icon');

        var domKind = '';
        if (card.querySelector('ms-prompt-image')) domKind = 'IMAGE';
        else if (card.querySelector('ms-prompt-video')) domKind = 'VIDEO';
        else if (card.querySelector('ms-prompt-audio')) domKind = 'AUDIO';
        else if (card.querySelector('ms-prompt-file')) domKind = 'FILE';

        result.push({
          name: nameEl ? (nameEl.textContent || '').trim() : '',
          thumbnailUrl: imgEl && imgEl.getAttribute('src') ? imgEl.getAttribute('src') : '',
          hasVideoPreview: Boolean(videoEl && videoEl.getAttribute('src')),
          tokenText: tokenEl ? (tokenEl.textContent || '').trim() : '',
          hasStatusSpinner: Boolean(statusEl && !statusEl.classList.contains('token-status-error')),
          hasError: Boolean(errorEl),
          domKind: domKind,
          iconName: iconEl ? (iconEl.textContent || '').trim() : '',
        });
      }
    } catch (_) {
      /* ignore DOM read errors */
    }
    return result;
  }

  function summarizeEntries(rec) {
    var entries = Object.entries(rec || {}).filter(function (pair) {
      return Boolean(pair[1]);
    });
    var domCards = readDomMediaMetadata();
    var items = [];
    var hasPreparing = false;
    var hasError = false;

    for (var i = 0; i < entries.length; i++) {
      var id = entries[i][0];
      var item = entries[i][1];
      var dom = domCards.length === entries.length ? domCards[i] : null;

      var kind = inferKindFromItem(item);
      if (kind === 'FILE' && dom && dom.domKind && dom.domKind !== 'FILE') {
        kind = dom.domKind;
      }

      var status = typeof item.status === 'string' ? item.status : 'READY';
      var mimeType = findStringProp(item, ['mimeType']);
      var name =
        (dom && dom.name) ||
        findStringProp(item, ['name', 'displayName']) ||
        (kind === 'YOUTUBE'
          ? 'YouTube Video'
          : kind === 'AUDIO'
            ? 'Audio'
            : kind === 'VIDEO'
              ? 'Video'
              : kind === 'IMAGE'
                ? 'Image'
                : 'Attachment');

      var thumbnailUrl = (dom && dom.thumbnailUrl) || findImagePreviewUrlFromItem(item, kind);
      var tokenCount = typeof item.tokenCount === 'number' ? item.tokenCount : undefined;
      var duration = typeof item.duration === 'string' ? item.duration : undefined;
      var errorMessage = typeof item.errorMessage === 'string' ? item.errorMessage : undefined;

      var itemError = status === 'ERROR' || Boolean(dom && dom.hasError);
      var itemPreparing =
        status === 'PREPARING' ||
        status === 'CONVERTING' ||
        (kind === 'VIDEO' && Boolean(dom && dom.hasStatusSpinner));

      if (itemPreparing) hasPreparing = true;
      if (itemError) hasError = true;

      items.push({
        id: id,
        kind: kind,
        name: name,
        mimeType: mimeType || undefined,
        thumbnailUrl: thumbnailUrl || undefined,
        isPastedText: isPastedTextItem(item, name, mimeType),
        status: status,
        isPreparing: itemPreparing,
        hasError: itemError,
        errorMessage: errorMessage,
        tokenCount: tokenCount,
        tokenText: dom && dom.tokenText ? dom.tokenText : undefined,
        duration: duration,
      });
    }

    return {
      ready: Boolean(capturedService && resolveAttachmentsSignal(capturedService)),
      count: items.length,
      hasPreparing: hasPreparing,
      hasError: hasError,
      items: items,
    };
  }

  function buildStateSnapshot() {
    var rec = getActiveRecord();
    if (rec === null) {
      return {
        ready: false,
        count: 0,
        hasPreparing: false,
        hasError: false,
        items: [],
      };
    }
    return summarizeEntries(rec);
  }

  function handleRequest(msg) {
    var action = msg.action;
    var params = msg.params || {};

    if (action === 'get-state') {
      return buildStateSnapshot();
    }

    if (action === 'attach-text-file') {
      var fileName = String(params.name || 'Quote.txt');
      var fileContent = String(params.content || '');
      var mimeType = String(params.mimeType || 'text/plain');
      if (!fileContent) {
        return { ok: false, error: 'Empty file content' };
      }

      var file = new File([fileContent], fileName, { type: mimeType });
      var dt = new DataTransfer();
      dt.items.add(file);

      // Primary path: dispatch a page-realm paste event onto AI Studio's [msFileCopyPaste]
      // container so AI Studio processes it via its native paste pipeline (which sets `ud`
      // dataUrl, enabling both the Inline media button and native preview modal).
      var pasteTarget =
        document.querySelector('ms-prompt-box .prompt-box-container[msfilecopypaste]') ||
        document.querySelector('ms-prompt-box .prompt-box-container') ||
        document.querySelector('.prompt-box-container');

      if (pasteTarget) {
        try {
          var pasteEv = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt,
          });
          if (!pasteEv.clipboardData || !pasteEv.clipboardData.items || pasteEv.clipboardData.items.length === 0) {
            try {
              Object.defineProperty(pasteEv, 'clipboardData', {
                value: dt,
                configurable: true,
              });
            } catch (_) {
              /* ignore */
            }
          }
          pasteTarget.dispatchEvent(pasteEv);
          if (pasteEv.defaultPrevented) {
            return { ok: true, method: 'paste' };
          }
        } catch (_) {
          /* fall through to file input fallback */
        }
      }

      // Fallback path: native hidden file input inside ms-add-media-button
      var fileInput =
        document.querySelector('ms-prompt-box input[type="file"][data-test-upload-file-input]') ||
        document.querySelector('ms-prompt-box input[type="file"]');
      if (fileInput) {
        try {
          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, method: 'file-input' };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }

      return { ok: false, error: 'Could not find AI Studio prompt box paste target or file input' };
    }

    var sig = resolveAttachmentsSignal(capturedService);
    if (!sig) {
      return { ok: false, error: 'Prompt attachments service not captured yet' };
    }

    if (action === 'detach-current') {
      var cur = sig();
      var entries =
        cur && typeof cur === 'object'
          ? Object.entries(cur).filter(function (pair) {
              return Boolean(pair[1]);
            })
          : [];
      if (entries.length === 0) {
        return { ok: true, stashId: null, items: [] };
      }

      var summary = summarizeEntries(cur);
      var snapshot = {};
      for (var i = 0; i < entries.length; i++) {
        snapshot[entries[i][0]] = entries[i][1];
      }

      var stashId = 'att-' + Date.now() + '-' + ++stashSeq;
      stashes.set(stashId, snapshot);
      sig.set(undefined);
      return { ok: true, stashId: stashId, items: summary.items };
    }

    if (action === 'restore-stash') {
      var targetId = String(params.stashId || '');
      var snapshotToRestore = stashes.get(targetId);
      if (!snapshotToRestore) {
        return { ok: false, error: 'Stash not found: ' + targetId };
      }

      var mode = params.mode === 'replace' ? 'replace' : 'merge';
      var next;
      if (mode === 'merge') {
        var existing = sig();
        next = Object.assign({}, snapshotToRestore, existing && typeof existing === 'object' ? existing : {});
      } else {
        next = Object.assign({}, snapshotToRestore);
      }

      sig.set(next);
      if (!params.keepStash) {
        stashes.delete(targetId);
      }
      return { ok: true, count: Object.keys(snapshotToRestore).length };
    }

    if (action === 'discard-stash') {
      var dropId = String(params.stashId || '');
      stashes.delete(dropId);
      return { ok: true };
    }

    if (action === 'clear-all-stashes') {
      stashes.clear();
      return { ok: true };
    }

    if (action === 'clear-current') {
      sig.set(undefined);
      return { ok: true };
    }

    if (action === 'get-stash-count') {
      return { ok: true, stashCount: stashes.size };
    }

    return { ok: false, error: 'Unknown action: ' + action };
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window) return;
    var data = ev.data;
    if (!data || data.source !== REQ_SOURCE || !data.reqId) return;

    var response;
    try {
      response = handleRequest(data);
    } catch (err) {
      response = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    try {
      window.postMessage(
        {
          source: RES_SOURCE,
          reqId: data.reqId,
          result: response,
        },
        window.location.origin,
      );
    } catch (_) {
      /* ignore postMessage failures */
    }
  });

  installMakerSuiteHook();

  // Fallback scans in case base-js initializes differently
  document.addEventListener(
    'load',
    function (ev) {
      if (ev.target && ev.target.tagName === 'SCRIPT' && !capturedService && window.default_MakerSuite) {
        scanNamespace(window.default_MakerSuite);
      }
    },
    true,
  );

  document.addEventListener('DOMContentLoaded', function () {
    if (!capturedService && window.default_MakerSuite) {
      scanNamespace(window.default_MakerSuite);
    }
  });
})();
