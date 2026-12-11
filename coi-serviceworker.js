// coi-serviceworker.js — fdoom edition
// ─────────────────────────────────────────────────────────────────────────────
// 1. Cross-Origin Isolation (MIT, based on gzuidhof/coi-serviceworker):
//    stamps COOP/COEP onto responses so SharedArrayBuffer + wasm threads work.
//      • page documents → COEP: credentialless (keeps cross-origin CDN assets
//        like fflate/EmulatorJS/fonts loading without CORP headers)
//      • the gex runtime's files → COEP: require-corp (full isolation: the
//        Wine runtime needs SharedArrayBuffer and cross-origin fetches of its
//        pieces/rest.bin)
// 2. Virtual gex-runtime hosting: mirrors Puter's wine-web /rt/ tree onto THIS
//    origin under /__rt__/<file>. The gex runtime constructs its Workers with
//    new URL("./worker.mjs", import.meta.url) — a cross-origin Worker script
//    URL the browser rejects outright (SecurityError), CORS headers don't help.
//    Serving the tree from our own origin fixes every Worker, import and wasm
//    URL at once. Files are fetched from the CDN (CORS *) once, stored in the
//    Cache API ("fdoom-rt"), and served same-origin thereafter.
// 3. The wine dist itself (pieces + rest.bin) stays fetched directly from the
//    CDN — those are plain fetch()es, which CORS covers fine.
// Fixed: skips blob:/data:/file: URLs so file uploads are not intercepted.

const PAGE_COI_HEADERS = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "credentialless"
};

const RT_COI_HEADERS = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "cross-origin"
};

const RT_PREFIX = "/__rt__/";
const RT_CACHE = "fdoom-rt";
const RT_ORIGIN = "https://developer.puter.com/labs/wine-web/rt/";
const RT_ALIAS = {
    "zstddec-stream.mjs": "https://developer.puter.com/labs/wine-web/vendor/zstddec-stream.mjs",
    "zstddec.wasm": "https://developer.puter.com/labs/wine-web/vendor/zstddec.wasm"
};

function coiType(headers) {
    const coop = headers.get("Cross-Origin-Opener-Policy");
    const coep = headers.get("Cross-Origin-Embedder-Policy");
    if (coop === "same-origin" && (coep === "credentialless" || coep === "require-corp")) return "core";
    return null;
}

function stampCoi(res, headers) {
    const nh = new Headers(res.headers);
    for (const k in headers) nh.set(k, headers[k]);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: nh });
}

self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener("fetch", function (event) {
    const req = event.request;
    if (req.method !== "GET") return;

    const url = new URL(req.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") return;

    // ── virtual gex-runtime hosting: /__rt__/<file> → cached copy of the CDN's ──
    if (url.pathname.startsWith(RT_PREFIX)) {
        const file = url.pathname.slice(RT_PREFIX.length);        // may contain subdirs (gex/…)
        event.respondWith((async function () {
            try {
                const cache = await caches.open(RT_CACHE);
                const key = RT_PREFIX + file;                     // cache key: query-less
                let hit = await cache.match(key);
                if (!hit) {
                    const cdn = new URL(RT_ALIAS[file] ?? file, RT_ORIGIN); // aliased files come from elsewhere on the site
                    const r = await fetch(cdn.href);
                    if (!r.ok) return new Response("rt mirror: '" + file + "' not on the CDN (" + r.status + ")",
                        { status: 502, headers: { "Content-Type": "text/plain" } });
                    hit = new Response(r.body, {
                        status: 200,
                        headers: {
                            "Content-Type": r.headers.get("Content-Type") || guessType(file),
                            "Cache-Control": "public, max-age=31536000"
                        }
                    });
                    cache.put(key, hit.clone()).catch(() => {});
                }
                return stampCoi(hit, RT_COI_HEADERS);
            } catch (e) {
                return new Response("rt mirror error: " + String(e),
                    { status: 500, headers: { "Content-Type": "text/plain" } });
            }
        })());
        return;
    }

    // ── plain COI stamping for everything else in scope ──
    if (req.mode === "navigate" || req.mode === "same-origin" || req.mode === "cors") {
        event.respondWith((async function () {
            try {
                const res = await fetch(req);
                if (coiType(res.headers)) return res;                 // already COI'd — pass through
                if (res.type === "opaque" || res.status === 0) return res; // unstampable
                return stampCoi(res, PAGE_COI_HEADERS);               // credentialless keeps CDNs working
            } catch (e) {
                return Response.error();
            }
        })());
    }
});

function guessType(file) {
    if (/\.m?js$/.test(file)) return "application/javascript";
    if (/\.wasm$/.test(file)) return "application/wasm";
    if (/\.json$/.test(file)) return "application/json";
    if (/\.html$/.test(file)) return "text/html";
    return "application/octet-stream";
}
