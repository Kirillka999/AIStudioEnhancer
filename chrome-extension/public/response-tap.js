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
  /** Only the path counts: AI Studio's error reports quote the failed URL in their query. */
  var MATCH_RE = /^[^?#]*GenerateContent(?:[?#]|$)/i;
  var xhrUrls = new WeakMap();

  var nextRequestId = 1;

  /** Identifies one request in all its messages. `startedAt` tells which prompt it answers. */
  function createRequest(url) {
    return { id: nextRequestId++, url: String(url || ''), startedAt: Date.now() };
  }

  /** 'generate-content-start' / 'generate-content-end': every start is followed by exactly one end. */
  function postLifecycle(type, request) {
    try {
      window.postMessage(
        { source: SOURCE, type: type, id: request.id, startedAt: request.startedAt },
        window.location.origin,
      );
    } catch (_) {
      /* ignore postMessage failures */
    }
  }

  /** `httpStatus` tells how a request failed whose body has no error code. */
  function postBody(request, body, httpStatus) {
    if (typeof body !== 'string') return;
    try {
      window.postMessage(
        {
          source: SOURCE,
          type: 'generate-content-complete',
          url: request.url,
          startedAt: request.startedAt,
          body: body,
          httpStatus: httpStatus,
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
    var request = null;
    try {
      var url = xhrUrls.get(this);
      if (url && MATCH_RE.test(url)) {
        var current = createRequest(url);
        // Every request ends in readyState 4, also a failed or aborted one (without a status). Capturing, to run
        // before AI Studio's own listener: that one calls abort(), which resets the status.
        this.addEventListener(
          'readystatechange',
          function () {
            if (this.readyState !== 4) return;
            try {
              if (this.status && (this.responseType === '' || this.responseType === 'text')) {
                postBody(current, this.responseText, this.status);
              }
            } catch (_) {
              /* ignore */
            }
            postLifecycle('generate-content-end', current);
          },
          true,
        );
        request = current;
        postLifecycle('generate-content-start', current);
      }
    } catch (_) {
      /* ignore */
    }
    try {
      return origSend.apply(this, arguments);
    } catch (err) {
      if (request) postLifecycle('generate-content-end', request); // never sent
      throw err;
    }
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
        var request = createRequest(url);
        postLifecycle('generate-content-start', request);
        var end = function () {
          postLifecycle('generate-content-end', request);
        };
        promise.then(
          function (res) {
            try {
              if (res && typeof res.clone === 'function') {
                res
                  .clone()
                  .text()
                  .then(
                    function (text) {
                      postBody(request, text, res.status);
                      end();
                    },
                    end,
                  );
              } else {
                end();
              }
            } catch (_) {
              end();
            }
          },
          end,
        );
      }
      return promise;
    };
  }
})();
