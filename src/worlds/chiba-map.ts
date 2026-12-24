import { readFileSync } from "node:fs";
import type { Pack } from "./wsp/format.ts";

export type MapArea = "school" | "inage" | "chiba" | "bay" | "tokyo";
export type MapCategory = "school" | "station" | "cafe" | "shopping" | "landmark" | "park" | "home";

export interface ChibaMapLocation {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  area: MapArea;
  category: MapCategory;
  address: string;
  stationHint: string;
  lat: number;
  lng: number;
  isStorySpot: boolean;
  featured?: boolean;
  /** Optional in-game place label that matches navigation exits (e.g. "侍奉部部室"). */
  gamePlace?: string;
}

export interface ChibaMapPayload {
  locations: ChibaMapLocation[];
  campusSpots: ChibaMapLocation[];
}

interface GeoMeta {
  area: MapArea;
  category: MapCategory;
  subtitle: string;
  address: string;
  stationHint: string;
  lat: number;
  lng: number;
  isStorySpot: boolean;
  featured?: boolean;
  gamePlace?: string;
  name: string;
  description: string;
}

const GEO_REGISTRY = JSON.parse(
  readFileSync(new URL("./chiba-map.data.json", import.meta.url), "utf8"),
) as Record<string, GeoMeta>;

export function buildChibaMapPayload(pack: Pack | null, _cutoffDate?: string): ChibaMapPayload {
  const locRows = new Map<string, { name: string }>();
  if (pack) {
    for (const l of pack.locations ?? []) {
      locRows.set(String(l.id), { name: String(l.name ?? l.id) });
    }
  }

  const locations: ChibaMapLocation[] = [];
  const campusSpots: ChibaMapLocation[] = [];

  for (const [id, meta] of Object.entries(GEO_REGISTRY)) {
    const item: ChibaMapLocation = {
      id,
      name: meta.name || locRows.get(id)?.name || id,
      subtitle: meta.subtitle,
      description: meta.description,
      area: meta.area,
      category: meta.category,
      address: meta.address,
      stationHint: meta.stationHint,
      lat: meta.lat,
      lng: meta.lng,
      isStorySpot: meta.isStorySpot,
      ...(meta.featured ? { featured: true } : {}),
      ...(meta.gamePlace ? { gamePlace: meta.gamePlace } : {}),
    };
    if (meta.area === "school" && id !== "sobu-high") {
      campusSpots.push(item);
    } else {
      locations.push(item);
    }
  }

  return { locations, campusSpots };
}
