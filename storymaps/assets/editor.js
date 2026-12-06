/* Story editor: edit the story JSON in the browser, preview it live and save it to GitHub. */
(function () {
  "use strict";

  // ------------------------------------------------------------------ state
  let INDEX = [];          // data/index.json
  let MAPS = null;         // data/maps.json
  let story = null;        // story JSON being edited
  let card = null;         // index entry being edited
  let isNew = false;
  let dirty = false;
  const uploads = {};      // "media/<name>" -> data URL (not yet on GitHub)
  const open = new Set();  // expanded block ids

  const $ = s => document.querySelector(s);
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const rid = p => p + "-" + Math.random().toString(36).slice(2, 8);
  const strip = h => { const d = el("div"); d.innerHTML = h || ""; return d.textContent.trim(); };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const N = id => story.nodes[id];
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  };
  const status = (t, cls) => { const s = $("#status"); s.textContent = t || ""; s.className = "status " + (cls || ""); };
  async function getJSON(u) { const r = await fetch(u, { cache: "no-store" }); if (!r.ok) throw new Error(u + " " + r.status); return r.json(); }

  const TYPE_LABEL = {
    storycover: "Εξώφυλλο", text: "Κείμενο", image: "Εικόνα", video: "Βίντεο", embed: "Ενσωμάτωση", webmap: "Χάρτης",
    immersive: "Sidecar", swipe: "Swipe", chart: "Γράφημα", table: "Πίνακας", gallery: "Γκαλερί", timeline: "Χρονολόγιο",
    separator: "Διαχωριστικό", credits: "Πηγές", button: "Κουμπί", expressmap: "Χάρτης σκίτσο"
  };
  const TEXT_TYPES = [["paragraph", "Παράγραφος"], ["h2", "Τίτλος ενότητας"], ["h3", "Υπότιτλος"], ["h4", "Μικρός υπότιτλος"],
    ["quote", "Παράθεμα"], ["bullet-list", "Λίστα"], ["numbered-list", "Αριθμημένη λίστα"]];

  // ------------------------------------------------------------------ preview (story.js reads window.EDITOR_PREVIEW)
  window.EDITOR_PREVIEW = () => {
    const s = JSON.parse(JSON.stringify(story));
    Object.values(s.resources).forEach(r => { if (r.data && uploads[r.data.src]) r.data.src = uploads[r.data.src]; });
    return s;
  };
  let pvTimer = null;
  function refreshPreview(now) {
    clearTimeout(pvTimer);
    pvTimer = setTimeout(() => {
      const f = $("#preview"); const y = (() => { try { return f.contentWindow.scrollY; } catch (e) { return 0; } })();
      f.onload = () => { setTimeout(() => { try { f.contentWindow.scrollTo(0, y); } catch (e) { /* ignore */ } }, 400); };
      f.src = `story.html?preview=1&s=${encodeURIComponent(story.slug)}&t=${Date.now()}`;
    }, now ? 0 : 1200);
  }
  function changed(noPreview) {
    dirty = true;
    status("Μη αποθηκευμένες αλλαγές", "warn");
    store.set("smDraft:" + story.slug, { t: Date.now(), story, card, isNew });
    if (!noPreview) refreshPreview();
  }

  // ------------------------------------------------------------------ helpers on the model
  function parentOf(id) {
    for (const [pid, n] of Object.entries(story.nodes)) if ((n.children || []).includes(id)) return pid;
    return null;
  }
  function removeNode(id) {
    const p = parentOf(id); if (p) N(p).children = N(p).children.filter(c => c !== id);
    const rm = x => { const n = N(x); if (!n) return; (n.children || []).forEach(rm); delete story.nodes[x]; };
    rm(id);
    const nav = navNode(); if (nav) nav.data.links = nav.data.links.filter(l => story.nodes[l.nodeId]);
  }
  function move(id, d) {
    const p = N(parentOf(id)); const i = p.children.indexOf(id); const j = i + d;
    if (j < 0 || j >= p.children.length) return;
    [p.children[i], p.children[j]] = [p.children[j], p.children[i]];
  }
  function navNode() { const r = N(story.root); const id = r.children.find(c => N(c).type === "navigation"); return id ? N(id) : null; }
  function addResource(type, data) { const id = rid("r"); story.resources[id] = { type, data }; return id; }
  function mapResource(itemId) {
    for (const [k, r] of Object.entries(story.resources)) if (r.type === "webmap" && r.data.itemId === itemId) return k;
    const k = "r-" + itemId; story.resources[k] = { type: "webmap", data: { itemId } }; return k;
  }
  function mapIdOf(n) { const r = story.resources[n.data.map]; return (r && r.data.itemId) || n.data.map; }
  function newNode(type, data, extra) { const id = rid("n"); story.nodes[id] = Object.assign({ type, data: data || {} }, extra || {}); return id; }
  function insertAfter(parentId, afterId, id) {
    const p = N(parentId); p.children = p.children || [];
    const i = afterId ? p.children.indexOf(afterId) : -1;
    p.children.splice(i + 1, 0, id);
  }
  function firstMapId() { return Object.keys(MAPS.maps)[0]; }
  function defaultLayersFor(itemId) {
    const defs = (MAPS.maps[itemId] || {}).layers || {};
    return Object.entries(defs).filter(([, d]) => !d.basemap).map(([t], i) => ({ id: "l" + i, title: t, visible: i === 0 }));
  }

  // ------------------------------------------------------------------ block factory
  function makeBlock(kind) {
    switch (kind) {
      case "paragraph": case "h2": case "h3":
        return newNode("text", { type: kind, text: "" });
      case "image": return newNode("image", { image: null, caption: "" }, { config: { size: "wide" } });
      case "webmap": {
        const m = firstMapId();
        return newNode("webmap", { map: mapResource(m), mapLayers: defaultLayersFor(m), isShowingLegend: true, caption: "" }, { config: { size: "wide" } });
      }
      case "separator": return newNode("separator", {});
      case "immersive": {
        const sc = newNode("immersive", { type: "sidecar", subtype: "docked-panel", narrativePanelPosition: "start", narrativePanelSize: "small" }, { children: [] });
        N(sc).children.push(makeSlide());
        return sc;
      }
    }
  }
  function makeSlide(copyMediaFrom) {
    const t = newNode("text", { type: "paragraph", text: "" });
    const panel = newNode("immersive-narrative-panel", { position: "start-top", size: "small", panelStyle: "themed" }, { children: [t] });
    let media;
    if (copyMediaFrom && N(copyMediaFrom)) {
      const src = N(copyMediaFrom);
      media = newNode(src.type, JSON.parse(JSON.stringify(src.data)));
    } else {
      const m = firstMapId();
      media = newNode("webmap", { map: mapResource(m), mapLayers: defaultLayersFor(m), isShowingLegend: true });
    }
    return newNode("immersive-slide", { transition: "fade" }, { children: [media, panel] });
  }

  // ------------------------------------------------------------------ widgets
  function rich(html, onChange, opts) {
    const wrap = el("div", "rich" + (opts && opts.small ? " small" : ""));
    const tb = el("div", "rich-tb");
    const ed = el("div", "rich-ed"); ed.contentEditable = "true"; ed.innerHTML = html || "";
    if (opts && opts.placeholder) ed.dataset.ph = opts.placeholder;
    const cmd = (label, title, fn) => { const b = el("button", null, label); b.type = "button"; b.title = title; b.addEventListener("mousedown", e => { e.preventDefault(); fn(); ed.dispatchEvent(new Event("input")); }); tb.appendChild(b); };
    cmd("<b>B</b>", "Έντονα", () => document.execCommand("bold"));
    cmd("<i>I</i>", "Πλάγια", () => document.execCommand("italic"));
    cmd("🔗", "Σύνδεσμος", () => { const u = prompt("Διεύθυνση συνδέσμου (https://...)"); if (u) document.execCommand("createLink", false, u); });
    cmd("⌫", "Καθαρισμός μορφοποίησης", () => document.execCommand("removeFormat"));
    ed.addEventListener("paste", e => { e.preventDefault(); document.execCommand("insertText", false, (e.clipboardData || window.clipboardData).getData("text/plain")); });
    ed.addEventListener("input", () => onChange(ed.innerHTML.replace(/<br>$/, "")));
    wrap.append(tb, ed);
    return wrap;
  }
  function field(label, input) { const l = el("label", "fld"); l.appendChild(el("span", null, label)); l.appendChild(input); return l; }
  function inp(value, onChange, type) { const i = el("input"); i.type = type || "text"; i.value = value || ""; i.addEventListener("input", () => onChange(i.value)); return i; }
  function sel(options, value, onChange) {
    const s = el("select"); options.forEach(([v, t]) => { const o = el("option", null, esc(t)); o.value = v; s.appendChild(o); });
    s.value = value; s.addEventListener("change", () => onChange(s.value)); return s;
  }
  function btn(label, title, fn, cls) { const b = el("button", cls || "icon", label); b.type = "button"; b.title = title; b.addEventListener("click", e => { e.stopPropagation(); fn(); }); return b; }

  // image upload: resize big photos, keep GIF/PNG as they are when small
  function pickImage(cb) {
    const f = el("input"); f.type = "file"; f.accept = "image/*";
    f.addEventListener("change", async () => {
      const file = f.files[0]; if (!file) return;
      let ext = (file.name.split(".").pop() || "jpg").toLowerCase();
      let url = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
      if (ext !== "gif" && file.size > 600000) {
        const img = await new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = url; });
        const k = Math.min(1, 2000 / Math.max(img.width, img.height));
        const c = el("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        url = c.toDataURL("image/jpeg", 0.85); ext = "jpg";
      }
      const name = "media/" + rid("up").slice(3) + Date.now().toString(36) + "." + ext;
      uploads[name] = url;
      cb(name);
    });
    f.click();
  }
  function imgSrc(resId) { const r = story.resources[resId]; const s = r && r.data && r.data.src; return uploads[s] || s || ""; }

  // ------------------------------------------------------------------ block editors
  function textEditor(n) {
    const box = el("div");
    const isList = t => t === "bullet-list" || t === "numbered-list";
    const toEd = () => isList(n.data.type) ? `<ul>${n.data.text || "<li></li>"}</ul>` : (n.data.text || "");
    const fromEd = h => { if (!isList(n.data.type)) return h; const d = el("div"); d.innerHTML = h; const l = d.querySelector("ul,ol"); return l ? l.innerHTML : `<li>${h}</li>`; };
    let r;
    const row = el("div", "row");
    row.appendChild(sel(TEXT_TYPES, n.data.type || "paragraph", v => {
      const was = isList(n.data.type), now = isList(v);
      if (was && !now) n.data.text = [...(el("ul", null, n.data.text).children)].map(li => li.innerHTML).join("<br>");
      if (!was && now) n.data.text = (n.data.text || "").split(/<br\s*\/?>/).map(t => `<li>${t}</li>`).join("");
      n.data.type = v; changed(); rebuild();
    }));
    row.appendChild(sel([["", "Στοίχιση αριστερά"], ["center", "Στο κέντρο"]], n.data.textAlignment || "", v => { n.data.textAlignment = v || undefined; changed(); }));
    if (n.data.type === "h2" && navNode() && parentOf(n.id) === story.root) {
      const nav = navNode(); const on = nav.data.links.some(l => l.nodeId === n.id && !l.isHidden);
      const cb = el("input"); cb.type = "checkbox"; cb.checked = on;
      cb.addEventListener("change", () => {
        nav.data.links = nav.data.links.filter(l => l.nodeId !== n.id);
        if (cb.checked) {
          const order = N(story.root).children; nav.data.links.push({ nodeId: n.id });
          nav.data.links.sort((a, b) => order.indexOf(a.nodeId) - order.indexOf(b.nodeId));
        }
        changed();
      });
      const l = el("label", "chk"); l.append(cb, document.createTextNode(" Στο μενού")); row.appendChild(l);
    }
    box.appendChild(row);
    const rebuild = () => { if (r) r.remove(); r = rich(toEd(), h => { n.data.text = fromEd(h); changed(); }, { placeholder: "Γράψε εδώ…" }); box.appendChild(r); };
    rebuild();
    return box;
  }

  function sizeRow(n) {
    n.config = n.config || {};
    return field("Πλάτος", sel([["standard", "Κανονικό"], ["wide", "Φαρδύ"], ["full", "Όλη η οθόνη"]], n.config.size || "standard", v => { n.config.size = v; changed(); }));
  }

  function imageEditor(n) {
    const box = el("div");
    const key = n.data.image ? "image" : (n.data.expressImage ? "expressImage" : "image");
    const th = el("div", "thumb");
    const show = () => { const s = imgSrc(n.data[key]); th.innerHTML = s ? `<img src="${s}" alt="">` : `<div class="empty">Χωρίς εικόνα</div>`; };
    show();
    const row = el("div", "row");
    row.appendChild(btn("Αλλαγή εικόνας…", "Ανέβασε εικόνα από τον υπολογιστή", () => pickImage(path => {
      n.data[key] = addResource("image", { src: path, provider: "uploaded" }); show(); changed();
    }), "ghost"));
    row.appendChild(sizeRow(n));
    box.append(th, row);
    box.appendChild(field("Λεζάντα", rich(n.data.caption, h => { n.data.caption = h; changed(); }, { small: true })));
    box.appendChild(field("Περιγραφή για αναγνώστες οθόνης (alt)", inp(n.data.alt, v => { n.data.alt = v; changed(); })));
    return box;
  }

  const EXTENTS = {
    athens: { label: "Δήμος Αθηναίων", b: [23.69, 37.95, 23.80, 38.03] },
    basin: { label: "Λεκανοπέδιο", b: [23.55, 37.85, 23.98, 38.12] },
    attica: { label: "Αττική", b: [22.9, 37.6, 24.2, 38.4] }
  };
  const toMerc = (lon, lat) => [lon * 20037508.34 / 180, Math.log(Math.tan((90 + lat) * Math.PI / 360)) * 20037508.34 / Math.PI];
  function extentFromLL(b) { const a = toMerc(b[0], b[1]), c = toMerc(b[2], b[3]); return { xmin: a[0], ymin: a[1], xmax: c[0], ymax: c[1], spatialReference: { wkid: 102100 } }; }

  function mapEditor(n) {
    const box = el("div");
    const ids = Object.keys(MAPS.maps);
    const lyrBox = el("div", "layers");
    const fillLayers = () => {
      lyrBox.innerHTML = "";
      const id = mapIdOf(n); const defs = (MAPS.maps[id] || {}).layers || {};
      const cur = {}; (n.data.mapLayers || []).forEach(l => { cur[l.title] = l.visible; });
      const list = Object.keys(defs).filter(t => !defs[t].basemap);
      lyrBox.appendChild(el("div", "hint", "Επίπεδα που φαίνονται (το πρώτο ζωγραφίζεται από πάνω):"));
      list.forEach(t => {
        const cb = el("input"); cb.type = "checkbox"; cb.checked = !!cur[t];
        cb.addEventListener("change", () => {
          const ml = n.data.mapLayers = n.data.mapLayers || [];
          const f = ml.find(l => l.title === t);
          if (f) f.visible = cb.checked; else ml.push({ id: rid("l"), title: t, visible: cb.checked });
          changed();
        });
        const l = el("label", "chk"); l.append(cb, document.createTextNode(" " + t)); lyrBox.appendChild(l);
      });
    };
    const row = el("div", "row");
    row.appendChild(field("Χάρτης", sel(ids.map(k => [k, MAPS.maps[k].title || k]), mapIdOf(n), v => {
      n.data.map = mapResource(v); n.data.mapLayers = defaultLayersFor(v); fillLayers(); changed();
    })));
    if (parentOf(n.id) === story.root) row.appendChild(sizeRow(n));
    const leg = el("input"); leg.type = "checkbox"; leg.checked = n.data.isShowingLegend !== false;
    leg.addEventListener("change", () => { n.data.isShowingLegend = leg.checked; changed(); });
    const ll = el("label", "chk"); ll.append(leg, document.createTextNode(" Υπόμνημα")); row.appendChild(ll);
    box.appendChild(row);
    fillLayers(); box.appendChild(lyrBox);
    // view: presets or the view of the small map
    const vrow = el("div", "row");
    vrow.appendChild(el("span", "hint", "Θέα:"));
    Object.values(EXTENTS).forEach(e => vrow.appendChild(btn(e.label, "Ζουμ σε " + e.label, () => { n.data.extent = extentFromLL(e.b); if (mm) mm.fitBounds([[e.b[0], e.b[1]], [e.b[2], e.b[3]]]); changed(); }, "ghost small")));
    let mm = null;
    const mmBox = el("div", "minimap");
    vrow.appendChild(btn("Διάλεξε στον χάρτη…", "Μετακίνησε τον μικρό χάρτη και κράτα τη θέα", () => {
      if (mm) return;
      mmBox.style.display = "block";
      try {
        mm = new maplibregl.Map({ container: mmBox, style: { version: 8, sources: { b: { type: "raster", tileSize: 256, tiles: ["https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"] } }, layers: [{ id: "b", type: "raster", source: "b" }] }, center: [23.74, 37.98], zoom: 10, attributionControl: false });
        const e = n.data.extent; if (e && e.xmin) { const sw = [e.xmin / 20037508.34 * 180, Math.atan(Math.exp(e.ymin / 20037508.34 * Math.PI)) * 360 / Math.PI - 90], ne = [e.xmax / 20037508.34 * 180, Math.atan(Math.exp(e.ymax / 20037508.34 * Math.PI)) * 360 / Math.PI - 90]; mm.fitBounds([sw, ne], { duration: 0 }); }
        const keep = btn("Κράτα αυτή τη θέα", "", () => { const b = mm.getBounds(); n.data.extent = extentFromLL([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]); changed(); status("Η θέα αποθηκεύτηκε", "ok"); }, "primary small keep");
        mmBox.appendChild(keep);
      } catch (err) { mmBox.textContent = "Ο χάρτης χρειάζεται WebGL στον browser."; }
    }, "ghost small"));
    box.append(vrow, mmBox);
    if (parentOf(n.id) === story.root || n.data.caption != null) box.appendChild(field("Λεζάντα", rich(n.data.caption, h => { n.data.caption = h; changed(); }, { small: true })));
    return box;
  }

  function mediaEditor(n) {
    if (n.type === "webmap") return mapEditor(n);
    if (n.type === "image") return imageEditor(n);
    const box = el("div", "hint", `Μέσο τύπου «${TYPE_LABEL[n.type] || n.type}».`);
    return box;
  }

  function sidecarEditor(n) {
    const box = el("div");
    box.appendChild(field("Μορφή", sel([["docked-panel", "Κείμενο δίπλα στο μέσο"], ["floating-panel", "Κείμενο πάνω στο μέσο"], ["slideshow", "Slideshow"]], n.data.subtype, v => { n.data.subtype = v; changed(); })));
    n.children.forEach((sid, i) => {
      const s = N(sid); const media = s.children.map(N).find(c => c.type !== "immersive-narrative-panel");
      const panel = s.children.map(N).find(c => c.type === "immersive-narrative-panel");
      const sb = el("div", "slide");
      const head = el("div", "slide-head", `<b>Διαφάνεια ${i + 1}</b>`);
      head.append(
        btn("↑", "Πάνω", () => { move(sid, -1); changed(); render(); }),
        btn("↓", "Κάτω", () => { move(sid, 1); changed(); render(); }),
        btn("✕", "Διαγραφή διαφάνειας", () => { if (n.children.length > 1 && confirm("Διαγραφή της διαφάνειας;")) { removeNode(sid); changed(); render(); } }));
      sb.appendChild(head);
      const cols = el("div", "slide-cols");
      const left = el("div"); left.appendChild(el("div", "sub", "Κείμενο"));
      if (panel) {
        panel.children.forEach(cid => {
          const c = N(cid);
          const wrap = el("div", "sub-block");
          if (c.type === "text") wrap.appendChild(textEditor(c)); else wrap.appendChild(el("div", "hint", `${TYPE_LABEL[c.type] || c.type}`));
          wrap.appendChild(btn("✕", "Αφαίρεση", () => { removeNode(cid); changed(); render(); }));
          left.appendChild(wrap);
        });
        left.appendChild(btn("+ Παράγραφος", "", () => { panel.children.push(newNode("text", { type: "paragraph", text: "" })); changed(); render(); }, "ghost small"));
      }
      const right = el("div"); right.appendChild(el("div", "sub", "Μέσο"));
      if (media) {
        const sw = el("div", "row");
        sw.appendChild(btn("Χάρτης", "Βάλε χάρτη", () => { const id = makeBlock("webmap"); delete N(id).config; s.children[s.children.indexOf(media.id)] = id; delete story.nodes[media.id]; changed(); render(); }, "ghost small"));
        sw.appendChild(btn("Εικόνα", "Βάλε εικόνα", () => { const id = makeBlock("image"); delete N(id).config; s.children[s.children.indexOf(media.id)] = id; delete story.nodes[media.id]; changed(); render(); }, "ghost small"));
        right.append(sw, mediaEditor(media));
      }
      cols.append(left, right); sb.appendChild(cols);
      box.appendChild(sb);
    });
    box.appendChild(btn("+ Νέα διαφάνεια", "Η νέα διαφάνεια ξεκινά με το ίδιο μέσο με την τελευταία", () => {
      const last = N(n.children[n.children.length - 1]); const lm = last && last.children.map(N).find(c => c.type !== "immersive-narrative-panel");
      n.children.push(makeSlide(lm && lm.id)); changed(); render();
    }, "ghost"));
    return box;
  }

  function coverEditor(n) {
    const box = el("div");
    box.appendChild(field("Τίτλος", rich(n.data.title, h => { n.data.title = h; card.title = strip(h); changed(); }, { small: true })));
    box.appendChild(field("Υπότιτλος", rich(n.data.summary, h => { n.data.summary = h; changed(); }, { small: true })));
    box.appendChild(field("Συντάκτης", inp(strip(n.data.byline), v => { n.data.byline = esc(v); card.byline = v; changed(); })));
    box.appendChild(field("Περιγραφή στην κάρτα της αρχικής", inp(card.summary, v => { card.summary = v; changed(true); })));
    const media = (n.children || []).map(N).find(c => c && (c.type === "image" || c.type === "video"));
    const th = el("div", "thumb");
    const show = () => { const m = (n.children || []).map(N).find(c => c && c.type === "image"); const s = m ? imgSrc(m.data.image || m.data.expressImage) : ""; th.innerHTML = s ? `<img src="${s}" alt="">` : `<div class="empty">${media ? "Βίντεο εξωφύλλου" : "Χωρίς εικόνα"}</div>`; };
    show();
    box.appendChild(th);
    box.appendChild(btn("Αλλαγή εικόνας εξωφύλλου…", "", () => pickImage(path => {
      const r = addResource("image", { src: path, provider: "uploaded" });
      (n.children || []).forEach(c => delete story.nodes[c]);
      n.children = [newNode("image", { image: r })];
      card.image = path; show(); changed();
    }), "ghost"));
    return box;
  }

  function genericEditor(n) {
    const box = el("div");
    box.appendChild(el("div", "hint", "Αυτό το μπλοκ δεν επεξεργάζεται από εδώ. Μπορείς να το μετακινήσεις ή να το διαγράψεις."));
    if (n.data && n.data.caption != null) box.appendChild(field("Λεζάντα", rich(n.data.caption, h => { n.data.caption = h; changed(); }, { small: true })));
    if (n.config && ["video", "embed", "swipe", "chart", "gallery", "table", "timeline"].includes(n.type)) box.appendChild(sizeRow(n));
    return box;
  }

  function summaryOf(n) {
    switch (n.type) {
      case "text": return `<span class="tt">${esc((TEXT_TYPES.find(t => t[0] === n.data.type) || [0, ""])[1])}</span> ${esc(strip(n.data.text).slice(0, 90)) || "<i>κενό</i>"}`;
      case "image": return esc(strip(n.data.caption).slice(0, 80)) || "<i>χωρίς λεζάντα</i>";
      case "webmap": return esc((MAPS.maps[mapIdOf(n)] || {}).title || mapIdOf(n)) + " · " + esc((n.data.mapLayers || []).filter(l => l.visible).map(l => l.title).join(", ").slice(0, 70));
      case "immersive": return `${n.children.length} διαφάνειες`;
      case "storycover": return esc(strip(n.data.title));
      default: return esc(strip((n.data || {}).caption || (n.data || {}).title || "").slice(0, 80));
    }
  }

  function blockCard(id, parentId) {
    const n = N(id); n.id = id;
    const c = el("div", "block" + (open.has(id) ? " open" : ""));
    const head = el("div", "block-head");
    head.appendChild(el("span", "badge t-" + n.type, esc(TYPE_LABEL[n.type] || n.type)));
    head.appendChild(el("span", "sum", summaryOf(n)));
    if (n.type !== "storycover") {
      head.append(
        btn("↑", "Μετακίνηση πάνω", () => { move(id, -1); changed(); render(); }),
        btn("↓", "Μετακίνηση κάτω", () => { move(id, 1); changed(); render(); }),
        btn("✕", "Διαγραφή", () => { if (confirm("Διαγραφή αυτού του μπλοκ;")) { removeNode(id); changed(); render(); } }));
    }
    head.addEventListener("click", () => { open.has(id) ? open.delete(id) : open.add(id); render(); });
    c.appendChild(head);
    if (open.has(id)) {
      const body = el("div", "block-body");
      const ed = { storycover: coverEditor, text: textEditor, image: imageEditor, webmap: mapEditor, immersive: sidecarEditor }[n.type] || genericEditor;
      body.appendChild(ed(n));
      c.appendChild(body);
    }
    return c;
  }

  function adder(parentId, afterId) {
    const a = el("div", "adder");
    const plus = btn("+", "Πρόσθεσε μπλοκ εδώ", () => a.classList.toggle("on"), "plus");
    const menu = el("div", "adder-menu");
    [["paragraph", "Κείμενο"], ["h2", "Τίτλος ενότητας"], ["h3", "Υπότιτλος"], ["image", "Εικόνα"], ["webmap", "Χάρτης"], ["immersive", "Sidecar (κείμενο + χάρτες)"], ["separator", "Διαχωριστικό"]]
      .forEach(([k, t]) => menu.appendChild(btn(t, "", () => { const id = makeBlock(k); insertAfter(parentId, afterId, id); open.add(id); changed(); render(); }, "ghost small")));
    a.append(plus, menu);
    return a;
  }

  function render() {
    const ed = $("#editor"); const y = ed.scrollTop;
    ed.innerHTML = "";
    const root = N(story.root);
    let prev = null;
    root.children.forEach(id => {
      const n = N(id); if (!n || n.type === "navigation") { prev = id; return; }
      ed.appendChild(blockCard(id, story.root));
      ed.appendChild(adder(story.root, id));
      prev = id;
    });
    ed.scrollTop = y;
  }

  // ------------------------------------------------------------------ load / new
  async function loadStory(slug) {
    const draft = store.get("smDraft:" + slug);
    card = JSON.parse(JSON.stringify(INDEX.find(c => c.slug === slug) || { slug }));
    isNew = !INDEX.some(c => c.slug === slug);
    if (draft && confirm("Βρέθηκε μη αποθηκευμένο πρόχειρο για αυτή την ιστορία. Να συνεχίσεις από εκεί;")) {
      story = draft.story; card = draft.card || card; isNew = !!draft.isNew; dirty = true; status("Πρόχειρο", "warn");
    } else {
      if (draft) store.del("smDraft:" + slug);
      story = await getJSON(`data/stories/${slug}.json`); dirty = false; status("");
    }
    open.clear();
    history.replaceState(null, "", "?s=" + slug);
    render(); refreshPreview(true);
  }

  function newStory(f) {
    const slug = f.slug.value.trim();
    if (INDEX.some(c => c.slug === slug)) { alert("Υπάρχει ήδη ιστορία με αυτή τη διεύθυνση."); return; }
    const nodes = {};
    const mk = (type, data, extra) => { const id = rid("n"); nodes[id] = Object.assign({ type, data }, extra || {}); return id; };
    const cover = mk("storycover", { type: "minimal", title: esc(f.title.value), summary: "", byline: "Αλέξανδρος Πανταζής" }, { children: [] });
    const nav = mk("navigation", { links: [] });
    const t = mk("text", { type: "paragraph", text: "" });
    const root = mk("story", { metaSettings: { title: f.title.value } }, { children: [cover, nav, t] });
    story = { slug, lang: f.lang.value, root, nodes, resources: {}, actions: [] };
    card = { slug, title: f.title.value, summary: f.summary.value, lang: f.lang.value, group: f.group.value, image: null, byline: "Αλέξανδρος Πανταζής", page: "story.html?s=" + slug };
    isNew = true;
    const o = el("option", null, esc(card.title) + " (νέα)"); o.value = slug; $("#storySel").appendChild(o); $("#storySel").value = slug;
    open.clear(); open.add(cover); open.add(t);
    changed(); render(); refreshPreview(true);
  }

  // ------------------------------------------------------------------ GitHub
  function ghConf() { return Object.assign({ owner: "alexpantaziss", repo: "portfolio", branch: "main", base: "storymaps", token: "" }, store.get("smGitHub", {})); }
  async function gh(c, method, path, body) {
    const r = await fetch(`https://api.github.com/repos/${c.owner}/${c.repo}${path}`, {
      method, headers: { Authorization: "Bearer " + c.token, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!r.ok) { let m = r.status + ""; try { m += " " + (await r.json()).message; } catch (e) { /* ignore */ } throw new Error(m); }
    return r.json();
  }
  async function saveGitHub() {
    const c = ghConf();
    if (!c.token) { openGh(); return; }
    const btnS = $("#saveBtn"); btnS.disabled = true; status("Αποθήκευση…");
    try {
      const pre = c.base ? c.base.replace(/\/$/, "") + "/" : "";
      const ref = await gh(c, "GET", `/git/ref/heads/${c.branch}`);
      const head = ref.object.sha;
      const commit = await gh(c, "GET", `/git/commits/${head}`);
      const files = [];
      // only uploads still referenced by the story
      const used = new Set(Object.values(story.resources).map(r => r.data && r.data.src).filter(Boolean));
      for (const [path, url] of Object.entries(uploads)) {
        if (!used.has(path)) continue;
        const b = await gh(c, "POST", "/git/blobs", { content: url.split(",")[1], encoding: "base64" });
        files.push({ path: pre + path, mode: "100644", type: "blob", sha: b.sha });
      }
      const clean = JSON.parse(JSON.stringify(story));
      Object.values(clean.nodes).forEach(n => { delete n.id; });
      const sb = await gh(c, "POST", "/git/blobs", { content: JSON.stringify(clean), encoding: "utf-8" });
      files.push({ path: `${pre}data/stories/${story.slug}.json`, mode: "100644", type: "blob", sha: sb.sha });
      // index card (title, summary, image)
      const idx = await getJSON("data/index.json").catch(() => INDEX);
      const cover = Object.values(story.nodes).find(n => n.type === "storycover");
      card.title = strip(cover && cover.data.title) || card.title;
      const i = idx.findIndex(x => x.slug === story.slug);
      if (i >= 0) idx[i] = Object.assign(idx[i], card); else idx.push(card);
      const ib = await gh(c, "POST", "/git/blobs", { content: JSON.stringify(idx, null, 1), encoding: "utf-8" });
      files.push({ path: `${pre}data/index.json`, mode: "100644", type: "blob", sha: ib.sha });
      const tree = await gh(c, "POST", "/git/trees", { base_tree: commit.tree.sha, tree: files });
      const nc = await gh(c, "POST", "/git/commits", { message: `Επεξεργασία ιστορίας: ${card.title}`, tree: tree.sha, parents: [head] });
      await gh(c, "PATCH", `/git/refs/heads/${c.branch}`, { sha: nc.sha });
      INDEX = idx; isNew = false; dirty = false;
      Object.keys(uploads).forEach(k => { if (used.has(k)) { /* keep data URL for preview until reload */ } });
      store.del("smDraft:" + story.slug);
      status("Αποθηκεύτηκε. Online σε 1-2 λεπτά.", "ok");
    } catch (e) {
      status("Σφάλμα: " + e.message, "err");
      if (/401|403|404/.test(e.message)) alert("Το GitHub αρνήθηκε την αποθήκευση (" + e.message + "). Έλεγξε το token και τις ρυθμίσεις (⚙).");
    } finally { btnS.disabled = false; }
  }
  function openGh() {
    const d = $("#ghDlg"); const f = d.querySelector("form"); const c = ghConf();
    ["owner", "repo", "branch", "base", "token"].forEach(k => { f[k].value = c[k] || ""; });
    d.showModal();
    d.onclose = () => { if (d.returnValue === "ok") { const v = {}; ["owner", "repo", "branch", "base", "token"].forEach(k => { v[k] = f[k].value.trim(); }); store.set("smGitHub", v); status("Ρυθμίσεις GitHub αποθηκεύτηκαν", "ok"); } };
  }

  function download() {
    const clean = JSON.parse(JSON.stringify(story)); Object.values(clean.nodes).forEach(n => { delete n.id; });
    const a = el("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(clean, null, 1)], { type: "application/json" }));
    a.download = story.slug + ".json"; a.click();
    if (Object.keys(uploads).length) alert("Οι νέες εικόνες δεν περιλαμβάνονται στο JSON. Για να ανέβουν μαζί, χρησιμοποίησε την «Αποθήκευση στο GitHub».");
  }

  // ------------------------------------------------------------------ boot
  async function boot() {
    [INDEX, MAPS] = await Promise.all([getJSON("data/index.json"), getJSON("data/maps.json")]);
    const s = $("#storySel");
    INDEX.forEach(c => { const o = el("option", null, esc(c.title) + (c.lang ? ` (${c.lang.toUpperCase()})` : "")); o.value = c.slug; s.appendChild(o); });
    s.addEventListener("change", () => { if (dirty && !confirm("Υπάρχουν μη αποθηκευμένες αλλαγές (μένουν ως πρόχειρο). Αλλαγή ιστορίας;")) { s.value = story.slug; return; } loadStory(s.value); });
    $("#newBtn").addEventListener("click", () => {
      const d = $("#newDlg"); const f = d.querySelector("form"); f.reset(); d.showModal();
      f.title.addEventListener("input", () => { if (!f.slug.dataset.touched) f.slug.value = slugify(f.title.value); });
      f.slug.addEventListener("input", () => { f.slug.dataset.touched = "1"; });
      d.onclose = () => { if (d.returnValue === "ok") newStory(f); };
    });
    $("#previewBtn").addEventListener("click", () => refreshPreview(true));
    $("#saveBtn").addEventListener("click", saveGitHub);
    $("#dlBtn").addEventListener("click", download);
    $("#ghBtn").addEventListener("click", openGh);
    window.addEventListener("beforeunload", e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });
    const want = new URLSearchParams(location.search).get("s");
    const first = INDEX.some(c => c.slug === want) ? want : INDEX[0].slug;
    s.value = first; await loadStory(first);
  }
  function slugify(t) {
    const g = { α: "a", ά: "a", β: "v", γ: "g", δ: "d", ε: "e", έ: "e", ζ: "z", η: "i", ή: "i", θ: "th", ι: "i", ί: "i", ϊ: "i", ΐ: "i", κ: "k", λ: "l", μ: "m", ν: "n", ξ: "x", ο: "o", ό: "o", π: "p", ρ: "r", σ: "s", ς: "s", τ: "t", υ: "y", ύ: "y", ϋ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o", ώ: "o" };
    return t.toLowerCase().split("").map(ch => g[ch] != null ? g[ch] : ch).join("").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  }
  boot().catch(e => { $("#editor").innerHTML = `<p class="err">Σφάλμα φόρτωσης: ${esc(e.message)}</p>`; console.error(e); });
})();
