/**
 * MAIN-world blocker for Google AI Studio's inline A/B preference tests (`document_start`).
 *
 * Before sending `MakerSuiteService/GenerateContent`, Google AI Studio asks its root
 * Inline Preference Vote singleton (`_.BZ` in the prompts lazy module) whether the current
 * turn is eligible for an A/B preference test. Eligibility checks a `Set` of chat/prompt IDs
 * where a vote has already occurred (`!this.la.has(chatId)`). If eligible, the frontend sets
 * boolean field `11 = true` on `GenerateContentRequest`, opting into random dual-model A/B
 * responses (`<ms-inline-preference-vote>`).
 *
 * This script discovers that singleton via un-minified structural invariants (`"NEITHER"`,
 * two arm objects with `.citations` + `.eventId` signals, and its `Set`) — with zero reliance
 * on Closure-minified identifiers and zero XHR/fetch body mutation. When enabled, wrapping
 * `seenPromptsSet.has()` to return `true` makes AI Studio natively omit field 11 on every
 * `GenerateContent` request, completely preventing A/B dual-model generation and latency
 * masking delays. Toggleable live via `window.postMessage` without page reload.
 */
(function initAiStudioAbTestBlocker() {
  if (window.__aistudioEnhancerAbTestBlockerInstalled) return;
  window.__aistudioEnhancerAbTestBlockerInstalled = true;

  var REQ_SOURCE = 'aistudio-enhancer-ab-blocker-req';
  var RES_SOURCE = 'aistudio-enhancer-ab-blocker-res';
  var EVT_SOURCE = 'aistudio-enhancer-ab-blocker-evt';
  var UI_STORE_KEY = 'aistudio-enhancer-ui-store';

  var DEFINE_INJECTABLE_RE =
    /token\s*:\s*\w+\.token[\s\S]*?factory\s*:\s*\w+\.factory[\s\S]*?value\s*:\s*(?:void 0|undefined)/;

  var hookedClasses = typeof WeakSet === 'function' ? new WeakSet() : null;
  var blockEnabled = readInitialEnabled();
  var hookedSet = null;
  var interceptedCalls = 0;

  function readInitialEnabled() {
    try {
      var raw = window.localStorage.getItem(UI_STORE_KEY);
      if (!raw) return true;
      var parsed = JSON.parse(raw);
      var val = parsed && parsed.state && parsed.state.blockAbTestsEnabled;
      return typeof val === 'boolean' ? val : true;
    } catch (_) {
      return true;
    }
  }

  function broadcastStatus() {
    try {
      window.postMessage(
        {
          source: EVT_SOURCE,
          type: 'status',
          status: getStatus(),
        },
        window.location.origin,
      );
    } catch (_) {
      /* ignore postMessage failures */
    }
  }

  function getStatus() {
    return {
      hooked: Boolean(hookedSet),
      enabled: blockEnabled,
      interceptedCalls: interceptedCalls,
    };
  }

  function isInlinePreferenceServiceClass(cls) {
    if (typeof cls !== 'function') return false;
    try {
      var src = Function.prototype.toString.call(cls);
      return (
        src.indexOf('"NEITHER"') !== -1 &&
        src.indexOf('citations:') !== -1 &&
        src.indexOf('eventId:') !== -1
      );
    } catch (_) {
      return false;
    }
  }

  function findSeenPromptsSet(inst) {
    if (!inst || typeof inst !== 'object') return null;
    var vals;
    try {
      vals = Object.values(inst);
    } catch (_) {
      return null;
    }

    var hasNeither = false;
    var armCount = 0;
    var seenSet = null;

    for (var i = 0; i < vals.length; i++) {
      var v = vals[i];
      if (v === 'NEITHER') {
        hasNeither = true;
      } else if (v instanceof Set) {
        seenSet = v;
      } else if (
        v &&
        typeof v === 'object' &&
        typeof v.citations === 'function' &&
        typeof v.eventId === 'function'
      ) {
        armCount++;
      }
    }

    return hasNeither && armCount >= 2 && seenSet ? seenSet : null;
  }

  function captureServiceInstance(inst) {
    var seenSet = findSeenPromptsSet(inst);
    if (!seenSet) return false;
    if (seenSet.__aseAbBlockerWrapped) {
      hookedSet = seenSet;
      return true;
    }

    var origHas = seenSet.has.bind(seenSet);
    seenSet.has = function (key) {
      if (blockEnabled) {
        interceptedCalls++;
        return true;
      }
      return origHas(key);
    };
    seenSet.__aseAbBlockerWrapped = true;
    hookedSet = seenSet;
    broadcastStatus();
    return true;
  }

  function wrapFactory(factoryFn) {
    if (typeof factoryFn !== 'function' || factoryFn.__aseAbWrapped) return factoryFn;
    var wrapped = function () {
      var instance = factoryFn.apply(this, arguments);
      try {
        captureServiceInstance(instance);
      } catch (_) {
        /* ignore */
      }
      return instance;
    };
    wrapped.__aseAbWrapped = true;
    return wrapped;
  }

  function hookInjectableClassIfMatching(cls) {
    if (!isInlinePreferenceServiceClass(cls)) return;
    if (hookedClasses && hookedClasses.has(cls)) return;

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
      if (prov && typeof prov === 'object' && prov.token === cls && typeof prov.factory === 'function') {
        if (hookedClasses) hookedClasses.add(cls);
        prov.factory = wrapFactory(prov.factory);
        break;
      }
    }
  }

  function hookDefineInjectable(ns) {
    if (!ns || typeof ns !== 'object') return;
    var keys;
    try {
      keys = Object.keys(ns);
    } catch (_) {
      return;
    }

    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var val;
      try {
        val = ns[k];
      } catch (_) {
        continue;
      }
      if (typeof val !== 'function') continue;

      // Also check if the target class is already present in base-js
      if (!hookedSet && isInlinePreferenceServiceClass(val)) {
        hookInjectableClassIfMatching(val);
      }

      if (val.__aseDefineInjectableWrapped || val.length !== 1) continue;

      var src;
      try {
        src = Function.prototype.toString.call(val);
      } catch (_) {
        continue;
      }
      if (!DEFINE_INJECTABLE_RE.test(src)) continue;

      (function (propName, origFn) {
        var wrappedDefine = function (def) {
          var result = origFn.apply(this, arguments);
          try {
            if (
              result &&
              typeof result === 'object' &&
              typeof result.factory === 'function' &&
              isInlinePreferenceServiceClass(result.token)
            ) {
              result.factory = wrapFactory(result.factory);
            }
          } catch (_) {
            /* ignore */
          }
          return result;
        };
        wrappedDefine.__aseDefineInjectableWrapped = true;
        try {
          ns[propName] = wrappedDefine;
        } catch (_) {
          /* ignore */
        }
      })(k, val);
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
        /* ignore */
      }
    }
    queue.push(cb);
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window) return;
    var data = ev.data;
    if (!data || data.source !== REQ_SOURCE) return;

    if (data.action === 'set-enabled') {
      blockEnabled = Boolean(data.enabled);
    }

    if (data.reqId) {
      try {
        window.postMessage(
          {
            source: RES_SOURCE,
            reqId: data.reqId,
            result: getStatus(),
          },
          window.location.origin,
        );
      } catch (_) {
        /* ignore */
      }
    }
  });

  onMakerSuiteReady(function (ns) {
    hookDefineInjectable(ns);
  });

  document.addEventListener(
    'load',
    function (ev) {
      if (ev.target && ev.target.tagName === 'SCRIPT' && !hookedSet && window.default_MakerSuite) {
        hookDefineInjectable(window.default_MakerSuite);
      }
    },
    true,
  );
})();
