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
      // Shared DI hook diagnostics (all matchers), surfaced in the extension's Diagnostics report.
      angularHooks: window.__aseAngularHooks ? window.__aseAngularHooks.status() : null,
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

  /**
   * Find the service through the shared Angular DI hooks (`angular-di-hooks.js`). Only the signature
   * below is specific to the inline preference-vote service.
   */
  function installServiceHook() {
    var hooks = window.__aseAngularHooks;
    if (!hooks) return;
    hooks.register({
      name: 'inline-preference-vote',
      matchClass: isInlinePreferenceServiceClass,
      matchInstance: function (inst) {
        return findSeenPromptsSet(inst) !== null;
      },
      onInstance: captureServiceInstance,
    });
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

  installServiceHook();
})();
