import { expect, it, vi } from "vite-plus/test";
import { app } from "../src/worker/qa.ts";

const call = (path: string, init?: RequestInit) => app.fetch(new Request(`https://qa.test${path}`, init));

it("serves sample data and a working capture flow without bindings", async () => {
	const boot: any = await (await call("/api/bootstrap")).json();
	expect(boot).toMatchObject({ qa: true, totals: { entries: 10, species: 9, needs_review: 4 } });
	expect((await call("/media/1/preview")).headers.get("Content-Type")).toBe("image/svg+xml");

	vi.useFakeTimers();
	const form = new FormData();
	form.set("zone_id", "5");
	const photo: any = await (await call("/api/capture", { method: "POST", body: form, headers: { "Content-Length": "100" } })).json();
	expect(photo).toMatchObject({ tag_status: "queued", zone: "Lawn", entries: [] });
	vi.advanceTimersByTime(3000);
	const tagged: any = await (await call(`/api/photos/${photo.id}`)).json();
	expect(tagged.tag_status).toBe("tagged");
	expect(tagged.entries).toHaveLength(1);
	vi.useRealTimers();

	const confirmed: any = await (await call("/api/entries/1", { method: "PATCH", body: JSON.stringify({ review_status: "confirmed" }) })).json();
	expect(confirmed.review_status).toBe("confirmed");

	const one: any = await (await call("/api/entries/1")).json();
	const listed: any[] = await (await call("/api/entries")).json();
	expect(one).toEqual(listed.find((e) => e.id === 1));
	expect((await call("/api/entries/9999")).status).toBe(404);

	// Ids are not reused after a delete, and bad values are coerced.
	await call("/api/photos/3", { method: "DELETE" });
	const next: any = await (await call("/api/capture", { method: "POST" })).json();
	expect(next.id).toBe(photo.id + 1);
	const bad: any = await (await call("/api/entries/2", { method: "PATCH", body: JSON.stringify({ quantity: "x", notes: { big: [1] }, zone_id: 999, common_name: "=1+1,a" }) })).json();
	expect(bad).toMatchObject({ quantity: 1, notes: null, zone_id: null });
	expect(await (await call("/api/export.csv")).text()).toContain(`"'=1+1,a"`);

	await call("/api/qa/reset", { method: "POST" });
	expect(((await (await call("/api/bootstrap")).json()) as any).totals.entries).toBe(10);
});
