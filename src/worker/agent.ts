// The agent surface. One list of operations feeds three things: the REST
// routes, the OpenAPI document, and the MCP tools.

import { signedMediaUrl } from "./auth.ts";
import { addEntries, getEntry, listEntries, listPhotos, listZones, summary, updateEntry, type EntryInput } from "./catalog.ts";

interface Context {
	env: Env;
	origin: string;
	agent: string;
}

interface Operation {
	name: string;
	description: string;
	method: "GET" | "POST" | "PATCH";
	path: string;
	params: Record<string, { type: string; description: string; enum?: string[]; in?: "path" }>;
	body?: Record<string, unknown>;
	run: (ctx: Context, args: Record<string, any>) => Promise<unknown>;
}

const ENTRY_FIELDS = {
	scientific_name: { type: "string", description: "Most specific defensible name. Use 'Genus sp.' when unsure. It is matched to GBIF." },
	common_name: { type: "string" },
	family: { type: "string" },
	kingdom: { type: "string", description: "Plantae, Animalia, Fungi or Other" },
	confidence: { type: "string", enum: ["High", "Medium", "Low"] },
	kind: { type: "string", enum: ["specimen", "sighting"], description: "specimen = plant or fixed colony. sighting = animal that moves." },
	quantity: { type: "integer" },
	notes: { type: "string", description: "Short identification notes." },
	analysis: { type: "string", description: "Longer analysis in Markdown. Shown on the entry card in the app." },
	review_status: { type: "string", enum: ["needs_review", "confirmed"] },
};

async function withPhotoUrls(ctx: Context, photo: Record<string, any>) {
	const { r2_key: _r, preview_key: _p, ...rest } = photo;
	return {
		...rest,
		image_url: await signedMediaUrl(ctx.env, ctx.origin, photo.id, "preview"),
		original_url: await signedMediaUrl(ctx.env, ctx.origin, photo.id, "original"),
	};
}

async function withEntryUrl(ctx: Context, entry: Record<string, any>) {
	return entry.photo_id ? { ...entry, image_url: await signedMediaUrl(ctx.env, ctx.origin, entry.photo_id, "preview") } : entry;
}

export const operations: Operation[] = [
	{
		name: "get_summary",
		description: "Catalog totals, species count by zone and kingdom, and the species list with repeat counts.",
		method: "GET",
		path: "/summary",
		params: {},
		run: (ctx) => summary(ctx.env.DB),
	},
	{
		name: "list_zones",
		description: "The named home and yard zones with their species counts.",
		method: "GET",
		path: "/zones",
		params: {},
		run: (ctx) => listZones(ctx.env.DB),
	},
	{
		name: "list_photos",
		description:
			"Captured photos with their catalog entries and signed image URLs (valid 1 hour). Use status=pending to get photos that still need identification.",
		method: "GET",
		path: "/photos",
		params: {
			status: { type: "string", enum: ["pending", "tagged", "all"], description: "Default: all" },
			limit: { type: "integer", description: "Default 50, maximum 200" },
		},
		run: async (ctx, a) => Promise.all((await listPhotos(ctx.env.DB, a)).map((p) => withPhotoUrls(ctx, p))),
	},
	{
		name: "list_entries",
		description: "Search catalog entries. Each entry has an id, a BIO code, names, zone, confidence, notes and analysis.",
		method: "GET",
		path: "/entries",
		params: {
			q: { type: "string", description: "Text search in names, family and notes" },
			zone_id: { type: "integer", description: "Zone id from list_zones" },
			kingdom: { type: "string", description: "For example Plantae" },
			review_status: { type: "string", enum: ["needs_review", "confirmed"], description: "Filter by review state" },
			limit: { type: "integer", description: "Default 200" },
		},
		run: async (ctx, a) => Promise.all((await listEntries(ctx.env.DB, a)).map((e) => withEntryUrl(ctx, e))),
	},
	{
		name: "get_entry",
		description: "One catalog entry by id.",
		method: "GET",
		path: "/entries/{id}",
		params: { id: { type: "integer", description: "Entry id", in: "path" } },
		run: async (ctx, a) => withEntryUrl(ctx, await getEntry(ctx.env.DB, Number(a.id))),
	},
	{
		name: "add_entries",
		description:
			"Write identifications for a photo. Send one item for each distinct organism in the photo. Set replace=true to replace the entries the photo already has.",
		method: "POST",
		path: "/photos/{photo_id}/entries",
		params: { photo_id: { type: "integer", description: "Photo id from list_photos", in: "path" } },
		body: {
			type: "object",
			required: ["entries"],
			properties: {
				replace: { type: "boolean" },
				entries: { type: "array", items: { type: "object", required: ["scientific_name"], properties: ENTRY_FIELDS } },
			},
		},
		run: (ctx, a) =>
			addEntries(ctx.env.DB, { photoId: Number(a.photo_id), source: `agent:${ctx.agent}`, replace: a.replace === true }, (a.entries ?? []) as EntryInput[]),
	},
	{
		name: "update_entry",
		description: "Correct an entry or write analysis back to it. Send only the fields to change.",
		method: "PATCH",
		path: "/entries/{id}",
		params: { id: { type: "integer", description: "Entry id", in: "path" } },
		body: { type: "object", properties: ENTRY_FIELDS },
		run: (ctx, { id, ...patch }) => updateEntry(ctx.env.DB, Number(id), patch as EntryInput, `agent:${ctx.agent}`),
	},
];

export function openapi(origin: string) {
	const paths: Record<string, Record<string, unknown>> = {};
	for (const op of operations) {
		const parameters = Object.entries(op.params).map(([name, p]) => ({
			name,
			in: p.in ?? "query",
			required: p.in === "path",
			description: p.description,
			schema: { type: p.type, ...(p.enum ? { enum: p.enum } : {}) },
		}));
		(paths[op.path] ??= {})[op.method.toLowerCase()] = {
			operationId: op.name,
			summary: op.description,
			parameters,
			...(op.body ? { requestBody: { required: true, content: { "application/json": { schema: op.body } } } } : {}),
			responses: { "200": { description: "OK", content: { "application/json": { schema: {} } } } },
		};
	}
	return {
		openapi: "3.1.0",
		info: {
			title: "Pocket Naturalist agent API",
			version: "1.0.0",
			description: "Read a private home biodiversity catalog and write identifications and analysis back to it.",
		},
		servers: [{ url: `${origin}/api/agent` }],
		components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } }, schemas: {} },
		security: [{ bearer: [] }],
		paths,
	};
}

// --- MCP (Streamable HTTP, stateless) -------------------------------------

function toolSchema(op: Operation) {
	const body = (op.body ?? {}) as { properties?: Record<string, unknown>; required?: string[] };
	const properties: Record<string, unknown> = { ...body.properties };
	const required = [...(body.required ?? [])];
	for (const [name, p] of Object.entries(op.params)) {
		properties[name] = { type: p.type, description: p.description, ...(p.enum ? { enum: p.enum } : {}) };
		if (p.in === "path") required.push(name);
	}
	return { type: "object", properties, required };
}

const PHOTO_TOOL = {
	name: "get_photo_image",
	description: "The photo as an image, so a vision model can look at it. Use the photo_id from list_photos or list_entries.",
	inputSchema: { type: "object", properties: { photo_id: { type: "integer" } }, required: ["photo_id"] },
};

async function photoImage(env: Env, photoId: number) {
	const row = await env.DB.prepare("SELECT preview_key FROM photos WHERE id = ?").bind(photoId).first<{ preview_key: string }>();
	const object = row && (await env.MEDIA.get(row.preview_key));
	if (!object) throw new Error(`photo ${photoId} not found`);
	const bytes = new Uint8Array(await object.arrayBuffer());
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return [{ type: "image", data: btoa(binary), mimeType: "image/jpeg" }];
}

export async function handleMcp(ctx: Context, message: any): Promise<unknown | null> {
	const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id, result });
	switch (message?.method) {
		case "initialize":
			return reply({
				protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
				capabilities: { tools: {} },
				serverInfo: { name: "pocketnaturalist", version: "1.0.0" },
				instructions:
					"A private home and yard biodiversity catalog. Call list_photos with status=pending to find photos that need identification, " +
					"look at them with get_photo_image, then write results with add_entries. Use update_entry to correct entries or to add analysis.",
			});
		case "ping":
			return reply({});
		case "tools/list":
			return reply({
				tools: [...operations.map((op) => ({ name: op.name, description: op.description, inputSchema: toolSchema(op) })), PHOTO_TOOL],
			});
		case "tools/call": {
			const { name, arguments: args = {} } = message.params ?? {};
			try {
				if (name === PHOTO_TOOL.name) return reply({ content: await photoImage(ctx.env, Number(args.photo_id)) });
				const op = operations.find((o) => o.name === name);
				if (!op) throw new Error(`unknown tool ${name}`);
				return reply({ content: [{ type: "text", text: JSON.stringify(await op.run(ctx, args), null, 1) }] });
			} catch (err) {
				return reply({ content: [{ type: "text", text: String((err as Error).message ?? err) }], isError: true });
			}
		}
		default:
			// Notifications have no id and get no reply.
			if (message?.id === undefined) return null;
			return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } };
	}
}
