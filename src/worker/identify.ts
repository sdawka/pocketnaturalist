// In-app identification through OpenRouter. The API key and the model are
// settings in D1, so they can be changed from the phone.

import { addEntries, getEntry, getSetting, updateEntry, type EntryInput } from "./catalog.ts";

export const DEFAULT_MODEL = "google/gemini-3.8-flash";

const ID_PROMPT = `You identify organisms in photos for a private home and yard biodiversity catalog.
Many subjects are cultivated or potted plants, so consider ornamental species and cultivars.
List every distinct organism that is a clear subject of the photo. A shared pot can hold more than one species.
Do not list blurry background plants, people, or objects.
Rules:
- scientific_name: the most specific name you can defend. Use "Genus sp." when the species is uncertain.
- confidence: High only when diagnostic features are visible. Otherwise Medium or Low.
- kind: "specimen" for plants, fungi and fixed colonies. "sighting" for animals that move.
- candidates: up to 2 other plausible identifications.
- notes: one short sentence on the features that support the identification.
If no organism is visible, return an empty organisms list.`;

const ID_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["organisms"],
	properties: {
		organisms: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["common_name", "scientific_name", "family", "kingdom", "confidence", "kind", "quantity", "notes", "candidates"],
				properties: {
					common_name: { type: "string" },
					scientific_name: { type: "string" },
					family: { type: "string" },
					kingdom: { type: "string", enum: ["Plantae", "Animalia", "Fungi", "Other"] },
					confidence: { type: "string", enum: ["High", "Medium", "Low"] },
					kind: { type: "string", enum: ["specimen", "sighting"] },
					quantity: { type: "integer" },
					notes: { type: "string" },
					candidates: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: false,
							required: ["scientific_name", "common_name"],
							properties: { scientific_name: { type: "string" }, common_name: { type: "string" } },
						},
					},
				},
			},
		},
	},
};

async function openrouter(env: Env, body: Record<string, unknown>): Promise<string> {
	const key = await getSetting(env.DB, "openrouter_api_key");
	if (!key) throw new NoKey();
	const model = (await getSetting(env.DB, "openrouter_model")) ?? DEFAULT_MODEL;
	const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
		method: "POST",
		headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "X-Title": "Pocket Naturalist" },
		body: JSON.stringify({ model, ...body }),
		signal: AbortSignal.timeout(25000),
	});
	const data = (await res.json().catch(() => ({}))) as { choices?: { message?: { content?: string } }[]; error?: { message?: string } };
	const content = data.choices?.[0]?.message?.content;
	if (!res.ok || !content) throw new Error(`OpenRouter ${res.status}: ${data.error?.message ?? "empty response"}`);
	return content;
}

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

// Runs after the upload response is sent. The result lands in D1 and the
// client polls the photo until tag_status leaves "queued".
export async function tagPhoto(env: Env, photoId: number): Promise<void> {
	const db = env.DB;
	try {
		const photo = await db
			.prepare("SELECT p.preview_key, z.name AS zone FROM photos p LEFT JOIN zones z ON z.id = p.zone_id WHERE p.id = ?")
			.bind(photoId)
			.first<{ preview_key: string; zone: string | null }>();
		if (!photo) return;
		const object = await env.MEDIA.get(photo.preview_key);
		if (!object) throw new Error("preview image is missing");
		const image = `data:image/jpeg;base64,${toBase64(new Uint8Array(await object.arrayBuffer()))}`;
		const content = await openrouter(env, {
			messages: [
				{ role: "system", content: ID_PROMPT },
				{
					role: "user",
					content: [
						{ type: "text", text: photo.zone ? `Zone where the photo was taken: ${photo.zone}` : "Identify the organisms." },
						{ type: "image_url", image_url: { url: image } },
					],
				},
			],
			response_format: { type: "json_schema", json_schema: { name: "identification", strict: true, schema: ID_SCHEMA } },
		});
		const parsed = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { organisms?: EntryInput[] };
		const model = (await getSetting(db, "openrouter_model")) ?? DEFAULT_MODEL;
		await addEntries(db, { photoId, source: `openrouter:${model}`, replace: true }, parsed.organisms ?? []);
	} catch (err) {
		const status = err instanceof NoKey ? "untagged" : "error";
		const message = err instanceof NoKey ? "No OpenRouter key. Waiting for an agent." : String((err as Error).message ?? err).slice(0, 300);
		await db.prepare("UPDATE photos SET tag_status = ?, tag_error = ? WHERE id = ?").bind(status, message, photoId).run();
	}
}

// "Go deeper": an optional field card for one entry, made only on request.
export async function goDeeper(env: Env, entryId: number) {
	const entry = (await getEntry(env.DB, entryId)) as Record<string, unknown>;
	const model = (await getSetting(env.DB, "openrouter_model")) ?? DEFAULT_MODEL;
	const text = await openrouter(env, {
		messages: [
			{
				role: "system",
				content:
					"You are a friendly field naturalist. Write a short card in plain Markdown with these three headings: " +
					"'Fun facts' (2-3 bullets), 'Look closer' (2-3 things to check on the real specimen to confirm the identification), " +
					"'Good to know' (care, companions, or safety for people and pets). Maximum 140 words. No preamble.",
			},
			{ role: "user", content: `${entry.scientific_name ?? "Unknown"} (${entry.common_name ?? "no common name"}), family ${entry.family ?? "unknown"}. Seen in zone: ${entry.zone ?? "unknown"}.` },
		],
	});
	return updateEntry(env.DB, entryId, { analysis: text }, `openrouter:${model}`);
}

export class NoKey extends Error {}
