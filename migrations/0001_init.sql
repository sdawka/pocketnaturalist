CREATE TABLE areas (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL,
	approx_geo_bounds TEXT,
	area_sqm_est REAL,
	habitat_type TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
INSERT INTO areas (id, name) VALUES (1, 'Home & Yard');

CREATE TABLE zones (
	id INTEGER PRIMARY KEY,
	area_id INTEGER NOT NULL REFERENCES areas(id),
	name TEXT NOT NULL COLLATE NOCASE,
	layer TEXT,
	light_profile TEXT,
	sort INTEGER NOT NULL DEFAULT 0,
	UNIQUE (area_id, name)
);

-- Canonical taxa. gbif_key is NULL when GBIF had no match.
CREATE TABLE taxa (
	id INTEGER PRIMARY KEY,
	gbif_key INTEGER UNIQUE,
	scientific_name TEXT NOT NULL,
	canonical_name TEXT NOT NULL COLLATE NOCASE UNIQUE,
	rank TEXT,
	kingdom TEXT,
	family TEXT,
	common_names TEXT NOT NULL DEFAULT '[]',
	native_status_hint TEXT
);

CREATE TABLE photos (
	id INTEGER PRIMARY KEY,
	area_id INTEGER NOT NULL REFERENCES areas(id),
	zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL,
	r2_key TEXT NOT NULL,
	preview_key TEXT NOT NULL,
	lat REAL,
	lon REAL,
	accuracy_m REAL,
	map_x REAL,
	map_y REAL,
	-- queued | untagged | tagged | error
	tag_status TEXT NOT NULL DEFAULT 'queued',
	tag_error TEXT,
	taken_at TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- One catalog entry. A photo can have more than one (shared pots).
CREATE TABLE observations (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	photo_id INTEGER REFERENCES photos(id) ON DELETE CASCADE,
	zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL,
	taxon_id INTEGER REFERENCES taxa(id),
	-- specimen (persistent plant/colony) | sighting (transient visitor)
	kind TEXT NOT NULL DEFAULT 'specimen',
	common_name TEXT,
	scientific_name TEXT,
	confidence TEXT,
	candidates TEXT NOT NULL DEFAULT '[]',
	quantity INTEGER NOT NULL DEFAULT 1,
	notes TEXT,
	analysis TEXT,
	analysis_source TEXT,
	optional_fields TEXT NOT NULL DEFAULT '{}',
	id_source TEXT,
	-- needs_review | confirmed
	review_status TEXT NOT NULL DEFAULT 'needs_review',
	sheet_sync_status TEXT NOT NULL DEFAULT 'pending',
	observed_at TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX observations_photo ON observations(photo_id);
CREATE INDEX observations_taxon ON observations(taxon_id);
CREATE INDEX observations_zone ON observations(zone_id);

CREATE TABLE settings (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
