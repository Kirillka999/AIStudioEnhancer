/**
 * Passive read-only GenerateContent response tap (MAIN world, document_start).
 *
 * Observes Google AI Studio GenerateContent responses without modifying any
 * request headers, request body, or response stream, and posts the raw text
 * response to the isolated content script so MCP tool calls can execute in the
 * background even when AI Studio's virtual scroll leaves off-screen chat turns
 * unmounted in the DOM.
 */
(function initAiStudioResponseTap() {
  if (window.__aistudioEnhancerResponseTapInstalled) return;
  window.__aistudioEnhancerResponseTapInstalled = true;

  var SOURCE = 'aistudio-enhancer-response-tap';
  var MATCH_RE = /GenerateContent/i;
  var xhrUrls = new WeakMap();

  function postBody(url, body) {
    if (!body || typeof body !== 'string') return;
    try {
      window.postMessage(
        {
          source: SOURCE,
          type: 'generate-content-complete',
          url: String(url || ''),
          body: body,
          ts: Date.now(),
        },
        window.location.origin,
      );
    } catch (_) {
      /* ignore postMessage failures */
    }
  }

  // 1. Passive XMLHttpRequest observer (MakerSuiteService gRPC-web / XhrIo)
  var origOpen = XMLHttpRequest.prototype.open;
  var origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      xhrUrls.set(this, typeof url === 'string' ? url : String(url || ''));
    } catch (_) {
      /* ignore */
    }
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    try {
      var url = xhrUrls.get(this);
      if (url && MATCH_RE.test(url)) {
        this.addEventListener('load', function () {
          try {
            if (this.responseType === '' || this.responseType === 'text') {
              postBody(url, this.responseText);
            }
          } catch (_) {
            /* ignore */
          }
        });
      }
    } catch (_) {
      /* ignore */
    }
    return origSend.apply(this, arguments);
  };

  // 2. Passive fetch observer (fallback if AI Studio switches GenerateContent to fetch)
  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      var url = '';
      try {
        url = typeof input === 'string' ? input : input && typeof input.url === 'string' ? input.url : '';
      } catch (_) {
        /* ignore */
      }
      var promise = origFetch.apply(this, arguments);
      if (url && MATCH_RE.test(url) && promise && typeof promise.then === 'function') {
        promise.then(
          function (res) {
            try {
              if (res && typeof res.clone === 'function') {
                res
                  .clone()
                  .text()
                  .then(
                    function (text) {
                      postBody(url, text);
                    },
                    function () {},
                  );
              }
            } catch (_) {
              /* ignore */
            }
          },
          function () {},
        );
      }
      return promise;
    };
  }
})();
