// GBIF backbone match: turns a proposed name into a canonical taxon.

export interface TaxonMatch {
	gbif_key: number;
	scientific_name: string;
	canonical_name: string;
	rank: string;
	kingdom: string | null;
	family: string | null;
}

const USABLE_HIGHER_RANKS = new Set(["GENUS", "FAMILY"]);

export async function matchTaxon(name: string, kingdom?: string | null): Promise<TaxonMatch | null> {
	// "Philodendron sp." should match the genus.
	const query = name.replace(/\b(sp|spp|cf|aff)\.?(\s|$)/gi, " ").replace(/\s+/g, " ").trim();
	if (!query) return null;
	const url = new URL("https://api.gbif.org/v1/species/match");
	url.searchParams.set("name", query);
	if (kingdom) url.searchParams.set("kingdom", kingdom);
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
		if (!res.ok) return null;
		const m = (await res.json()) as Record<string, unknown>;
		const type = m.matchType as string;
		const rank = (m.rank as string) ?? "";
		const usable = type === "EXACT" || type === "FUZZY" || (type === "HIGHERRANK" && USABLE_HIGHER_RANKS.has(rank));
		if (!usable || typeof m.usageKey !== "number") return null;
		return {
			gbif_key: m.usageKey,
			scientific_name: (m.scientificName as string) ?? query,
			canonical_name: (m.canonicalName as string) ?? query,
			rank,
			kingdom: (m.kingdom as string) ?? null,
			family: (m.family as string) ?? null,
		};
	} catch {
		// GBIF is an enrichment step. The entry is still saved without it.
		return null;
	}
}
