// Always tries the internet first, so updates arrive at once. Uses the saved copy when offline.
const CACHE_NAME = 'mindvault-v10';
const SHARED = 'mindvault-shared'; // things shared from WhatsApp and other apps, until the app picks them up
const ASSETS = ['./', './index.html', './styles.css', './core.js', './firebase-config.js', './sync.js', './app.js', './manifest.json', './icon.svg', './icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS.map((a) => new Request(a, { cache: 'reload' })))).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== SHARED).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

async function receiveShare(request) {
  try {
    const form = await request.formData();
    const cache = await caches.open(SHARED);
    const stamp = Date.now();
    const text = [form.get('title'), form.get('text'), form.get('url')].filter((x) => typeof x === 'string' && x.trim()).join('\n');
    const files = form.getAll('files').filter((f) => f && f.size);
    const save = (n, body, info) => cache.put(`./__shared/${stamp}-${n}`, new Response(body, { headers: { 'x-info': encodeURIComponent(JSON.stringify(info)) } }));
    for (let i = 0; i < files.length; i++) await save(i, files[i], { name: files[i].name, type: files[i].type, modified: files[i].lastModified, caption: files.length === 1 ? text : '' });
    if (text && files.length !== 1) await save('text', text, { text: true });
    return Response.redirect('./index.html?shared=1', 303);
  } catch {
    return Response.redirect('./index.html?shared=failed', 303);
  }
}

self.addEventListener('fetch', (event) => {
  if (event.request.method === 'POST' && new URL(event.request.url).pathname.endsWith('/share')) { event.respondWith(receiveShare(event.request)); return; }
  if (event.request.method !== 'GET') return;
  if (new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)); }
      return res;
    }).catch(() => caches.match(event.request, { ignoreSearch: true }))
  );
});
