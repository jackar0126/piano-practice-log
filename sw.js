/**
 * 练琴记录 V1 - PWA 离线缓存 Service Worker
 *
 * 采用「联网时 Network-First 自动同步最新 HTML/CSS/JS + 断网时无缝回退本地预缓存」策略：
 * 既避免开发和升级期间旧 CSS 缓存导致新按钮变成原生灰框，又保证手机在主屏幕离线打开时 100% 秒开可用。
 */

const CACHE_NAME = 'piano-practice-v1-cache-20261217-r4';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './styles.css?v=4',
  './manifest.webmanifest',
  './vendor/vue.esm-browser.prod.js',
  './src/models.js',
  './src/db.js',
  './src/timerEngine.js',
  './src/exporter.js',
  './src/pieceMatcher.js',
  './src/app.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((oldKey) => caches.delete(oldKey))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 页面导航：优先取最新网络响应并刷新缓存，离线时回退缓存 index.html
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((networkResp) => {
          if (networkResp && networkResp.status === 200) {
            const copy = networkResp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy));
          }
          return networkResp;
        })
        .catch(() =>
          caches.match(req).then((r) => r || caches.match('./index.html'))
        )
    );
    return;
  }

  // 同源静态资源：优先取网络最新样式/脚本并同步缓存，断网离线时立即返回本地缓存（忽略 query 参数兜底）
  event.respondWith(
    fetch(req)
      .then((networkResp) => {
        if (networkResp && networkResp.status === 200) {
          const copy = networkResp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return networkResp;
      })
      .catch(() =>
        caches.match(req).then((r) => r || caches.match(req, { ignoreSearch: true }))
      )
  );
});
