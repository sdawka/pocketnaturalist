import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vite-plus/test";
import schema from "../migrations/0001_init.sql?raw";

const call = (path: string, init: RequestInit = {}) => exports.default.fetch(new Request(`https://app.test${path}`, init));
const asAgent = (init: RequestInit = {}) => ({
	...init,
	headers: { Authorization: `Bearer ${env.AGENT_TOKEN}`, "Content-Type": "application/json", "X-Agent-Name": "tester", ...init.headers },
});

beforeAll(async () => {
	for (const statement of schema.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean)) await env.DB.prepare(statement).run();
	// GBIF and OpenRouter are remote. Only GBIF answers in these tests.
	vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
		const url = new URL(String(input instanceof Request ? input.url : input));
		if (url.hostname !== "api.gbif.org") return new Response("{}", { status: 500 });
		const name = url.searchParams.get("name")!;
		return Response.json(
			name.startsWith("Petunia")
				? { usageKey: 1234, scientificName: "Petunia × atkinsiana D.Don", canonicalName: "Petunia atkinsiana", rank: "SPECIES", kingdom: "Plantae", family: "Solanaceae", matchType: "EXACT" }
				: { matchType: "NONE" },
		);
	});
});

async function capture(): Promise<any> {
	const form = new FormData();
	// Some phones send no type. The server reads the first bytes instead.
	form.set("photo", new File([new Uint8Array([0xff, 0xd8, 0xff])], "a.jpg", { type: "" }));
	form.set("map_x", "0.25");
	const res = await call("/api/capture", { method: "POST", body: form });
	expect(res.status).toBe(201);
	return res.json();
}

it("rejects agent calls without the token", async () => {
	expect((await call("/api/agent/summary")).status).toBe(401);
	expect((await call("/mcp", { method: "POST", body: "{}" })).status).toBe(401);
});

it("lets an agent identify a captured photo and write analysis back", async () => {
	const photo = await capture();
	// No OpenRouter key is set, so the photo waits for an agent.
	await vi.waitFor(async () => {
		const pending: any[] = await (await call("/api/agent/photos?status=pending", asAgent())).json();
		expect(pending.map((p) => p.id)).toContain(photo.id);
	});

	const added: any[] = await (
		await call(`/api/agent/photos/${photo.id}/entries`, asAgent({
			method: "POST",
			body: JSON.stringify({ entries: [
				{ scientific_name: "Petunia × atkinsiana", common_name: "Garden petunia", confidence: "High" },
				{ scientific_name: "Mysteria obscura", common_name: "Mystery herb", confidence: "Low", kingdom: "Plantae" },
			] }),
		}))
	).json();
	expect(added).toHaveLength(2);
	expect(added[0]).toMatchObject({ scientific_name: "Petunia atkinsiana", gbif_key: 1234, family: "Solanaceae", review_status: "confirmed", id_source: "agent:tester" });
	expect(added[1]).toMatchObject({ scientific_name: "Mysteria obscura", gbif_key: null, review_status: "needs_review" });

	const patched: any = await (await call(`/api/agent/entries/${added[1].id}`, asAgent({ method: "PATCH", body: JSON.stringify({ analysis: "## Fun facts\n- none" }) }))).json();
	expect(patched.analysis_source).toBe("agent:tester");

	// A second pot of the same species rolls up into one species row.
	const second = await capture();
	await call(`/api/agent/photos/${second.id}/entries`, asAgent({ method: "POST", body: JSON.stringify({ entries: [{ scientific_name: "Petunia atkinsiana" }] }) }));
	const summary: any = await (await call("/api/agent/summary", asAgent())).json();
	expect(summary.totals).toMatchObject({ entries: 3, species: 2 });
	expect(summary.species.find((s: any) => s.gbif_key === 1234).repeat_count).toBe(2);

	const one: any = await (await call(`/api/entries/${added[0].id}`)).json();
	const listed: any[] = await (await call("/api/entries")).json();
	expect(one).toEqual(listed.find((e) => e.id === added[0].id));
	expect((await call("/api/entries/9999")).status).toBe(404);

	const csv = await (await call("/api/export.csv")).text();
	expect(csv.split("\n")[1]).toContain("BIO-001");
});

it("serves photos by signed URL only", async () => {
	const photo = await capture();
	const [listed]: any[] = await (await call("/api/agent/photos?limit=1", asAgent())).json();
	expect(listed.id).toBe(photo.id);
	const url = new URL(listed.image_url);
	expect((await call(url.pathname + url.search)).status).toBe(200);
	expect((await call(url.pathname + url.search.replace(/sig=../, "sig=00"))).status).toBe(403);
});

it("refuses cross-site writes, unsafe uploads and CSV formulas", async () => {
	const cross = await call("/api/zones", { method: "POST", body: JSON.stringify({ name: "X" }), headers: { Origin: "https://evil.example", "Content-Type": "text/plain" } });
	expect(cross.status).toBe(403);
	const same = await call("/api/zones", { method: "POST", body: JSON.stringify({ name: "Porch" }), headers: { Origin: "https://app.test" } });
	expect(same.status).toBe(200);

	const form = new FormData();
	form.set("photo", new File(["<script>alert(1)</script>"], "a.jpg", { type: "image/jpeg" }));
	expect((await call("/api/capture", { method: "POST", body: form })).status).toBe(415);
	expect((await call("/api/sketch", { method: "PUT", body: "<svg/>", headers: { "Content-Type": "image/svg+xml" } })).status).toBe(415);

	const photo = await capture();
	const media = await call(`/media/${photo.id}/preview`);
	expect(media.headers.get("X-Content-Type-Options")).toBe("nosniff");
	await call(`/api/agent/photos/${photo.id}/entries`, asAgent({ method: "POST", body: JSON.stringify({ entries: [{ scientific_name: "Mysteria obscura", common_name: "=HYPERLINK(\"http://x\")" }] }) }));
	const csv = await (await call("/api/export.csv")).text();
	expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
	expect(csv).not.toMatch(/(^|,)=/m);
});

it("speaks MCP", async () => {
	const rpc = async (method: string, params?: unknown) =>
		(await (await call("/mcp", asAgent({ method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }))).json()) as any;
	expect((await rpc("initialize", { protocolVersion: "2025-06-18" })).result.serverInfo.name).toBe("pocketnaturalist");
	const tools = (await rpc("tools/list")).result.tools.map((t: any) => t.name);
	expect(tools).toEqual(expect.arrayContaining(["list_photos", "add_entries", "update_entry", "get_photo_image"]));
	const result = (await rpc("tools/call", { name: "get_summary", arguments: {} })).result;
	expect(JSON.parse(result.content[0].text).totals.entries).toBeGreaterThan(0);
});
