/* eslint-disable */
/**
 * voice · 远程加载器 v1.0.0
 *
 * 和相册的加载器同一套做法（那份踩过的坑这里直接继承）：
 * 1. 多个更新源并行读 version.json，按「版本号最高、同版本取 builtAt 最新」选，不被旧镜像降级；
 * 2. 下载 bundle 时所有镜像并行校验 buildHash，谁先给出正确字节就用谁；
 * 3. 本地缓存上一份 bundle，断网 / 源全挂时先用缓存启动；
 * 4. 手动入口：STBaiBaiVoiceLoader.check() / forceUpdate()。
 *
 * 仓库地址在下面三行，换仓库只改这里。
 */
(function () {
  'use strict';

  var OWNER = 'cone97218-alt';
  var REPO = 'voice';
  var BRANCH = 'main';
  var BUNDLE_PATH = 'dist/st-baibai-voice.js';
  var VERSION_PATH = 'dist/version.json';
  var DB_NAME = 'st-baibai-voice-loader';
  var STORE = 'cache';
  var KEY_CODE = 'bundle_code';
  var KEY_HASH = 'bundle_hash';
  var KEY_VERSION = 'bundle_version';
  var LOADER_VERSION = '1.0.0';

  var host = window.parent && window.parent !== window ? window.parent : window;
  var state = { busy: false, last: null };

  function log() {
    try {
      console.log.apply(console, ['[voice loader]'].concat([].slice.call(arguments)));
    } catch (e) {}
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error('timeout'));
      }, ms);
      Promise.resolve(promise).then(
        function (value) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        },
        function (error) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  function fetchText(url, ms) {
    return withTimeout(
      fetch(url, { cache: 'no-store', credentials: 'omit' }).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      }),
      ms || 8000,
    );
  }

  function firstFulfilled(promises) {
    return new Promise(function (resolve, reject) {
      var pending = promises.length;
      var errors = [];
      if (!pending) return reject(new Error('empty'));
      promises.forEach(function (promise, index) {
        Promise.resolve(promise).then(resolve, function (error) {
          errors[index] = error;
          if (--pending === 0) reject(errors[0] || new Error('all failed'));
        });
      });
    });
  }

  function delay(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function compareVersion(a, b) {
    var pa = String(a || '0').split('.').map(function (part) { return parseInt(part, 10) || 0; });
    var pb = String(b || '0').split('.').map(function (part) { return parseInt(part, 10) || 0; });
    for (var i = 0; i < Math.max(pa.length, pb.length); i += 1) {
      var diff = (pa[i] || 0) - (pb[i] || 0);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    }
    return 0;
  }

  function builtAtOf(manifest) {
    var value = manifest && manifest.builtAt ? Date.parse(manifest.builtAt) : 0;
    return Number.isFinite(value) ? value : 0;
  }

  function buildHashOf(code) {
    var match = /ST-BaiBai-Voice Bundle[^|]*\|\s*build\s+([0-9a-f]{6,40})/i.exec(String(code || '').slice(0, 360));
    return match ? match[1].toLowerCase() : '';
  }

  function versionOf(code) {
    var head = String(code || '').slice(0, 360);
    var match = /ST-BaiBai-Voice Bundle[^|]*\|\s*build\s+[0-9a-f]{6,40}\s*\|\s*v([0-9.]+)/i.exec(head);
    return match ? match[1] : '';
  }

  function openDb() {
    return new Promise(function (resolve) {
      try {
        var req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = function () {
          if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { resolve(null); };
        req.onblocked = function () { resolve(null); };
      } catch (e) {
        resolve(null);
      }
    });
  }

  function dbGet(key) {
    return openDb().then(function (db) {
      return new Promise(function (resolve) {
        if (!db) return resolve(null);
        try {
          var req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
          req.onsuccess = function () { resolve(req.result == null ? null : req.result); };
          req.onerror = function () { resolve(null); };
        } catch (e) {
          resolve(null);
        }
      });
    });
  }

  function dbSet(key, value) {
    return openDb().then(function (db) {
      return new Promise(function (resolve) {
        if (!db) return resolve(false);
        try {
          var tx = db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).put(value, key);
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { resolve(false); };
        } catch (e) {
          resolve(false);
        }
      });
    });
  }

  function baseUrl(base, path, ref) {
    var raw = 'https://raw.githubusercontent.com/' + OWNER + '/' + REPO + '/' + ref + '/' + path;
    if (base === 'raw') return raw;
    if (base === 'githack') return 'https://raw.githack.com/' + OWNER + '/' + REPO + '/' + ref + '/' + path;
    if (base === 'statically') return 'https://cdn.statically.io/gh/' + OWNER + '/' + REPO + '/' + ref + '/' + path;
    if (base === 'ghfast') return 'https://ghfast.top/' + raw;
    if (base === 'ghproxy') return 'https://gh-proxy.com/' + raw;
    return 'https://' + base + '.jsdelivr.net/gh/' + OWNER + '/' + REPO + '@' + ref + '/' + path;
  }

  var JSD = ['fastly', 'gcore', 'testingcf', 'cdn'];
  var MIRRORS = ['raw', 'githack', 'statically', 'ghfast', 'ghproxy'];

  function urlsFor(path, refs) {
    var urls = [];
    var seen = {};
    refs.filter(Boolean).forEach(function (ref) {
      if (seen[ref]) return;
      seen[ref] = true;
      JSD.concat(MIRRORS).forEach(function (base) {
        urls.push(baseUrl(base, path, ref) + '?t=' + Date.now());
      });
    });
    return urls;
  }

  function parseManifest(text) {
    var value = JSON.parse(text);
    if (!value || typeof value.buildHash !== 'string' || !value.buildHash) throw new Error('version.json 缺少 buildHash');
    value.buildHash = value.buildHash.toLowerCase();
    return value;
  }

  function pickBest(manifests) {
    var best = null;
    manifests.forEach(function (item) {
      if (!item) return;
      if (!best) { best = item; return; }
      var cmp = compareVersion(item.version, best.version);
      if (cmp > 0 || (cmp === 0 && builtAtOf(item) > builtAtOf(best))) best = item;
    });
    return best;
  }

  /** 并行问所有镜像的 version.json，3.5 秒窗口内回来的按版本号选最高。 */
  async function fetchBestManifest(refs) {
    var results = [];
    var jobs = [];
    refs.filter(Boolean).forEach(function (ref) {
      urlsFor(VERSION_PATH, [ref]).forEach(function (url) {
        jobs.push(
          fetchText(url, 5000)
            .then(function (text) {
              var manifest = parseManifest(text);
              manifest._ref = ref;
              results.push(manifest);
            })
            .catch(function () {}),
        );
      });
    });
    await Promise.race([Promise.all(jobs), delay(3500)]);
    return pickBest(results);
  }

  async function fetchBundle(refs, expectHash) {
    function attempt() {
      return firstFulfilled(
        urlsFor(BUNDLE_PATH, refs).map(function (url) {
          return fetchText(url, 8000).then(function (code) {
            if (!code || code.length < 1000 || buildHashOf(code) !== expectHash) throw new Error('hash mismatch');
            return code;
          });
        }),
      );
    }
    try {
      return await attempt();
    } catch (firstError) {
      // jsDelivr 的 @main 可能被边缘节点缓存 12 小时；催一次再试。
      try {
        await fetchText('https://purge.jsdelivr.net/gh/' + OWNER + '/' + REPO + '@' + BRANCH + '/' + BUNDLE_PATH, 4000);
      } catch (e) {}
      return attempt();
    }
  }

  function currentHash() {
    try { return String((host.STBaiBaiVoice && host.STBaiBaiVoice.build) || '').toLowerCase(); } catch (e) { return ''; }
  }

  function currentVersion() {
    try { return String((host.STBaiBaiVoice && host.STBaiBaiVoice.version) || ''); } catch (e) { return ''; }
  }

  function run(code, expectHash) {
    new Function(code)();
    var api = host.STBaiBaiVoice;
    if (!api) throw new Error('bundle 执行后没有注册接口');
    if (expectHash && String(api.build || '').toLowerCase() !== expectHash) throw new Error('bundle 执行后 build 不一致');
    return api;
  }

  async function check(manual, force) {
    if (state.busy) return { checked: false, updated: false, message: '正在检查…' };
    state.busy = true;
    var localVersion = currentVersion();
    var localHash = currentHash();
    try {
      var best = await fetchBestManifest([BRANCH]);
      if (!best) throw new Error('所有更新源都没拿到 version.json');
      var remoteVersion = String(best.version || '');
      var remoteHash = String(best.buildHash || '').toLowerCase();
      if (!remoteVersion) throw new Error('version.json 缺少 version');
      if (localVersion && compareVersion(remoteVersion, localVersion) < 0) {
        var oldMessage = '远端较旧（v' + remoteVersion + '），已忽略';
        if (manual) notify('info', oldMessage);
        return finish({ checked: true, updated: false, message: oldMessage, build: localHash });
      }
      if (!force && remoteHash && remoteHash === localHash) {
        var latestMessage = '已是最新 v' + (localVersion || remoteVersion);
        if (manual) notify('info', latestMessage);
        return finish({ checked: true, updated: false, message: latestMessage, version: localVersion || remoteVersion, build: localHash });
      }
      var code = await fetchBundle([best._ref, BRANCH], remoteHash);
      run(code, remoteHash);
      await dbSet(KEY_CODE, code);
      await dbSet(KEY_HASH, remoteHash);
      await dbSet(KEY_VERSION, remoteVersion);
      var message = 'voice 已更新到 v' + remoteVersion;
      if (manual || localVersion) notify('success', message);
      return finish({ checked: true, updated: true, message: message, version: remoteVersion, build: remoteHash });
    } catch (error) {
      var reason = error && error.message ? error.message : String(error);
      var failMessage = 'voice 更新失败：' + reason + '（当前 v' + (localVersion || '未知') + '）';
      if (manual) notify('warning', failMessage);
      log('check failed', reason);
      return finish({ checked: true, updated: false, message: failMessage, build: localHash });
    } finally {
      state.busy = false;
    }
  }

  function finish(result) {
    state.last = result;
    return result;
  }

  function notify(kind, message) {
    try {
      if (host.toastr && typeof host.toastr[kind] === 'function') {
        host.toastr[kind](message);
        return;
      }
    } catch (e) {}
    log(message);
  }

  async function boot() {
    var cached = await dbGet(KEY_CODE);
    var cachedHash = buildHashOf(cached);
    if (cached && cachedHash && currentHash() !== cachedHash) {
      try {
        run(cached, cachedHash);
      } catch (e) {
        log('cached bundle failed', e);
      }
    }
    setTimeout(function () {
      check(false, false);
    }, cached ? 2500 : 400);
  }

  host.STBaiBaiVoiceLoader = {
    version: LOADER_VERSION,
    check: function () { return check(true, false); },
    forceUpdate: function () { return check(true, true); },
    last: function () { return state.last; },
    boot: boot,
  };

  boot();
})();
