// Keeps the app shell available in the yard when the signal drops.
// API and media requests always go to the network.
const CACHE = "shell-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
	const request = event.request;
	const url = new URL(request.url);
	if (request.method !== "GET" || url.origin !== location.origin) return;
	if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/") || url.pathname.startsWith("/cdn-cgi/")) return;

	if (request.mode === "navigate") {
		// Network first, so an expired Access session still reaches the login page.
		event.respondWith(
			fetch(request)
				.then((response) => {
					if (response.ok) caches.open(CACHE).then((cache) => cache.put("/", response.clone()));
					return response;
				})
				.catch(() => caches.match("/")),
		);
		return;
	}
	event.respondWith(
		caches.match(request).then(
			(hit) =>
				hit ??
				fetch(request).then((response) => {
					if (response.ok) {
						const copy = response.clone();
						caches.open(CACHE).then((cache) => cache.put(request, copy));
					}
					return response;
				}),
		),
	);
});
