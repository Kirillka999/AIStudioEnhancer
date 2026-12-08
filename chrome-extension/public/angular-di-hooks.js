/**
 * Shared MAIN-world helper (`document_start`, loaded before the other MAIN-world scripts) for finding
 * Google AI Studio's Angular services WITHOUT relying on Closure-minified names.
 *
 * How AI Studio ships code: base-js populates the `window.default_MakerSuite` namespace, then lazily
 * loaded modules add more to it. Every Angular injectable class carries a static provider definition
 * `{ token: Class, factory: fn, ... }`, created through a `defineInjectable(def)`-style helper.
 *
 * A consumer registers a matcher:
 *   window.__aseAngularHooks.register({
 *     name: 'prompt-attachments',
 *     matchClass: cls => boolean,       // cheap structural test on the class (prototype members, source text)
 *     matchInstance: inst => boolean,   // structural test on the constructed instance
 *     onInstance: inst => void,         // called for every matching instance Angular creates
 *   });
 *
 * For every class that passes `matchClass` the provider's `factory` is wrapped, so `onInstance` runs the
 * moment Angular constructs the service. Classes already in the namespace are scanned when base-js is
 * ready; classes from lazily loaded modules are caught by wrapping the `defineInjectable` helper.
 *
 * When AI Studio changes how services look, only the consumers' `matchClass` / `matchInstance` should
 * need updating. `window.__aseAngularHooks.status()` reports per matcher what was wrapped and found.
 */
(function initAseAngularHooks() {
  if (window.__aseAngularHooks) return;

  /** `defineInjectable(def)` compiled by Closure: returns an object with token, factory and `value: void 0`. */
  var DEFINE_INJECTABLE_RE =
    /token\s*:\s*\w+\.token[\s\S]*?factory\s*:\s*\w+\.factory[\s\S]*?value\s*:\s*(?:void 0|undefined)/;

  var matchers = [];
  var wrappedProviders = typeof WeakSet === 'function' ? new WeakSet() : null;
  var scannedClasses = typeof WeakSet === 'function' ? new WeakSet() : null;
  var readyCallbacks = [];
  var namespaceReady = false;
  var defineInjectableHooked = false;

  function safe(fn, fallback) {
    try {
      return fn();
    } catch (_) {
      return fallback;
    }
  }

  function matchersForClass(cls) {
    var out = [];
    for (var i = 0; i < matchers.length; i++) {
      var m = matchers[i];
      if (safe(function () { return m.matchClass(cls); }, false)) out.push(m);
    }
    return out;
  }

  function wrapProviderFactory(provider, classMatchers) {
    if (!provider || typeof provider.factory !== 'function') return;
    if (wrappedProviders && wrappedProviders.has(provider)) return;
    if (provider.factory.__aseWrapped) return;
    if (wrappedProviders) wrappedProviders.add(provider);

    var origFactory = provider.factory;
    var wrapped = function () {
      var instance = origFactory.apply(this, arguments);
      for (var i = 0; i < classMatchers.length; i++) {
        var m = classMatchers[i];
        if (safe(function () { return m.matchInstance(instance); }, false)) {
          m.instances++;
          safe(function () { m.onInstance(instance); });
        }
      }
      return instance;
    };
    wrapped.__aseWrapped = true;
    provider.factory = wrapped;
    for (var j = 0; j < classMatchers.length; j++) classMatchers[j].wrappedClasses++;
  }

  /** The static `{ token: cls, factory }` provider definition of an injectable class, if any. */
  function findProvider(cls) {
    var keys = safe(function () { return Object.keys(cls); }, []);
    for (var i = 0; i < keys.length; i++) {
      var prov = safe(function () { return cls[keys[i]]; }, null);
      if (prov && typeof prov === 'object' && prov.token === cls && typeof prov.factory === 'function') return prov;
    }
    return null;
  }

  function hookClass(cls) {
    if (typeof cls !== 'function') return;
    // Each class is tested once (until a new matcher registers): rescans run on every script load.
    if (scannedClasses && scannedClasses.has(cls)) return;
    if (scannedClasses) scannedClasses.add(cls);
    var classMatchers = matchersForClass(cls);
    if (classMatchers.length === 0) return;
    var prov = findProvider(cls);
    if (prov) wrapProviderFactory(prov, classMatchers);
    else if (scannedClasses) scannedClasses.delete(cls); // provider not attached yet: retry on the next scan
  }

  function isDefineInjectable(fn) {
    if (fn.__aseDefineInjectableWrapped || fn.length !== 1) return false;
    var src = safe(function () { return Function.prototype.toString.call(fn); }, '');
    return DEFINE_INJECTABLE_RE.test(src);
  }

  /** Classes from lazily loaded modules: wrap provider factories as their definitions are created. */
  function hookDefineInjectable(ns, key, fn) {
    var wrappedDefine = function () {
      var result = fn.apply(this, arguments);
      if (result && typeof result === 'object' && typeof result.factory === 'function') {
        var classMatchers = matchersForClass(result.token);
        if (classMatchers.length > 0) wrapProviderFactory(result, classMatchers);
      }
      return result;
    };
    wrappedDefine.__aseDefineInjectableWrapped = true;
    safe(function () {
      ns[key] = wrappedDefine;
      defineInjectableHooked = true;
    });
  }

  function scanNamespace(ns) {
    if (!ns || typeof ns !== 'object' || matchers.length === 0) return;
    var keys = safe(function () { return Object.keys(ns); }, []);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var val = safe(function () { return ns[key]; }, null);
      if (typeof val !== 'function') continue;
      hookClass(val);
      if (isDefineInjectable(val)) hookDefineInjectable(ns, key, val);
    }
  }

  /**
   * base-js assigns `default_MakerSuite._ModuleManager_initialize` synchronously right before Angular's
   * bootstrap microtask: a one-shot setter trap there runs our scan before any service is constructed.
   */
  function onMakerSuiteReady(cb) {
    var ns = window.default_MakerSuite;
    if (!ns || typeof ns !== 'object') {
      ns = {};
      window.default_MakerSuite = ns;
    }
    if (typeof ns._ModuleManager_initialize === 'function') {
      namespaceReady = true;
      safe(function () { cb(ns); });
      return;
    }
    readyCallbacks.push(cb);
    if (readyCallbacks.length > 1) return;
    safe(function () {
      Object.defineProperty(ns, '_ModuleManager_initialize', {
        configurable: true,
        enumerable: true,
        get: function () {
          return undefined;
        },
        set: function (fn) {
          delete ns._ModuleManager_initialize;
          ns._ModuleManager_initialize = fn;
          namespaceReady = true;
          var callbacks = readyCallbacks.slice();
          readyCallbacks.length = 0;
          for (var i = 0; i < callbacks.length; i++) {
            (function (c) {
              safe(function () { c(ns); });
            })(callbacks[i]);
          }
        },
      });
    });
  }

  function rescan() {
    if (window.default_MakerSuite) scanNamespace(window.default_MakerSuite);
  }

  function register(def) {
    var matcher = {
      name: String(def.name),
      matchClass: def.matchClass,
      matchInstance: def.matchInstance,
      onInstance: def.onInstance,
      wrappedClasses: 0,
      instances: 0,
    };
    matchers.push(matcher);
    // A class already scanned for other matchers must be re-examined for this one.
    if (scannedClasses) scannedClasses = new WeakSet();
    if (namespaceReady) rescan();
  }

  function status() {
    var out = { namespaceReady: namespaceReady, defineInjectableHooked: defineInjectableHooked, matchers: {} };
    for (var i = 0; i < matchers.length; i++) {
      out.matchers[matchers[i].name] = {
        wrappedClasses: matchers[i].wrappedClasses,
        instances: matchers[i].instances,
      };
    }
    return out;
  }

  window.__aseAngularHooks = { register: register, rescan: rescan, status: status };

  onMakerSuiteReady(scanNamespace);

  // Fallback scans in case base-js initializes differently or modules load before the trap fires.
  document.addEventListener(
    'load',
    function (ev) {
      if (ev.target && ev.target.tagName === 'SCRIPT') rescan();
    },
    true,
  );
  document.addEventListener('DOMContentLoaded', rescan);
})();
