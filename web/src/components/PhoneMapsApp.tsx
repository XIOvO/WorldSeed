import { schoolName, mapSettings } from "../worlds/current.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

type MapArea = string;
type MapCategory = "school" | "station" | "cafe" | "shopping" | "landmark" | "park" | "home";
type FilterChip = "all" | "campus" | "extraArea" | MapCategory;
type BaseLayerKind = "gsi" | "voyager";

interface WorldMapLocation {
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
  gamePlace?: string;
}

interface WorldMapPayload {
  locations: WorldMapLocation[];
  campusSpots: WorldMapLocation[];
}

interface PhoneMapsAppProps {
  clockDate: string;
  currentPlace: string;
  exits: string[];
  busy: boolean;
  onBack: () => void;
  onMove: (destination: string) => Promise<void>;
}



const CATEGORY_META: Record<MapCategory, { label: string; icon: string; color: string }> = {
  school: { label: "校园", icon: "🏫", color: "#d95b5b" },
  station: { label: "车站", icon: "🚉", color: "#2d7ec4" },
  cafe: { label: "餐饮", icon: "☕", color: "#c97a2b" },
  shopping: { label: "商业", icon: "🛍", color: "#9b59b6" },
  landmark: { label: "地标", icon: "★", color: "#e06d3b" },
  park: { label: "公园", icon: "🌿", color: "#3d9968" },
  home: { label: "住宅", icon: "⌂", color: "#5c7cfa" },
};

const FILTER_CHIPS: { id: FilterChip; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "campus", label: "校内" },
  { id: "landmark", label: "地标" },
  { id: "cafe", label: "餐饮" },
  { id: "shopping", label: "商业" },
  { id: "station", label: "车站" },
  { id: "park", label: "公园" },
  { id: "home", label: "住宅" },
  { id: "extraArea", label: mapSettings.extraArea.label },
];

const TILE_CONFIG: Record<BaseLayerKind, { label: string; url: string; attribution: string; maxZoom: number }> = {
  gsi: {
    label: "日系淡彩",
    url: "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png",
    attribution: "国土地理院",
    maxZoom: 18,
  },
  voyager: {
    label: "清晰街景",
    url: "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
    attribution: "© OSM · CARTO",
    maxZoom: 19,
  },
};

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistanceEta(km: number): string {
  if (km < 0.12) return "当前附近 · 步行约 1 分钟";
  if (km < 1.8) {
    const meters = Math.round((km * 1000) / 10) * 10;
    const mins = Math.max(2, Math.round((km / 4.5) * 60));
    return `距当前 ${meters} m · 步行约 ${mins} 分钟`;
  }
  const railMins = Math.max(5, Math.round(km * 1.45 + 4));
  return `距当前 ${km.toFixed(1)} km · 电车/交通约 ${railMins} 分钟`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] ?? ch));
}

export function PhoneMapsApp({
  currentPlace,
  exits,
  busy,
  onBack,
  onMove,
}: PhoneMapsAppProps) {
  const [payload, setPayload] = useState<WorldMapPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [chip, setChip] = useState<FilterChip>("all");
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(mapSettings.campusId);
  const [sheetCollapsed, setSheetCollapsed] = useState(false);
  const [baseLayer, setBaseLayer] = useState<BaseLayerKind>("gsi");

  const mapHostRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api.getWspMap<WorldMapPayload>()
      .then(data => {
        if (active && data) setPayload(data);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const allLookup = useMemo(() => {
    const map = new Map<string, WorldMapLocation>();
    if (!payload) return map;
    for (const l of payload.locations) map.set(l.id, l);
    for (const s of payload.campusSpots) map.set(s.id, s);
    return map;
  }, [payload]);

  const currentOrigin = useMemo<[number, number]>(() => {
    if (!payload) return mapSettings.campus;
    const match =
      payload.campusSpots.find(s => s.gamePlace === currentPlace) ??
      payload.locations.find(l => l.gamePlace === currentPlace);
    return match ? [match.lat, match.lng] : mapSettings.campus;
  }, [payload, currentPlace]);

  const visiblePins = useMemo(() => {
    if (!payload) return [];
    if (chip === "all" || chip === "campus") return payload.locations;
    if (chip === "extraArea") return payload.locations.filter(mapSettings.extraArea.matches);
    return payload.locations.filter(l => l.category === chip);
  }, [payload, chip]);

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !payload) return [];
    const all = [...payload.locations, ...payload.campusSpots];
    return all
      .filter(
        item =>
          item.name.toLowerCase().includes(q) ||
          item.subtitle.toLowerCase().includes(q) ||
          item.address.toLowerCase().includes(q) ||
          item.stationHint.toLowerCase().includes(q),
      )
      .slice(0, 7);
  }, [payload, query]);

  const selected = allLookup.get(selectedId) ?? payload?.locations[0] ?? null;

  // Initialize Leaflet map once
  useEffect(() => {
    const host = mapHostRef.current;
    if (!host || mapRef.current) return;

    const map = L.map(host, {
      center: mapSettings.center,
      zoom: 13,
      minZoom: 10,
      maxZoom: 18,
      zoomControl: false,
      attributionControl: false,
      maxBounds: mapSettings.bounds,
      maxBoundsViscosity: 0.7,
    });

    const markersGroup = L.layerGroup().addTo(map);
    mapRef.current = map;
    markersLayerRef.current = markersGroup;

    // Slight delay so layout dimensions inside phone panel are finalized
    const timer = window.setTimeout(() => map.invalidateSize(), 120);

    return () => {
      window.clearTimeout(timer);
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      markersLayerRef.current = null;
    };
  }, []);

  // Switch tile layer when baseLayer changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }
    const cfg = TILE_CONFIG[baseLayer];
    const layer = L.tileLayer(cfg.url, {
      maxZoom: cfg.maxZoom,
      attribution: cfg.attribution,
    });
    layer.addTo(map);
    tileLayerRef.current = layer;
  }, [baseLayer]);

  // Re-invalidate map size when toggling campus mode or sheet collapse
  useEffect(() => {
    if (chip !== "campus" && mapRef.current) {
      window.setTimeout(() => mapRef.current?.invalidateSize(), 60);
    }
  }, [chip, sheetCollapsed]);

  // Render markers on Leaflet layer
  useEffect(() => {
    const group = markersLayerRef.current;
    const map = mapRef.current;
    if (!group || !map) return;
    group.clearLayers();

    // Pulsing blue GPS dot for current location
    const gpsIcon = L.divIcon({
      className: "vn-lmap-gps-wrap",
      html: `<div class="vn-lmap-gps-pulse"></div><div class="vn-lmap-gps-dot"></div>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11],
    });
    L.marker(currentOrigin, { icon: gpsIcon, interactive: false, zIndexOffset: 900 }).addTo(group);

    for (const loc of visiblePins) {
      const cat = CATEGORY_META[loc.category];
      const isSelected = loc.id === selectedId;
      const showLabel = isSelected || Boolean(loc.featured);
      const shortName = loc.name.replace(mapSettings.shortNamePrefix, "");
      const pinClass = [
        "vn-lmap-pin",
        loc.isStorySpot ? "is-story" : "is-ref",
        isSelected ? "is-selected" : "",
      ]
        .filter(Boolean)
        .join(" ");

      const html = `
        <div class="${pinClass}" style="--pin-color:${cat.color}">
          <span class="vn-lmap-pin-dot">${cat.icon}</span>
          ${showLabel ? `<span class="vn-lmap-pin-tag">${escapeHtml(shortName)}</span>` : ""}
        </div>
      `;

      const icon = L.divIcon({
        className: "vn-lmap-marker-host",
        html,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });

      const marker = L.marker([loc.lat, loc.lng], {
        icon,
        zIndexOffset: isSelected ? 1000 : loc.featured ? 500 : loc.isStorySpot ? 300 : 100,
      });

      marker.on("click", () => {
        setSelectedId(loc.id);
        setSheetCollapsed(false);
        setSearchFocused(false);
        map.flyTo([loc.lat, loc.lng], Math.max(map.getZoom(), 14), { duration: 0.45 });
      });

      marker.addTo(group);
    }
  }, [visiblePins, selectedId, currentOrigin]);

  function flyToPoint(lat: number, lng: number, zoom = 14) {
    mapRef.current?.flyTo([lat, lng], zoom, { duration: 0.5 });
  }

  function handleSelectChip(next: FilterChip) {
    setChip(next);
    setSearchFocused(false);
    if (next === "campus") {
      const match = payload?.campusSpots.find(s => s.gamePlace === currentPlace) ?? payload?.campusSpots[0];
      if (match) setSelectedId(match.id);
      setSheetCollapsed(false);
      return;
    }
    if (next === "extraArea") {
      flyToPoint(...mapSettings.extraArea.center, 11);
    } else if (next === "all") {
      flyToPoint(...mapSettings.center, 12);
    }
  }

  function handlePickSearchResult(item: WorldMapLocation) {
    setQuery("");
    setSearchFocused(false);
    setSelectedId(item.id);
    setSheetCollapsed(false);
    if (item.area === "school" && item.id !== mapSettings.campusId) {
      setChip("campus");
    } else {
      if (chip === "campus") setChip("all");
      flyToPoint(item.lat, item.lng, 15);
    }
  }

  const canTravel = Boolean(selected?.gamePlace && exits.includes(selected.gamePlace) && !busy);
  const isHere = Boolean(
    selected &&
      (selected.gamePlace === currentPlace ||
        (selected.id === mapSettings.campusId && mapSettings.rooms.includes(currentPlace))),
  );
  const distanceText = selected
    ? isHere
      ? "你当前正位于此处"
      : formatDistanceEta(haversineKm(currentOrigin[0], currentOrigin[1], selected.lat, selected.lng))
    : "";

  return (
    <div className={`vn-phone-app vn-phone-maps-app is-layer-${baseLayer}`}>
      {/* Full-bleed Map Viewport */}
      <div className="vn-maps-stage">
        <div
          ref={mapHostRef}
          className={`vn-maps-leaflet ${chip === "campus" ? "is-hidden" : ""}`}
        />

        {/* Floating Top Search + Category Chips (Real Maps App Style) */}
        <div className="vn-maps-overlay-top">
          <div className="vn-maps-search-row">
            <button
              type="button"
              className="vn-maps-float-back"
              onClick={onBack}
              aria-label="返回主屏幕"
              title="返回主屏幕"
            >
              ‹
            </button>
            <div className="vn-maps-search-box">
              <span className="vn-maps-search-ico" aria-hidden="true">⌕</span>
              <input
                type="text"
                className="vn-maps-search-input"
                placeholder={`搜索${mapSettings.region}地点或车站`}
                value={query}
                onFocus={() => setSearchFocused(true)}
                onChange={e => setQuery(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="vn-maps-search-clear"
                  aria-label="清空搜索"
                  onClick={() => setQuery("")}
                >
                  ×
                </button>
              )}
            </div>
          </div>

          {/* Live Search Dropdown */}
          {searchFocused && searchResults.length > 0 && (
            <div className="vn-maps-search-drop">
              {searchResults.map(item => {
                const cat = CATEGORY_META[item.category];
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="vn-maps-search-item"
                    onClick={() => handlePickSearchResult(item)}
                  >
                    <span className="vn-maps-search-dot" style={{ background: cat.color }}>
                      {cat.icon}
                    </span>
                    <span className="vn-maps-search-text">
                      <strong>{item.name}</strong>
                      <small>{item.address}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Category Filter Chips */}
          <div className="vn-maps-chips" role="tablist" aria-label="地点分类">
            {FILTER_CHIPS.map(c => (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={chip === c.id}
                className={`vn-maps-chip ${chip === c.id ? "is-active" : ""}`}
                onClick={() => handleSelectChip(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        {/* Floating Right Controls (when map visible) */}
        {chip !== "campus" && (
          <div className="vn-maps-float-controls">
            <button
              type="button"
              className="vn-maps-ctrl-btn"
              title={`切换底图（当前：${TILE_CONFIG[baseLayer].label}）`}
              aria-label="切换地图样式"
              onClick={() => setBaseLayer(prev => (prev === "gsi" ? "voyager" : "gsi"))}
            >
              🗺
            </button>
            <button
              type="button"
              className="vn-maps-ctrl-btn"
              title="定位到当前位置"
              aria-label="定位到当前位置"
              onClick={() => {
                setSelectedId(mapSettings.campusId);
                flyToPoint(currentOrigin[0], currentOrigin[1], 14);
              }}
            >
              ⌖
            </button>
            <button
              type="button"
              className="vn-maps-ctrl-btn"
              aria-label="放大"
              onClick={() => mapRef.current?.zoomIn()}
            >
              +
            </button>
            <button
              type="button"
              className="vn-maps-ctrl-btn"
              aria-label="缩小"
              onClick={() => mapRef.current?.zoomOut()}
            >
              −
            </button>
          </div>
        )}

        {/* Tile Attribution Pill */}
        {chip !== "campus" && (
          <div className="vn-maps-attrib">
            {TILE_CONFIG[baseLayer].label} · {TILE_CONFIG[baseLayer].attribution}
          </div>
        )}

        {/* Campus Indoor Floor Directory (when "校内" chip active) */}
        {chip === "campus" && (
          <div className="vn-maps-campus-overlay">
            <div className="vn-maps-campus-banner">
              <strong>{schoolName} · 校内导览</strong>
              <span>当前：{currentPlace}</span>
            </div>
            <div className="vn-maps-campus-scroll">
              {(payload?.campusSpots ?? []).map(spot => {
                const active = selectedId === spot.id;
                const here = spot.gamePlace === currentPlace;
                const reachable = Boolean(spot.gamePlace && exits.includes(spot.gamePlace));
                return (
                  <button
                    key={spot.id}
                    type="button"
                    className={`vn-maps-campus-item ${active ? "is-selected" : ""} ${here ? "is-here" : ""}`}
                    onClick={() => {
                      setSelectedId(spot.id);
                      setSheetCollapsed(false);
                    }}
                  >
                    <div className="vn-maps-campus-head">
                      <strong>{spot.name}</strong>
                      {here && <span className="vn-maps-badge is-here">当前位置</span>}
                      {!here && reachable && <span className="vn-maps-badge is-go">可前往</span>}
                    </div>
                    <span className="vn-maps-campus-sub">{spot.subtitle}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Realistic Bottom Drawer Card */}
      <div className={`vn-maps-sheet ${sheetCollapsed ? "is-collapsed" : ""}`}>
        <button
          type="button"
          className="vn-maps-sheet-grab"
          aria-label={sheetCollapsed ? "展开地点详情" : "收起地点详情"}
          onClick={() => setSheetCollapsed(c => !c)}
        >
          <span />
        </button>

        {loading && !selected ? (
          <div className="vn-maps-empty">正在加载{mapSettings.region}地图数据…</div>
        ) : selected ? (
          <>
            <div className="vn-maps-sheet-head">
              <div className="vn-maps-sheet-main">
                <div className="vn-maps-sheet-meta">
                  <span
                    className="vn-maps-area-tag"
                    style={{ background: CATEGORY_META[selected.category].color }}
                  >
                    {CATEGORY_META[selected.category].label}
                  </span>
                  {selected.isStorySpot && <span className="vn-maps-story-pill">标注地点</span>}
                  {isHere && <span className="vn-maps-here-pill">当前位置</span>}
                </div>
                <h4 className="vn-maps-sheet-title">{selected.name}</h4>
                <div className="vn-maps-proto">{selected.subtitle}</div>
              </div>

              <div className="vn-maps-sheet-actions">
                {canTravel && selected.gamePlace ? (
                  <button
                    type="button"
                    className="vn-maps-go-btn"
                    disabled={busy}
                    onClick={() => void onMove(selected.gamePlace!)}
                  >
                    前往此处
                  </button>
                ) : selected.id === mapSettings.campusId ? (
                  <button
                    type="button"
                    className="vn-maps-sub-btn"
                    onClick={() => handleSelectChip(chip === "campus" ? "all" : "campus")}
                  >
                    {chip === "campus" ? "返回地图" : "校内导览"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="vn-maps-sub-btn"
                    onClick={() => {
                      if (chip === "campus") setChip("all");
                      flyToPoint(selected.lat, selected.lng, 15);
                    }}
                  >
                    定位视角
                  </button>
                )}
              </div>
            </div>

            {!sheetCollapsed && (
              <div className="vn-maps-sheet-body">
                <div className="vn-maps-info-row">
                  <span className="vn-maps-info-ico">📍</span>
                  <span>{selected.address}</span>
                </div>
                <div className="vn-maps-info-row">
                  <span className="vn-maps-info-ico">🚆</span>
                  <span>{selected.stationHint}</span>
                </div>
                <div className="vn-maps-info-row is-accent">
                  <span className="vn-maps-info-ico">🧭</span>
                  <span>{distanceText}</span>
                </div>
                <p className="vn-maps-desc">{selected.description}</p>
                <div className="vn-maps-coords-foot">
                  GPS {selected.lat.toFixed(4)}°N, {selected.lng.toFixed(4)}°E
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="vn-maps-empty">点击地图上的标记查看地点信息。</div>
        )}
      </div>
    </div>
  );
}
