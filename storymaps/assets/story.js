/* Rebuilt ArcGIS StoryMaps renderer.
 * Reads a captured StoryMaps JSON (nodes/resources/actions) and renders it with MapLibre GL and Chart.js.
 */
(function () {
  "use strict";

  const PARAMS = new URLSearchParams(location.search);
  const SLUG = document.body.dataset.story || PARAMS.get("s");
  const PREVIEW = PARAMS.has("preview") && window.parent !== window ? window.parent.EDITOR_PREVIEW : null;
  let LANG = document.documentElement.lang || "el";
  const TR = {
    el: { home: "Αρχική", loading: "Φόρτωση…", note: "Αναδημοσίευση της αρχικής ιστορίας ArcGIS StoryMaps με ανοιχτά εργαλεία (MapLibre GL, Chart.js). Οι χάρτες διαβάζουν τα αρχικά δεδομένα του έργου." },
    en: { home: "Home", loading: "Loading…", note: "Republished from the original ArcGIS StoryMaps story with open tools (MapLibre GL, Chart.js). The maps read the project's original data." }
  };
  let T = TR[LANG] || {};
  const NOTE_HRI_TR = {
    el: " Τα rasters 20×20 m (LST, NDVI, πληθυσμός, HRI) υπολογίστηκαν ξανά για το καλοκαίρι 2023 με την ίδια μεθοδολογία (Landsat 8/9 C2 L2, Sentinel-2 L2A, WorldPop 2020) και αναπαράγουν τις αρχικές τιμές ανά γειτονιά (r = 0,98–0,99).",
    en: " The 20×20 m rasters (LST, NDVI, population, HRI) were recomputed for summer 2023 with the same method (Landsat 8/9 C2 L2, Sentinel-2 L2A, WorldPop 2020) and reproduce the original neighbourhood values (r = 0.98–0.99)."
  };
  let NOTE_HRI = NOTE_HRI_TR[LANG];

  const BASEMAP = {
    version: 8,
    sources: {
      basemap: {
        type: "raster", tileSize: 256, maxzoom: 16,
        tiles: ["https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"],
        attribution: "Esri, HERE, Garmin, © OpenStreetMap contributors"
      },
      labels: {
        type: "raster", tileSize: 256, maxzoom: 16,
        tiles: ["https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}"]
      }
    },
    layers: [{ id: "background", type: "background", paint: { "background-color": "#eef1f0" } }, { id: "basemap", type: "raster", source: "basemap" },
      { id: "labels", type: "raster", source: "labels" }]
  };
  const ROUTE_COLORS = ["#1f77b4", "#ff7f0e", "#2ca02c", "#d62728", "#9467bd", "#8c564b", "#e377c2", "#17becf", "#bcbd22", "#393b79", "#ad494a", "#637939", "#7b4173", "#3182bd", "#e6550d", "#31a354"];

  let S, MAPS, RASTERS, INDEX;
  const geojsonCache = {};
  const nodeMaps = {};        // nodeId -> controller {apply(mapData)}
  const slideRegistry = {};   // immersive-slide nodeId -> {sidecar, index}

  // ------------------------------------------------------------------ helpers
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const node = id => S.nodes[id];
  const res = id => S.resources[id];
  const src = rid => { const r = res(rid); return r && r.data && r.data.src; };
  const mercToLL = (x, y) => [x / 20037508.34 * 180, Math.atan(Math.exp(y / 20037508.34 * Math.PI)) * 360 / Math.PI - 90];

  function richText(html) {
    if (!html) return "";
    return html
      .replace(/<span class="sm-text-color-([0-9a-fA-F]{6})">/g, '<span style="color:#$1">')
      .replace(/<span data-action-type="map-action" id="(a-[\w-]+)">/g, '<span class="map-action" data-action="$1" role="button" tabindex="0">')
      // newer StoryMaps mark map actions as text-style actions: make them clickable when an action exists
      .replace(/<span data-action-type="text-style-action" id="(a-[\w-]+)">/g, (m, id) =>
        (S && (S.actions || []).some(a => a.data && a.data.actionId === id)) ? `<span class="map-action" data-action="${id}" role="button" tabindex="0">` : "<span>")
      .replace(/<a /g, '<a target="_blank" rel="noopener" ');
  }
  function sizeClass(n) {
    const sz = (n.config || {}).size;
    return sz === "full" ? "full" : sz === "wide" ? "wide" : sz === "small" ? "small" : "";
  }
  function strip(html) { const d = el("div"); d.innerHTML = html || ""; return d.textContent.trim(); }
  async function getJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error(url + " " + r.status); return r.json(); }

  function lightbox(url) {
    const lb = el("div", "lightbox"); const im = el("img"); im.src = url; lb.appendChild(im);
    lb.addEventListener("click", () => lb.remove()); document.body.appendChild(lb);
  }

  // ------------------------------------------------------------------ media elements
  function imageEl(n) {
    const d = n.data || {};
    const url = src(d.expressImage) || src(d.image);
    const fig = el("figure");
    if (!url) return fig;
    const im = el("img"); im.loading = "lazy"; im.src = url; im.alt = strip(d.alt || d.caption || "");
    if (d.isExpandable !== false) { im.classList.add("expandable"); im.addEventListener("click", () => lightbox(url)); }
    fig.appendChild(im);
    if (d.caption || d.attribution) {
      fig.appendChild(el("figcaption", null, richText(d.caption || "") + (d.attribution ? `<span class="credit">${richText(d.attribution)}</span>` : "")));
    }
    return fig;
  }
  function videoEl(n, opts) {
    const d = n.data || {};
    const v = el("video");
    v.src = src(d.video); v.poster = src(d.thumbnail) || "";
    v.playsInline = true; v.preload = "metadata";
    if (opts && opts.background) { v.muted = true; v.loop = true; v.autoplay = true; v.setAttribute("muted", ""); }
    else { v.controls = true; }
    if (d.alt) v.setAttribute("aria-label", d.alt);
    return v;
  }
  function embedEl(n) {
    const d = n.data || {};
    const fig = el("figure");
    const m = (d.url || "").match(/(?:v=|youtu\.be\/|embed\/)([\w-]{11})/);
    if (m) {
      const w = el("div", "embed-wrap");
      w.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${m[1]}" title="${(d.title || "").replace(/"/g, "&quot;")}" allow="accelerometer; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"></iframe>`;
      fig.appendChild(w);
    } else {
      fig.appendChild(el("p", null, `<a href="${d.url}" target="_blank" rel="noopener">${d.title || d.url}</a>`));
    }
    if (d.caption) fig.appendChild(el("figcaption", null, richText(d.caption)));
    return fig;
  }

  // ------------------------------------------------------------------ charts
  function chartEl(n) {
    const box = el("div", "chart-block"); const cv = el("canvas"); box.appendChild(cv);
    const cfg = n.data.chartConfig;
    if (!cfg || !window.Chart) { box.textContent = n.data.chartTitle || ""; return box; }
    const layer = cfg.iLayer.featureCollection.layers ? cfg.iLayer.featureCollection.layers[0] : cfg.iLayer.featureCollection;
    const rows = layer.featureSet.features.map(f => f.attributes);
    const x = cfg.series[0].x;
    const rgba = c => c ? `rgba(${c[0]},${c[1]},${c[2]},${(c[3] == null ? 255 : c[3]) / 255})` : "#087a96";
    const datasets = cfg.series.map(s => ({ label: s.name, data: rows.map(r => r[s.y]), backgroundColor: rgba(s.fillSymbol && s.fillSymbol.color) }));
    const title = (cfg.title && cfg.title.content && cfg.title.content.text) || n.data.chartTitle || "";
    requestAnimationFrame(() => new Chart(cv, {
      type: "bar",
      data: { labels: rows.map(r => r[x]), datasets },
      options: {
        responsive: true, maintainAspectRatio: false, indexAxis: cfg.rotated ? "y" : "x",
        plugins: { title: { display: !!title, text: title, font: { family: "Noto Sans", size: 16, weight: "bold" }, color: "#002625" },
          legend: { position: "bottom", labels: { font: { family: "Noto Sans" } } } },
        scales: { x: { ticks: { font: { family: "Noto Sans" } } }, y: { beginAtZero: true, ticks: { font: { family: "Noto Sans" } } } }
      }
    }));
    return box;
  }

  function tableEl(n) {
    const d = n.data; const t = el("table", "data");
    for (let r = 0; r < d.numRows; r++) {
      const tr = el("tr");
      for (let c = 0; c < d.numColumns; c++) {
        const cell = ((d.cells || {})[r] || {})[c] || {};
        const td = el("td", null, richText(cell.value || ""));
        if (cell.textAlignment) td.style.textAlign = cell.textAlignment;
        tr.appendChild(td);
      }
      t.appendChild(tr);
    }
    return t;
  }

  // ------------------------------------------------------------------ maps
  async function loadGeoJSON(name) {
    if (!geojsonCache[name]) {
      geojsonCache[name] = getJSON(`data/${name}.json`).then(gj => {
        if (name.endsWith("_routes")) {   // stable colour per route, for categorical route symbols
          const names = [...new Set(gj.features.map(f => String(f.properties.Name)))].sort();
          gj.features.forEach(f => { f.properties._c = ROUTE_COLORS[names.indexOf(String(f.properties.Name)) % ROUTE_COLORS.length]; });
        }
        return gj;
      });
    }
    return geojsonCache[name];
  }

  function resolveStyle(def) {
    let st = def.style;
    if (typeof st === "string") st = Object.assign({}, MAPS.styles[st]);
    else st = Object.assign({}, st || {});
    if (def.field) st.field = def.field;
    if (def.legend) st.legend = def.legend;
    return st;
  }
  function classExpr(st) {
    const e = ["match", ["get", st.field]];
    st.stops.forEach(([v, c]) => e.push(v, c));
    e.push("rgba(0,0,0,0)");
    return e;
  }
  function rampExpr(st) {
    const e = ["interpolate", ["linear"], ["get", st.field]];
    st.colors.forEach((c, i) => e.push(st.min + (st.max - st.min) * i / (st.colors.length - 1), c));
    return e;
  }

  // Build MapLibre layers for one story layer title. Returns array of maplibre layer ids.
  async function ensureLayer(map, mapId, title) {
    const def = (MAPS.maps[mapId] || {}).layers ? MAPS.maps[mapId].layers[title] : null;
    if (!def || def.basemap) return [];
    const base = `${mapId}|${title}`;
    if (map.getLayer(base + "#0")) return map.__lyr[base];
    const ids = [];
    if (def.raster) {
      const r = RASTERS[def.raster];
      if (!map.getSource("r:" + def.raster)) map.addSource("r:" + def.raster, r.tiles
        ? { type: "raster", tiles: [new URL(r.tiles, location.href).href.replace(/%7B/g, "{").replace(/%7D/g, "}")], tileSize: 256, minzoom: r.minzoom, maxzoom: r.maxzoom, bounds: r.bounds }
        : { type: "image", url: r.url, coordinates: r.coordinates });
      map.addLayer({ id: base + "#0", type: "raster", source: "r:" + def.raster, paint: { "raster-opacity": 0.88, "raster-resampling": "nearest" } });
      ids.push(base + "#0");
    } else {
      const gj = await loadGeoJSON(def.source);
      if (!map.getSource("g:" + def.source)) map.addSource("g:" + def.source, { type: "geojson", data: gj });
      if (map.getLayer(base + "#0")) return map.__lyr[base];
      const st = resolveStyle(def);
      const geomType = gj.features[0] ? gj.features[0].geometry.type : "Point";
      const common = { source: "g:" + def.source };
      if (def.filter) common.filter = def.filter;
      if (/Polygon/.test(geomType) && st.type !== "outline") {
        const color = st.type === "class" ? classExpr(st) : st.type === "ramp" ? rampExpr(st) : (st.color || "#087a96");
        map.addLayer(Object.assign({ id: base + "#0", type: "fill", paint: { "fill-color": color, "fill-opacity": st.opacity || 0.82 } }, common));
        map.addLayer(Object.assign({ id: base + "#1", type: "line", paint: { "line-color": "#ffffff", "line-width": 0.6, "line-opacity": 0.8 } }, common));
        ids.push(base + "#0", base + "#1");
      } else if (st.type === "outline") {
        map.addLayer(Object.assign({ id: base + "#0", type: "fill", paint: { "fill-color": st.fill || "rgba(0,0,0,0)" } }, common));
        map.addLayer(Object.assign({ id: base + "#1", type: "line", paint: { "line-color": st.color, "line-width": st.width || 2 } }, common));
        ids.push(base + "#0", base + "#1");
      } else if (/LineString/.test(geomType)) {
        const color = st.type === "route" ? ["get", "_c"] : st.color;
        map.addLayer(Object.assign({ id: base + "#0", type: "line", layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": color, "line-width": ["interpolate", ["linear"], ["zoom"], 9, (st.width || 2) * 0.6, 14, (st.width || 2) * 1.6], "line-opacity": 0.9 } }, common));
        ids.push(base + "#0");
      } else {
        const r = st.radius || 4;
        map.addLayer(Object.assign({ id: base + "#0", type: "circle", paint: {
          "circle-color": st.color || "#087a96", "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, Math.max(1.5, r * 0.6), 14, r * 1.5],
          "circle-stroke-color": st.stroke || "#fff", "circle-stroke-width": st.type === "square" ? 2 : 1 } }, common));
        ids.push(base + "#0");
      }
      ids.forEach(id => map.on("click", id, e => popup(map, e, def.source)));
      ids.forEach(id => { map.on("mouseenter", id, () => map.getCanvas().style.cursor = "pointer"); map.on("mouseleave", id, () => map.getCanvas().style.cursor = ""); });
    }
    map.__lyr = map.__lyr || {}; map.__lyr[base] = ids;
    return ids;
  }

  const EN_LABELS = {
    "1 (χαμηλή)": "1 (low)", "5 (υψηλή)": "5 (high)", "LST (κλάση)": "LST (class)", "Έλλειψη πρασίνου (κλάση)": "Lack of green (class)",
    "Αγοραστική δύναμη (κλάση τρωτότητας)": "Purchasing power (vulnerability class)", "Ανεργία (κλάση)": "Unemployment (class)",
    "Γειτονίες Αθήνας (HRI)": "Athens neighbourhoods (HRI)", "Γειτονιές Αθήνας (Αγοραστική δύναμη)": "Athens neighbourhoods (purchasing power)",
    "Γειτονιές Αθήνας (Ανεργία)": "Athens neighbourhoods (unemployment)", "Γειτονιές Αθήνας (Ηλικιωμένοι)": "Athens neighbourhoods (over 60)",
    "Γειτονιές Αθήνας (Κοινωνικοοικονομικοί δείκτες)": "Athens neighbourhoods (socio-economic indicators)", "Γειτονιές Αθήνας (Παιδιά)": "Athens neighbourhoods (children)",
    "Γειτονιές Αθήνας (Πληθυσμός)": "Athens neighbourhoods (population)", "Γειτονιές Αθήνας (Πράσινο)": "Athens neighbourhoods (green)",
    "Γειτονιές Αθήνας (θερμοκρασία)": "Athens neighbourhoods (temperature)", "Δείκτης Θερμικής Ευαλωτότητας": "Heat Vulnerability Index",
    "Κοινωνικοοικονομική τρωτότητα (1-5)": "Socio-economic vulnerability (1-5)", "Μέση LST γειτονιάς (°C)": "Mean neighbourhood LST (°C)",
    "Μέσο NDVI γειτονιάς": "Mean neighbourhood NDVI", "Μεσαίος": "Medium", "Παιδιά έως 14 ετών (κλάση)": "Children up to 14 (class)",
    "Πληθυσμός raster": "Population raster", "Πληθυσμός άνω των 60 (κλάση)": "Population over 60 (class)", "Πολύ υψηλός": "Very high",
    "Πολύ χαμηλός": "Very low", "Πυκνότητα πληθυσμού (κλάση)": "Population density (class)", "Υψηλός": "High", "Χαμηλός": "Low",
    "Επιφανειακή θερμοκρασία (LST)": "Land surface temperature (LST)", "Δείκτης βλάστησης (NDVI)": "Vegetation index (NDVI)",
    "Πληθυσμός (άτομα / 100 m)": "Population (people / 100 m)", "Δείκτης Θερμικού Κινδύνου (HRI)": "Heat Risk Index (HRI)"
  };
  const L = s => (LANG === "en" && EN_LABELS[s]) || s;
  const FIELD_LABELS = {
    el: { name: "Γειτονιά", synoikia: "Συνοικία", dk: "Δημ. Κοινότητα", hvi_label: "Θερμική ευαλωτότητα", hvi: "Δείκτης (1-5)", lst: "Μέση LST (°C)", ndvi: "Μέσο NDVI",
      pop_density: "Πληθυσμός", purchasing_power: "Αγοραστική δύναμη (€)", age_60plus: "Άνω των 60", age_0_14: "Έως 14 ετών", unemployed: "Άνεργοι" },
    en: { name: "Neighbourhood", synoikia: "District", dk: "Municipal community", hvi_label: "Heat vulnerability", hvi: "Index (1-5)", lst: "Mean LST (°C)", ndvi: "Mean NDVI",
      pop_density: "Population", purchasing_power: "Purchasing power (€)", age_60plus: "Over 60", age_0_14: "Up to 14", unemployed: "Unemployed" }
  };
  function popup(map, e, source) {
    const f = e.features && e.features[0]; if (!f) return;
    const p = f.properties; let html = "";
    if (source === "hri_neighbourhoods") {
      const FL = FIELD_LABELS[LANG] || FIELD_LABELS.el;
      html = `<b>${LANG === "en" && p.name_en ? p.name_en : p.name}</b><table>` + ["synoikia", "dk", "hvi_label", "hvi", "lst", "ndvi", "pop_density", "purchasing_power", "age_60plus", "age_0_14", "unemployed"]
        .filter(k => p[k] != null && p[k] !== "" && !(LANG === "en" && (k === "synoikia" || k === "dk"))).map(k => `<tr><td>${FL[k]}</td><td>${p[k]}</td></tr>`).join("") + "</table>";
    } else if (/_routes$/.test(source)) {
      html = `<b>Route ${p.Name}</b><table>` +
        (p.TotalDistance ? `<tr><td>Distance</td><td>${(p.TotalDistance / 1000).toFixed(1)} km</td></tr>` : "") +
        (p.TotalTime ? `<tr><td>Time</td><td>${Math.round(p.TotalTime)} min</td></tr>` : "") +
        (p.OrderCount ? `<tr><td>Students</td><td>${p.OrderCount}</td></tr>` : "") + "</table>";
    } else if (/hotspots/.test(source)) {
      html = `<b>Hot spot analysis</b><table><tr><td>Students</td><td>${p.JOIN_COUNT}</td></tr><tr><td>Gi* z-score</td><td>${(+p.GiZScore).toFixed(2)}</td></tr><tr><td>p-value</td><td>${(+p.GiPValue).toFixed(3)}</td></tr></table>`;
    } else if (p.RouteName) {
      html = `<b>Route ${p.RouteName}</b>` + (p.Sequence != null ? `Stop #${p.Sequence}` : "");
    } else if (p.Name) {
      html = `<b>${p.Name}</b>`;
    } else return;
    new maplibregl.Popup({ maxWidth: "300px" }).setLngLat(e.lngLat).setHTML(html).addTo(map);
  }

  function legendHTML(mapId, titles) {
    const out = [];
    const seen = new Set();
    for (const t of titles) {
      const def = (MAPS.maps[mapId] || {}).layers && MAPS.maps[mapId].layers[t];
      if (!def || def.basemap) continue;
      if (def.raster) {
        const r = RASTERS[def.raster];
        if (seen.has("r" + def.raster)) continue; seen.add("r" + def.raster);
        if (r.classed) {
          const labs = LANG === "el" ? ["Πολύ χαμηλός", "Χαμηλός", "Μεσαίος", "Υψηλός", "Πολύ υψηλός"] : ["Very low", "Low", "Moderate", "High", "Very high"];
          out.push(`<div class="lg-title">${L(r.title)}</div>` + r.palette.map((c, i) => `<div class="lg-row"><span class="sw" style="background:${c}"></span>${labs[i]}</div>`).join(""));
        } else {
          out.push(`<div class="lg-title">${L(r.title)}</div><div class="grad" style="background:linear-gradient(to right,${r.palette.join(",")})"></div><div class="grad-l"><span>${r.min}${r.unit}</span><span>${r.max}${r.unit}</span></div>`);
        }
        continue;
      }
      const st = resolveStyle(def);
      const key = JSON.stringify([st.legend, st.field, def.filter ? "" : "all"]);
      if (seen.has(key)) continue; seen.add(key);
      if (st.type === "class") {
        const stops = def.filter ? st.stops.filter(([v]) => v === def.filter[2]) : st.stops;
        out.push(`<div class="lg-title">${L(st.legend || t)}</div>` + stops.map(([v, c]) => `<div class="lg-row"><span class="sw" style="background:${c}"></span>${st.labels ? L(st.labels[st.stops.findIndex(s => s[0] === v)]) : v}</div>`).join(""));
      } else if (st.type === "ramp") {
        out.push(`<div class="lg-title">${L(st.legend || t)}</div><div class="grad" style="background:linear-gradient(to right,${st.colors.join(",")})"></div><div class="grad-l"><span>${st.min}</span><span>${st.max}</span></div>`);
      } else if (st.type === "route") {
        out.push(`<div class="lg-row"><span class="sw line" style="background:linear-gradient(to right,${ROUTE_COLORS.slice(0, 6).join(",")})"></span>${L(st.legend || t)}</div>`);
      } else if (st.type === "line" || st.type === "outline") {
        out.push(`<div class="lg-row"><span class="sw line" style="background:${st.color}"></span>${L(st.legend || t)}</div>`);
      } else {
        out.push(`<div class="lg-row"><span class="sw dot" style="background:${st.color}"></span>${L(st.legend || t)}</div>`);
      }
    }
    return out.join("");
  }

  // A map controller: one MapLibre map that can be switched between web map nodes / mapData states.
  function createMap(container, opts) {
    const map = new maplibregl.Map({ container, style: BASEMAP, center: [23.74, 37.98], zoom: 11, attributionControl: { compact: true },
      cooperativeGestures: !!(opts && opts.cooperative), fadeDuration: 0 });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    const legend = el("div", "map-legend"); legend.style.display = "none"; container.appendChild(legend);
    const ready = new Promise(r => map.on("load", () => { map.resize(); r(); }));
    let state = null;
    const ctl = {
      map, ready,
      async show(mapId, layers, extent, showLegend, fitPadding) {
        await ready;
        state = { mapId, layers };
        const visible = layers.filter(l => l.visible).map(l => l.title);
        // add needed layers in reverse so the first listed layer is drawn on top (ArcGIS order)
        for (const t of [...visible].reverse()) {
          const ids = await ensureLayer(map, mapId, t);
          ids.forEach(id => map.moveLayer(id));
        }
        if (map.getLayer("labels")) map.moveLayer("labels"); // place names always on top of the data
        if (state.layers !== layers) return; // superseded while loading
        const want = new Set(visible.flatMap(t => (map.__lyr || {})[`${mapId}|${t}`] || []));
        Object.values(map.__lyr || {}).flat().forEach(id => map.setLayoutProperty(id, "visibility", want.has(id) ? "visible" : "none"));
        if (extent) {
          const sw = mercToLL(extent.xmin, extent.ymin), ne = mercToLL(extent.xmax, extent.ymax);
          map.fitBounds([sw, ne], { padding: fitPadding || 20, duration: opts && opts.animate === false ? 0 : 1400, essential: true });
        }
        const lg = legendHTML(mapId, visible);
        legend.innerHTML = lg; legend.style.display = showLegend !== false && lg ? "" : "none";
      }
    };
    return ctl;
  }

  function mapIdOf(n) { const r = res(n.data.map); return (r && r.data.itemId) || n.data.map; }

  function webmapBlock(n) {
    const wrap = el("div", "map-block");
    let ctl = null;
    const show = (layers, extent) => { if (!ctl) ctl = createMap(wrap, { cooperative: true }); return ctl.show(mapIdOf(n), layers, extent, n.data.isShowingLegend !== false); };
    io(wrap, () => show(n.data.mapLayers || defaultLayers(n), n.data.extent));
    nodeMaps[n.id] = { apply: md => show(md.mapLayers || n.data.mapLayers || defaultLayers(n), md.extent) };
    if (n.data.caption) wrap.appendChild(el("div", "map-caption", richText(n.data.caption)));
    const fig = el("figure"); fig.appendChild(wrap);
    return fig;
  }
  function defaultLayers(n) {
    const r = res(n.data.map); return (r && r.data.mapLayers) || [];
  }

  function io(target, cb) { // run once when visible
    const ob = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { ob.disconnect(); cb(); } }, { rootMargin: "200px" });
    ob.observe(target);
  }

  // ------------------------------------------------------------------ swipe
  function swipeBlock(n) {
    const box = el("div", "swipe");
    const ids = [n.data.contents["0"], n.data.contents["1"]];
    const panes = ids.map((id, i) => { const p = el("div", "pane" + (i ? " top" : "")); box.appendChild(p); return p; });
    const handle = el("div", "handle"); box.appendChild(handle);
    const kinds = ids.map(id => node(id).type);
    let ctls = [];
    if (kinds.every(k => k === "webmap")) {
      io(box, async () => {
        ctls = panes.map(p => createMap(p, { cooperative: true, animate: false }));
        ids.forEach((id, i) => { const m = node(id); ctls[i].show(mapIdOf(m), m.data.mapLayers || defaultLayers(m), m.data.extent, i === 1); });
        // keep both maps in sync
        let syncing = false;
        ctls.forEach((c, i) => c.map.on("move", () => {
          if (syncing) return; syncing = true;
          const o = ctls[1 - i].map, m = c.map; o.jumpTo({ center: m.getCenter(), zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch() });
          syncing = false;
        }));
        ids.forEach((id, i) => { const m = node(id); const vis = (m.data.mapLayers || defaultLayers(m)).filter(l => l.visible)
            .map(l => { const d = (MAPS.maps[mapIdOf(m)] || {}).layers || {}; const def = d[l.title]; if (!def || def.basemap) return null;
              return L(def.raster ? RASTERS[def.raster].title : (resolveStyle(def).legend || l.title)); }).filter(Boolean);
          box.appendChild(el("div", "tag " + (i ? "r" : "l"), [...new Set(vis)].join(" + ") || strip(m.data.caption))); });
      });
    } else {
      ids.forEach((id, i) => { const m = node(id); const im = el("img"); im.loading = "lazy"; im.src = src(m.data.expressImage) || src(m.data.image); im.alt = strip(m.data.alt || ""); panes[i].appendChild(im); });
    }
    let dragging = false;
    const setPos = clientX => {
      const r = box.getBoundingClientRect(); const pct = Math.min(98, Math.max(2, (clientX - r.left) / r.width * 100));
      handle.style.left = pct + "%"; panes[1].style.clipPath = `inset(0 0 0 ${pct}%)`;
    };
    handle.addEventListener("pointerdown", e => { dragging = true; handle.setPointerCapture(e.pointerId); });
    handle.addEventListener("pointermove", e => { if (dragging) setPos(e.clientX); });
    handle.addEventListener("pointerup", () => { dragging = false; });
    const fig = el("figure"); fig.appendChild(box);
    return fig;
  }

  // ------------------------------------------------------------------ sidecar (immersive)
  function sidecarBlock(n) {
    const d = n.data || {};
    const floating = false; // floating panels are shown as a separate text column so the page scrolls easily
    const sec = el("section", "sidecar " + (floating ? "floating" : (d.subtype === "docked-panel" || d.subtype === "floating-panel") ? "docked" : "slideshow") + (d.narrativePanelPosition === "end" ? " pos-end" : ""));
    const media = el("div", "sc-media"); const panels = el("div", "sc-panels");
    sec.append(media, panels);
    const slides = n.children.map(id => node(id));
    let mapCtl = null, mapStage = null;
    const stages = [];
    const sc = { sec, slides, active: -1, replaced: {} };

    function mediaNodeOf(i) {
      const s = slides[i];
      const rep = sc.replaced[s.id];
      if (rep) return node(rep);
      return node(s.children.find(c => node(c).type !== "immersive-narrative-panel"));
    }
    function stageFor(i) {
      const m = mediaNodeOf(i); if (!m) return null;
      if (m.type === "webmap") {
        if (!mapStage) { mapStage = el("div", "stage"); media.appendChild(mapStage); mapCtl = createMap(mapStage, { cooperative: true }); }
        return { el: mapStage, run: () => mapCtl.show(mapIdOf(m), m.data.mapLayers || defaultLayers(m), m.data.extent, m.data.isShowingLegend !== false,
          floating && innerWidth > 860 ? { top: 30, bottom: 30, right: 30, left: d.narrativePanelPosition === "end" ? 30 : Math.min(480, innerWidth * 0.36) } : 24) };
      }
      const key = m.id;
      let st = stages.find(s => s.key === key);
      if (!st) {
        const e = el("div", "stage");
        if (m.type === "image") { const im = el("img"); im.src = src(m.data.expressImage) || src(m.data.image); im.alt = strip(m.data.alt || ""); e.appendChild(im); }
        else if (m.type === "video") { e.appendChild(videoEl(m, { background: true })); }
        else if (m.type === "chart") { e.appendChild(chartEl(m)); }
        else if (m.type === "swipe") { e.appendChild(swipeBlock(m)); }
        media.appendChild(e); st = { key, el: e }; stages.push(st);
      }
      return { el: st.el, run: () => {} };
    }
    function activate(i, force) {
      if (i === sc.active && !force) return;
      sc.active = i;
      const st = stageFor(i);
      media.querySelectorAll(".stage").forEach(s => s.classList.toggle("on", st && s === st.el));
      media.querySelectorAll("video").forEach(v => { if (st && st.el.contains(v)) v.play().catch(() => {}); else v.pause(); });
      if (st) st.run();
    }
    sc.activate = activate;

    slides.forEach((s, i) => {
      slideRegistry[s.id] = { sc, index: i };
      const panelNode = s.children.map(node).find(c => c.type === "immersive-narrative-panel");
      const step = el("div", "sc-step"); const panel = el("div", "panel");
      if (panelNode) (panelNode.children || []).forEach(cid => renderInto(panel, cid, true));
      if (!panel.textContent.trim() && !panel.querySelector("img,video,table")) panel.classList.add("empty");
      step.appendChild(panel); panels.appendChild(step);
      const m = s.children.map(node).find(c => c.type === "webmap");
      if (m) nodeMaps[m.id] = { apply: md => { activate(i, true); mapCtl && mapCtl.show(mapIdOf(m), md.mapLayers || m.data.mapLayers, md.extent, true); } };
    });
    const steps = [...panels.children];
    const ob = new IntersectionObserver(es => {
      es.forEach(e => { if (e.isIntersecting) activate(steps.indexOf(e.target)); });
    }, { rootMargin: "-45% 0px -45% 0px" });
    steps.forEach(s => ob.observe(s));
    io(sec, () => activate(0));
    return sec;
  }

  // ------------------------------------------------------------------ generic renderer
  function renderInto(parent, id, inPanel) {
    const n = node(id); if (!n) return; n.id = id;
    const d = n.data || {};
    const sc = sizeClass(n);
    switch (n.type) {
      case "text": {
        const t = d.type || "paragraph";
        if (!d.text || !strip(d.text)) { if (!inPanel) return; return; }
        let e;
        if (t === "bullet-list") e = el("ul", null, richText(d.text));
        else if (t === "numbered-list") e = el("ol", null, richText(d.text));
        else if (t === "quote") e = el("blockquote", null, richText(d.text) + (d.attribution ? `<span class="attr">${richText(d.attribution)}</span>` : ""));
        else if (/^h[1-6]$/.test(t)) e = el(t, null, richText(d.text));
        else e = el("p", null, richText(d.text));
        if (!inPanel) e.classList.add("block"); if (sc && !inPanel) e.classList.add(sc);
        if (d.textAlignment === "center") e.classList.add("center");
        if (d.textSize === "large") e.classList.add("large-text");
        e.id = id; parent.appendChild(e); return;
      }
      case "image": {
        const f = imageEl(n);
        const cfg = n.config || {};
        if (cfg.size === "float") { f.classList.add("float-end"); parent.appendChild(f); return; }
        if (!inPanel) f.classList.add("block"); if (sc) f.classList.add(sc);
        parent.appendChild(f); return;
      }
      case "video": {
        const f = el("figure", inPanel ? "" : "block " + sc); const v = videoEl(n);
        if (d.autoplay) { v.muted = true; v.loop = d.loop !== false; v.autoplay = true; v.setAttribute("muted", ""); }
        f.appendChild(v); if (d.caption || d.alt) f.appendChild(el("figcaption", null, richText(d.caption || d.alt))); parent.appendChild(f); return;
      }
      case "embed": { const f = embedEl(n); f.className = inPanel ? "" : "block " + (sc || "wide"); parent.appendChild(f); return; }
      case "webmap": { const f = webmapBlock(n); f.className = "block " + (sc || "wide"); parent.appendChild(f); return; }
      case "swipe": { const f = swipeBlock(n); f.className = "block " + (sc || "wide"); if (d.caption) f.appendChild(el("figcaption", null, richText(d.caption))); parent.appendChild(f); return; }
      case "chart": { const f = el("figure", "block " + (sc || "wide")); f.appendChild(chartEl(n)); parent.appendChild(f); return; }
      case "table": { const f = el("div", "block " + sc); f.appendChild(tableEl(n)); parent.appendChild(f); return; }
      case "separator": { parent.appendChild(el("div", "clear")); parent.appendChild(el("hr", "separator")); return; }
      case "gallery": {
        const g = el("div", "block gallery " + (sc || "wide"));
        n.children.forEach(cid => { const c = node(cid); const url = src(c.data.expressImage) || src(c.data.image); if (!url) return;
          const im = el("img", "expandable"); im.loading = "lazy"; im.src = url; im.alt = strip(c.data.alt || ""); im.title = strip(c.data.attribution || "");
          im.addEventListener("click", () => lightbox(url)); g.appendChild(im); });
        const fig = el("figure", "block " + (sc || "wide")); g.classList.remove("block"); fig.appendChild(g);
        const credits = [...new Set(n.children.map(cid => node(cid).data.attribution).filter(Boolean))];
        if (d.caption || credits.length) fig.appendChild(el("figcaption", null, richText(d.caption || "") + (credits.length ? `<span class="credit">${credits.map(richText).join(" · ")}</span>` : "")));
        parent.appendChild(fig); return;
      }
      case "timeline": {
        const t = el("div", "block timeline " + sc);
        n.children.forEach(eid => { const ev = el("div", "event"); (node(eid).children || []).forEach(c => renderInto(ev, c, true)); t.appendChild(ev); });
        parent.appendChild(t); return;
      }
      case "immersive": { parent.appendChild(el("div", "clear")); parent.appendChild(sidecarBlock(n)); return; }
      case "button": {
        const w = el("div", "block standard story-button"); const a = el("a", "btn", d.text || "Link");
        a.href = d.link || "#"; a.target = "_blank"; a.rel = "noopener"; w.appendChild(a); parent.appendChild(w); return;
      }
      case "credits": {
        const c = el("section", "credits");
        n.children.forEach(cid => {
          const k = node(cid);
          if (k.type === "attribution") c.appendChild(el("div", "attr-row", `<b>${strip(k.data.content)}</b>${richText(k.data.attribution)}`));
          else renderInto(c, cid, false);
        });
        const isHRI = Object.values(S.nodes).some(x => x.type === "webmap" && /9a7a7c73|655e5124/.test(mapIdOf(x)));
        const isAttica = Object.values(S.nodes).some(x => x.type === "webmap" && /ef883e68/.test(mapIdOf(x)));
        const NOTE_ATTICA = LANG === "el"
          ? " Τα rasters 20×20 m για το λεκανοπέδιο (HRI 2023 και 2021, LST 2015 και 2023, NDVI 2023, πληθυσμός) υπολογίστηκαν ξανά με την ίδια μέθοδο (Landsat 8/9 C2 L2, Sentinel-2 L2A, WorldPop 2020, Ιούλιος-Αύγουστος). Ο πληθυσμός κανονικοποιείται σε όλη την περιοχή, οπότε οι τιμές HRI δεν ταυτίζονται με αυτές της ανάλυσης για τον Δήμο Αθηναίων."
          : " The 20×20 m rasters for the Athens basin (HRI 2023 and 2021, LST 2015 and 2023, NDVI 2023, population) were recomputed with the same method (Landsat 8/9 C2 L2, Sentinel-2 L2A, WorldPop 2020, July-August). Population is normalised over the whole area, so HRI values differ from the Municipality of Athens analysis.";
        c.appendChild(el("div", "rebuild-note", (T.note || "") + (isHRI ? NOTE_HRI : "") + (isAttica ? NOTE_ATTICA : "")));
        parent.appendChild(c); return;
      }
      default:
        (n.children || []).forEach(cid => renderInto(parent, cid, inPanel));
    }
  }

  function coverBlock(n) {
    const d = n.data;
    const sec = el("header", "cover " + (d.type === "sidebyside" ? "sidebyside" : "") + (d.titlePanelVerticalPosition === "top" ? " top" : ""));
    const media = el("div", "cover-media");
    (n.children || []).forEach(cid => { const c = node(cid);
      if (c.type === "video") media.appendChild(videoEl(c, { background: true }));
      else if (c.type === "image") { const im = el("img"); im.src = src(c.data.expressImage) || src(c.data.image); im.alt = ""; media.appendChild(im); } });
    const txt = el("div", "cover-text");
    txt.appendChild(el("h1", null, richText(d.title)));
    if (d.summary) txt.appendChild(el("p", "summary", richText(d.summary)));
    if (d.byline) txt.appendChild(el("div", "byline", richText(d.byline)));
    sec.append(media, txt);
    return sec;
  }

  function headerBar(storyNode, navNode) {
    const h = el("div", "site-header");
    const logo = src(storyNode.data.storyLogoResource);
    const home = el("a", "home", (logo ? `<img src="${logo}" alt="">` : "") + `<span>${T.home}</span>`); home.href = "index.html";
    h.appendChild(home);
    if (navNode) {
      const nav = el("nav");
      navNode.data.links.filter(l => !l.isHidden).forEach(l => {
        const t = node(l.nodeId); if (!t) return;
        const label = l.customText || strip(t.data.text);
        if (!label) return;
        const a = el("a", null, label); a.href = "#" + l.nodeId; nav.appendChild(a);
      });
      h.appendChild(nav);
    }
    const card = (INDEX || []).find(c => c.slug === SLUG);
    if (card && card.translations) {
      const names = { el: "Ελληνικά", en: "English" };
      const sw = el("div", "lang-switch");
      sw.appendChild(el("button", "lang-cur", `🌐 ${LANG.toUpperCase()} <span aria-hidden="true">▾</span>`));
      const menu = el("div", "lang-menu");
      Object.entries(card.translations).forEach(([lg, slug]) => {
        const a = el("a", lg === LANG ? "on" : "", names[lg] || lg); a.href = slug + ".html"; a.lang = lg; menu.appendChild(a);
      });
      sw.appendChild(menu); h.appendChild(sw);
    }
    return h;
  }

  function bindActions() {
    const byId = {};
    (S.actions || []).forEach(a => { byId[a.data.actionId] = a; });
    document.querySelectorAll(".map-action").forEach(span => {
      const a = byId[span.dataset.action]; if (!a) return;
      const run = () => {
        document.querySelectorAll(`.map-action`).forEach(s => { if (s.closest(".panel") === span.closest(".panel")) s.classList.remove("on"); });
        span.classList.add("on");
        if (a.event === "WebMap_UpdateData" && nodeMaps[a.target]) nodeMaps[a.target].apply(a.data.mapData);
        if (a.event === "ImmersiveSlide_ReplaceMedia" && slideRegistry[a.target]) {
          const r = slideRegistry[a.target]; r.sc.replaced[a.target] = a.data.media; r.sc.activate(r.index, true);
        }
      };
      span.addEventListener("click", run);
      span.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); run(); } });
    });
  }

  function navHighlight() {
    const links = [...document.querySelectorAll(".site-header nav a")];
    const targets = links.map(a => document.getElementById(a.getAttribute("href").slice(1))).filter(Boolean);
    const ob = new IntersectionObserver(es => es.forEach(e => {
      if (e.isIntersecting) links.forEach(a => a.classList.toggle("active", a.getAttribute("href") === "#" + e.target.id));
    }), { rootMargin: "-10% 0px -80% 0px" });
    targets.forEach(t => ob.observe(t));
  }

  // ------------------------------------------------------------------ boot
  async function boot() {
    const main = document.querySelector("main");
    main.innerHTML = `<div class="loading">${T.loading}</div>`;
    [S, MAPS, RASTERS, INDEX] = await Promise.all([PREVIEW ? Promise.resolve(PREVIEW()) : getJSON(`data/stories/${SLUG}.json`), getJSON("data/maps.json"), getJSON("data/rasters/rasters.json"), getJSON("data/index.json").catch(() => [])]);
    if (S.lang && S.lang !== LANG) { LANG = S.lang; T = TR[LANG] || T; NOTE_HRI = NOTE_HRI_TR[LANG]; document.documentElement.lang = LANG; }
    Object.entries(S.nodes).forEach(([id, n]) => { n.id = id; });
    const storyNode = node(S.root);
    const kids = storyNode.children.map(id => node(id));
    const coverNode = kids.find(k => k.type === "storycover");
    const navNode = kids.find(k => k.type === "navigation");
    main.innerHTML = "";
    document.body.insertBefore(headerBar(storyNode, navNode), main);
    if (coverNode) main.appendChild(coverBlock(coverNode));
    storyNode.children.forEach(id => { const t = node(id).type; if (t !== "storycover" && t !== "navigation") renderInto(main, id, false); });
    if (S.sourceItem) { // stories that came from the University of Piraeus ArcGIS Online
      main.appendChild(el("div", "origin-note", LANG === "el"
        ? "Η ιστορία αυτή και τα δεδομένα της φιλοξενούνταν αρχικά στο ArcGIS Online του Πανεπιστημίου Πειραιώς. Μετά την ολοκλήρωση των σπουδών μου την αναδημιούργησα με το MapLibre GL, ώστε να παραμένει διαθέσιμη χωρίς να καταναλώνει χώρο."
        : "This story and its data were originally hosted on the University of Piraeus ArcGIS Online. After completing my studies, I recreated it with MapLibre GL so that it stays available without taking up storage space."));
    }
    document.title = strip(coverNode ? coverNode.data.title : "") || document.title;
    bindActions();
    navHighlight();
  }
  boot().catch(e => { document.querySelector("main").innerHTML = `<div class="loading">Error: ${e.message}</div>`; console.error(e); });
})();
