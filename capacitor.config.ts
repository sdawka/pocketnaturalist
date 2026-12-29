import type { CapacitorConfig } from "@capacitor/cli";

// The native app is a thin shell around the deployed site. The site sits
// behind Cloudflare Access, so the login page must open inside the web view.
const config: CapacitorConfig = {
	appId: "dev.workers.dawka.pocketnaturalist",
	appName: "Pocket Naturalist",
	webDir: "native-shell",
	server: {
		url: "https://pocketnaturalist.dawka.workers.dev",
		allowNavigation: ["*.cloudflareaccess.com"],
	},
	backgroundColor: "#1f3d2b",
};

export default config;
