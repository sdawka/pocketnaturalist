import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/worker/index.ts" with { type: "cf-worker" };

// Cloudflare Access sits in front of the whole hostname. The Worker also
// verifies the Access JWT, so these two values must match the Access app.
const ACCESS_TEAM_DOMAIN = "sdawka.cloudflareaccess.com";
const ACCESS_AUD = "bee96df60dc722a3cc8d186a1dc7321fae4f98fb21fe163d9154acb3c1a70bbc";

export default defineConfig(({ mode }) => {
	const local = mode === "development" || mode === "test";
	return {
		worker: {
			name: "pocketnaturalist",
			compatibilityDate: "2026-12-17",
			entrypoint,
			// Version preview URLs would not be covered by the Access app.
			previewUrls: false,
			observability: { enabled: true, logs: { enabled: true } },
			assets: {
				notFoundHandling: "single-page-application",
				runWorkerFirst: ["/api/*", "/media/*", "/mcp"],
			},
			env: {
				DB: bindings.d1({ name: "pocketnaturalist", id: "e870ff2f-bb3d-4e36-a0e4-dbbb881e38e2" }),
				MEDIA: bindings.r2({ name: "pocketnaturalist-media" }),
				ACCESS_TEAM_DOMAIN: bindings.text(ACCESS_TEAM_DOMAIN),
				// Empty audience turns the Access check off for local development.
				ACCESS_AUD: bindings.text(local ? "" : ACCESS_AUD),
				// Bearer token for the agent API and MCP endpoint.
				AGENT_TOKEN: bindings.secret(),
			},
		},
	};
});
