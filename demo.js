// Deskweather site: a live preview of the app's effects on a drawn Mac desktop.
// Pieces fall, settle on the window, the widget, the folders and the Dock, and a
// train or a gust of wind clears the Dock once it fills up, like in the app.
(() => {
  "use strict";

  const canvas = document.getElementById("desk");
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext("2d");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");

  const TAU = Math.PI * 2;
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (list) => list[(Math.random() * list.length) | 0];
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif';

  const LEAF_COLORS = ["#e8743b", "#d9482b", "#f2a541", "#c0612f", "#f6c453", "#b8452a"];
  const PETAL_COLORS = ["#ffc1d6", "#ffb0c8", "#ffd9e6", "#f7a0bf", "#fff0f5"];

  // What each effect looks like. `look` is the pile it leaves (none for rain).
  const EFFECTS = {
    snow:      { count: 170, look: "snow",   glyph: "snow",   weather: "Snow",         temp: -3 },
    rain:      { count: 150, look: null,     glyph: "rain",   weather: "Rain",         temp: 8 },
    storm:     { count: 230, look: null,     glyph: "storm",  weather: "Thunderstorm", temp: 15, lightning: true, dark: 0.24 },
    leaves:    { count: 26,  look: "leaves", glyph: "leaf",   weather: "Breezy",       temp: 9 },
    petals:    { count: 36,  look: "petals", glyph: "flower", weather: "Sunny",        temp: 17 },
    fireflies: { count: 30,  look: null,     glyph: "moon",   weather: "Clear",        temp: 21, dark: 0.42 },
  };

  // How high each pile may grow, as a share of the surface's limit, and how much
  // one landed piece adds (px² at full size).
  const PILES = {
    snow:   { share: 1,    area: (p) => 7 * p.r * p.r, full: 0.72 },
    leaves: { share: 0.45, area: () => 40 * k * k,     full: 0.6 },
    petals: { share: 0.4,  area: () => 32 * k * k,     full: 0.6 },
  };

  let W = 0, H = 0, k = 1, dpr = 1;
  let effectId = "snow";
  let pieces = [];     // the current effect
  let leaving = [];    // the previous effect, fading out
  let clumps = [];     // snow thrown by the train or sliding off an edge
  let blown = [];      // leaves and petals the gust carries away
  let splashes = [];
  let smoke = [];
  let surfaces = [];
  let dock = null;     // the Dock's surface
  let layoutRects = null;
  let cleaner = null;  // the train or the gust, while it runs
  let darkness = 0;
  let flash = 0, flashAgain = 0, nextFlash = 3, bolt = null;
  let deskLayer = null;
  let visible = true, running = false, last = 0;

  const appIcon = new Image();
  appIcon.onload = () => { paintDesk(); if (motion.matches) draw(); };
  appIcon.src = "icon-512.png";

  // ---- Layout -----------------------------------------------------------------

  function layout() {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10) return false;
    W = rect.width;
    H = rect.height;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    k = W / 960;

    const win = { x: 92 * k, y: 118 * k, w: 440 * k, h: 268 * k, r: 12 * k };
    const widget = { x: 596 * k, y: 70 * k, w: 214 * k, h: 108 * k, r: 20 * k };
    const folders = [
      { x: 838 * k, y: 236 * k, w: 58 * k, h: 44 * k, name: "Projects" },
      { x: 838 * k, y: 332 * k, w: 58 * k, h: 44 * k, name: "Photos" },
    ];
    const dockW = 560 * k, dockH = 64 * k;
    const dockRect = { x: (W - dockW) / 2, y: H - dockH - 12 * k, w: dockW, h: dockH, r: 20 * k };
    layoutRects = { win, widget, folders, dock: dockRect };

    surfaces = [
      makeSurface("window", win.x + win.r * 0.6, win.w - win.r * 1.2, win.y, 9 * k),
      makeSurface("widget", widget.x + widget.r * 0.7, widget.w - widget.r * 1.4, widget.y, 7 * k),
      ...folders.map((f) => makeSurface("folder", f.x + 3 * k, f.w - 6 * k, f.y + 6 * k, 5 * k)),
      makeSurface("dock", dockRect.x + dockRect.r * 0.7, dockRect.w - dockRect.r * 1.4, dockRect.y, 17 * k),
    ];
    dock = surfaces[surfaces.length - 1];
    cleaner = null;
    clumps = []; blown = []; splashes = []; smoke = []; leaving = [];
    paintDesk();
    return true;
  }

  // ---- Piles ------------------------------------------------------------------

  function makeSurface(kind, x, w, y, maxH) {
    const step = 2;
    const n = Math.max(3, Math.ceil(w / step));
    const lim = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // Piles round off towards the ends.
      const edge = Math.min(i, n - 1 - i) * step;
      lim[i] = maxH * Math.min(1, 0.2 + (0.8 * edge) / (maxH * 2.4));
    }
    return { kind, x, w, y, maxH, step, n, lim, h: new Float32Array(n), pieces: [],
      look: null, melting: false, fade: 1, spill: 0 };
  }

  const colAt = (s, x) => Math.floor((x - s.x) / s.step);
  function heightAt(s, x) {
    const i = colAt(s, x);
    return i >= 0 && i < s.n ? s.h[i] : 0;
  }

  // Adds `area` px² around x, spread like a small mound.
  function addToPile(s, x, area, look) {
    const share = PILES[look].share;
    const c = Math.round((x - s.x) / s.step);
    const spread = 5;
    const scale = area / (spread * 1.7725 * s.step);
    let overflow = 0;
    for (let d = -spread * 2; d <= spread * 2; d++) {
      const i = c + d;
      if (i < 0 || i >= s.n) continue;
      const want = s.h[i] + scale * Math.exp(-(d * d) / (spread * spread));
      const cap = s.lim[i] * share;
      if (want > cap) { overflow += (want - cap) * s.step; s.h[i] = Math.max(s.h[i], cap); }
      else s.h[i] = want;
    }
    s.look = look;
    // Snow that doesn't fit near an edge slides off in a clump.
    if (look === "snow" && (c < 10 || c > s.n - 11)) {
      s.spill += overflow;
      if (s.spill > 26 * k * k) {
        s.spill = 0;
        const right = c > s.n / 2;
        clumps.push({ x: right ? s.x + s.w - 2 * k : s.x + 2 * k, y: s.y - s.h[right ? s.n - 1 : 0] - 2 * k,
          vx: (right ? 1 : -1) * rand(14, 40) * k, vy: rand(-12, 10) * k, r: rand(2, 3.2) * k });
      }
    }
  }

  // Lets steep steps slide down, so a pile keeps a soft shape.
  function settle(s) {
    const h = s.h, most = 0.7 * s.step;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < s.n - 1; i++) {
        const d = h[i] - h[i + 1];
        if (d > most) { const m = (d - most) * 0.3; h[i] -= m; h[i + 1] += m; }
        else if (d < -most) { const m = (-d - most) * 0.3; h[i] += m; h[i + 1] -= m; }
      }
    }
  }

  function clearPile(s) {
    s.h.fill(0);
    s.pieces = [];
    s.look = null;
    s.melting = false;
    s.fade = 1;
    s.spill = 0;
  }

  function fillShare(s) {
    if (!s.look) return 0;
    const share = PILES[s.look].share;
    let have = 0, room = 0;
    for (let i = 0; i < s.n; i++) { have += s.h[i]; room += s.lim[i] * share; }
    return have / room;
  }

  // ---- Pieces -----------------------------------------------------------------

  // Where a piece starts. "warm": somewhere on screen already (first load).
  // "join": waits above the screen for up to one trip down, so a new effect comes in
  // at an even pace instead of one dense wave (StartDelay in the app).
  // "again": straight back to the top after landing.
  function startY(mode, size) {
    if (mode === "warm") return rand(-size, H);
    if (mode === "join") return -size - rand(0, H);
    return -size - rand(0, 30 * k);
  }

  function spawn(id, mode) {
    switch (id) {
      case "snow": {
        const r = rand(1.1, 3.1) * k;
        return { kind: "snow", r, x: rand(-30 * k, W + 30 * k), y: startY(mode, r),
          vy: (16 + (r / k) * 13) * k * rand(0.85, 1.15), sway: rand(5, 16) * k,
          freq: rand(0.5, 1.3), phase: rand(0, TAU), alpha: rand(0.55, 1), t: rand(0, 10) };
      }
      case "rain":
      case "storm": {
        const storm = id === "storm";
        const len = rand(12, 22) * k;
        return { kind: "rain", len, x: rand(0, W + (storm ? 220 : 110) * k), y: startY(mode, len),
          vy: rand(620, 900) * k * (storm ? 1.12 : 1), vx: (storm ? -160 : -70) * k,
          alpha: rand(0.25, 0.6), w: rand(0.8, 1.3) * k };
      }
      case "leaves":
      case "petals": {
        const leaf = id === "leaves";
        const s = (leaf ? rand(8, 13) : rand(4.6, 7)) * k;
        return { kind: leaf ? "leaf" : "petal", s, x: rand(-40 * k, W + 40 * k), y: startY(mode, s * 2),
          vy: (leaf ? rand(36, 58) : rand(28, 46)) * k, sway: (leaf ? rand(26, 56) : rand(18, 40)) * k,
          freq: rand(0.45, 0.95), phase: rand(0, TAU), rot: rand(0, TAU), spin: rand(-2.4, 2.4),
          color: pick(leaf ? LEAF_COLORS : PETAL_COLORS), t: rand(0, 10) };
      }
      case "fireflies":
        return { kind: "firefly", x: rand(0, W), y: rand(H * 0.18, H * 0.9), heading: rand(0, TAU), turn: 0,
          speed: rand(9, 22) * k, r: rand(1.4, 2.4) * k, blink: rand(0, TAU), blinkSpeed: rand(1.1, 2.1),
          appear: mode === "warm" ? 1 : 0, t: 0 };
    }
    return null;
  }

  function spawnAll(mode) {
    const fx = EFFECTS[effectId];
    const area = (W * H) / (960 * 600);
    const count = Math.round(fx.count * Math.min(1.2, Math.max(0.35, area)));
    const list = [];
    for (let i = 0; i < count; i++) list.push(spawn(effectId, mode));
    return list;
  }

  const bottomOf = (p) => (p.kind === "snow" ? p.y + p.r : p.kind === "rain" ? p.y : p.y + p.s * 0.5);

  function move(p, dt) {
    switch (p.kind) {
      case "snow":
        p.t += dt;
        p.y += p.vy * dt;
        p.x += Math.cos(p.t * p.freq + p.phase) * p.sway * p.freq * dt;
        break;
      case "rain":
        p.y += p.vy * dt;
        p.x += p.vx * dt;
        break;
      case "leaf":
      case "petal": {
        p.t += dt;
        const swing = Math.sin(p.t * p.freq + p.phase);
        p.y += p.vy * dt * (0.75 + 0.45 * Math.abs(swing));
        p.x += Math.cos(p.t * p.freq + p.phase) * p.sway * p.freq * dt + 6 * k * dt;
        p.rot += p.spin * dt;
        break;
      }
      case "firefly": {
        p.t += dt;
        p.appear = Math.min(1, p.appear + dt / 1.5);
        p.turn = (p.turn + rand(-1, 1) * dt * 4) * 0.985;
        p.heading += p.turn * dt;
        // Turn back towards the middle near the top and the bottom.
        const back = p.y < H * 0.16 ? Math.PI / 2 : p.y > H * 0.93 ? -Math.PI / 2 : null;
        if (back !== null) p.heading += Math.atan2(Math.sin(back - p.heading), Math.cos(back - p.heading)) * dt * 2;
        p.x += Math.cos(p.heading) * p.speed * dt;
        p.y += Math.sin(p.heading) * p.speed * dt * 0.7;
        if (p.x < -10 * k) p.x = W + 10 * k;
        if (p.x > W + 10 * k) p.x = -10 * k;
        break;
      }
    }
  }

  // The surface a piece lands on between two of its positions, if any.
  function landing(p, y0, y1) {
    for (const s of surfaces) {
      if (p.x < s.x || p.x > s.x + s.w) continue;
      const top = s.y - heightAt(s, p.x);
      if (y0 > top || y1 < top) continue;
      // The Dock catches everything; other edges about half, the rest falls past.
      if (s !== dock && Math.random() < 0.5) continue;
      return { s, top };
    }
    return null;
  }

  function land(p, hit) {
    const { s, top } = hit;
    if (p.kind === "rain") {
      const drops = 2 + ((Math.random() * 2) | 0);
      for (let i = 0; i < drops; i++) {
        splashes.push({ x: p.x, y: top, vx: rand(-70, 50) * k, vy: rand(-150, -60) * k, life: 0, max: rand(0.25, 0.4) });
      }
      return;
    }
    const look = p.kind === "snow" ? "snow" : p.kind === "leaf" ? "leaves" : "petals";
    if (s.melting || (s.look && s.look !== look)) return;
    if (cleaner && s === dock && p.x >= cleaner.x - 2 * k) return; // the train keeps its own track clear
    addToPile(s, p.x, PILES[look].area(p), look);
    if (look !== "snow") {
      s.pieces.push({ x: p.x, dy: rand(0.5, 3) * k, rot: rand(-0.7, 0.7) + (Math.random() < 0.5 ? 0 : Math.PI),
        s: p.s * 0.9, color: p.color, kind: p.kind });
      const most = s === dock ? 170 : 60;
      if (s.pieces.length > most) s.pieces.shift();
    }
  }

  // ---- Clean-up ----------------------------------------------------------------

  function startCleaner() {
    if (cleaner || !dock) return;
    const look = dock.look || EFFECTS[effectId].look;
    if (!look) return;
    cleaner = look === "snow"
      ? { kind: "train", x: dock.x + dock.w + 8 * k, speed: 92 * k, removed: 0, length: 132 * k, puff: 0 }
      : { kind: "gust", x: dock.x + dock.w + 40 * k, speed: 330 * k, length: 90 * k, t: 0 };
  }

  function stepCleaner(dt) {
    if (!cleaner) {
      if (!dock.melting && dock.look && fillShare(dock) > PILES[dock.look].full) startCleaner();
      return;
    }
    cleaner.x -= cleaner.speed * dt;
    const front = cleaner.x;

    if (cleaner.kind === "train") {
      // The plow takes everything from its nose back along the train and throws some forward.
      const back = front + cleaner.length;
      for (let i = 0; i < dock.n; i++) {
        const cx = dock.x + (i + 0.5) * dock.step;
        if (cx < front - 1 * k || cx > back) continue;
        const h = dock.h[i];
        if (h <= 0) continue;
        cleaner.removed += h * dock.step;
        dock.h[i] = 0;
        if (cx < front + 6 * k && Math.random() < h / (3 * k)) {
          clumps.push({ x: front - rand(0, 3) * k, y: dock.y - h, vx: -cleaner.speed - rand(20, 120) * k,
            vy: rand(-170, -70) * k, r: rand(1.6, 3) * k });
        }
      }
      cleaner.puff -= dt;
      if (cleaner.puff <= 0) {
        cleaner.puff = 0.16;
        smoke.push({ x: front + 12.5 * k, y: dock.y - 30 * k, r: 2.5 * k, a: 0.55 });
      }
      if (back < dock.x - 10 * k) {
        cleaner = null;
        if (fillShare(dock) < 0.02) clearPile(dock);
      }
      return;
    }

    // The gust lifts leaves and petals as it passes and carries them off.
    cleaner.t += dt;
    for (let i = 0; i < dock.n; i++) {
      const cx = dock.x + (i + 0.5) * dock.step;
      if (cx >= front) dock.h[i] = Math.max(0, dock.h[i] - dt * 60 * k);
    }
    dock.pieces = dock.pieces.filter((piece) => {
      if (piece.x < front) return true;
      blown.push({ kind: piece.kind, x: piece.x, y: dock.y - heightAt(dock, piece.x) + piece.dy, s: piece.s,
        color: piece.color, rot: piece.rot, spin: rand(-9, 9), vx: rand(-480, -240) * k, vy: rand(-250, -80) * k });
      return false;
    });
    if (front + cleaner.length < dock.x - 40 * k) {
      cleaner = null;
      clearPile(dock);
    }
  }

  // ---- Update ------------------------------------------------------------------

  function update(dt) {
    if (!dock) return;
    const fx = EFFECTS[effectId];

    for (const p of pieces) {
      const y0 = bottomOf(p);
      move(p, dt);
      if (p.kind === "firefly") continue;
      const hit = landing(p, y0, bottomOf(p));
      if (hit) land(p, hit);
      const gone = p.y - (p.len || p.r || p.s * 2) > H || p.x < -60 * k || p.x > W + 260 * k;
      if (hit || gone) Object.assign(p, spawn(effectId, "again"));
    }

    for (const p of leaving) { move(p, dt); p.fade -= dt; }
    leaving = leaving.filter((p) => p.fade > 0);

    for (const s of surfaces) {
      if (s.melting) {
        s.fade -= dt / 1.4;
        if (s.fade <= 0) clearPile(s);
      } else if (s.look) {
        settle(s);
      }
    }

    stepCleaner(dt);

    for (const c of clumps) {
      const y0 = c.y + c.r;
      c.vy += 900 * k * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      for (const s of surfaces) {
        if (c.x < s.x || c.x > s.x + s.w || s.melting || (s.look && s.look !== "snow")) continue;
        if (cleaner && s === dock && c.x >= cleaner.x) continue;
        const top = s.y - heightAt(s, c.x);
        if (y0 <= top && c.y + c.r >= top) { addToPile(s, c.x, 6 * c.r * c.r, "snow"); c.done = true; break; }
      }
    }
    clumps = clumps.filter((c) => !c.done && c.y < H + 10 * k);

    for (const b of blown) {
      b.vy += 240 * k * dt;
      b.vx *= 1 - 0.5 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.rot += b.spin * dt;
    }
    blown = blown.filter((b) => b.x > -40 * k && b.y < H + 20 * k);

    for (const d of splashes) { d.life += dt; d.vy += 900 * k * dt; d.x += d.vx * dt; d.y += d.vy * dt; }
    splashes = splashes.filter((d) => d.life < d.max);

    for (const m of smoke) { m.r += 7 * k * dt; m.y -= 16 * k * dt; m.x += 22 * k * dt; m.a -= 0.5 * dt; }
    smoke = smoke.filter((m) => m.a > 0);

    darkness += ((fx.dark || 0) - darkness) * Math.min(1, dt * 2);

    if (fx.lightning && !motion.matches) {
      nextFlash -= dt;
      if (nextFlash <= 0) { flash = 1; flashAgain = 0.16; bolt = makeBolt(); nextFlash = rand(4, 9); }
    }
    if (flashAgain > 0) { flashAgain -= dt; if (flashAgain <= 0) flash = Math.max(flash, 0.85); }
    flash = Math.max(0, flash - dt * 3.2);
  }

  function makeBolt() {
    const points = [];
    let x = rand(0.2, 0.8) * W, y = 24 * k;
    const end = rand(0.32, 0.5) * H;
    while (y < end) { points.push([x, y]); x += rand(-12, 12) * k; y += rand(10, 18) * k; }
    points.push([x, y]);
    return points;
  }

  // ---- Drawing: the desktop (repainted only on layout and effect changes) -----

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  function seeded(seed) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function paintDesk() {
    if (!W) return;
    deskLayer = deskLayer || document.createElement("canvas");
    deskLayer.width = canvas.width;
    deskLayer.height = canvas.height;
    const c = deskLayer.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const fx = EFFECTS[effectId];
    const { win, widget, folders, dock: d } = layoutRects;

    // Wallpaper: the icon's night sky.
    let g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#1b2159");
    g.addColorStop(0.55, "#2a2a6c");
    g.addColorStop(1, "#3b2b70");
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
    for (const [x, y, r, color] of [
      [0.14, 0.08, 0.5, "rgba(110,160,255,0.30)"],
      [0.88, 0.96, 0.55, "rgba(255,120,170,0.30)"],
      [0.55, 0.45, 0.4, "rgba(160,120,255,0.14)"],
    ]) {
      g = c.createRadialGradient(x * W, y * H, 0, x * W, y * H, r * W);
      g.addColorStop(0, color);
      g.addColorStop(1, "rgba(0,0,0,0)");
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);
    }
    const r1 = seeded(7);
    for (let i = 0; i < 70; i++) {
      c.fillStyle = `rgba(255,255,255,${0.15 + r1() * 0.5})`;
      c.beginPath();
      c.arc(r1() * W, r1() * H * 0.6, (0.4 + r1() * 0.9) * k, 0, TAU);
      c.fill();
    }
    hills(c, 0.74, "rgba(30,26,80,0.55)", 11);
    hills(c, 0.84, "rgba(20,17,58,0.7)", 23);

    // Menu bar.
    c.fillStyle = "rgba(12,14,44,0.38)";
    c.fillRect(0, 0, W, 24 * k);
    let x = 16 * k;
    c.fillStyle = "rgba(255,255,255,0.9)";
    c.beginPath(); c.arc(x + 4 * k, 12 * k, 4.2 * k, 0, TAU); c.fill();
    x += 20 * k;
    [34, 26, 30, 38, 28].forEach((w, i) => {
      c.fillStyle = i === 0 ? "rgba(255,255,255,0.8)" : "rgba(255,255,255,0.5)";
      roundRect(c, x, 9.5 * k, w * k, 5 * k, 2.5 * k); c.fill();
      x += (w + 14) * k;
    });
    x = W - 16 * k;
    c.fillStyle = "rgba(255,255,255,0.75)";
    roundRect(c, x - 64 * k, 9.5 * k, 64 * k, 5 * k, 2.5 * k); c.fill();
    x -= 84 * k;
    roundRect(c, x - 14 * k, 8 * k, 14 * k, 8 * k, 2.2 * k);
    c.strokeStyle = "rgba(255,255,255,0.75)"; c.lineWidth = 1 * k; c.stroke();
    c.fillRect(x - 12.5 * k, 9.5 * k, 9 * k, 5 * k);
    glyph(c, fx.glyph, x - 34 * k, 12 * k, 6.5 * k, "rgba(255,255,255,0.95)");

    // Widget with the weather now.
    c.save();
    c.shadowColor = "rgba(5,6,30,0.35)"; c.shadowBlur = 24 * k; c.shadowOffsetY = 8 * k;
    roundRect(c, widget.x, widget.y, widget.w, widget.h, widget.r);
    c.fillStyle = "rgba(255,255,255,0.14)"; c.fill();
    c.restore();
    roundRect(c, widget.x, widget.y, widget.w, widget.h, widget.r);
    c.strokeStyle = "rgba(255,255,255,0.2)"; c.lineWidth = 1; c.stroke();
    c.fillStyle = "rgba(255,255,255,0.7)";
    c.font = `600 ${10.5 * k}px ${FONT}`;
    c.fillText("NOW", widget.x + 18 * k, widget.y + 26 * k);
    c.fillStyle = "#fff";
    c.font = `300 ${38 * k}px ${FONT}`;
    const t = fx.temp < 0 ? `−${-fx.temp}°` : `${fx.temp}°`;
    c.fillText(t, widget.x + 16 * k, widget.y + 70 * k);
    c.font = `500 ${13 * k}px ${FONT}`;
    c.fillStyle = "rgba(255,255,255,0.85)";
    c.fillText(fx.weather, widget.x + 18 * k, widget.y + 92 * k);
    glyph(c, fx.glyph, widget.x + widget.w - 36 * k, widget.y + 38 * k, 16 * k, "rgba(255,255,255,0.95)");

    // Desktop folders.
    for (const f of folders) {
      g = c.createLinearGradient(0, f.y, 0, f.y + f.h);
      g.addColorStop(0, "#8cc2ff");
      g.addColorStop(1, "#5a93ef");
      c.fillStyle = "#4f86e0";
      roundRect(c, f.x, f.y, f.w * 0.45, 10 * k, 3 * k); c.fill();
      c.fillStyle = g;
      roundRect(c, f.x, f.y + 6 * k, f.w, f.h - 6 * k, 5 * k); c.fill();
      c.font = `500 ${10.5 * k}px ${FONT}`;
      c.textAlign = "center";
      c.fillStyle = "rgba(255,255,255,0.92)";
      c.shadowColor = "rgba(0,0,0,0.5)"; c.shadowBlur = 3 * k;
      c.fillText(f.name, f.x + f.w / 2, f.y + f.h + 15 * k);
      c.shadowBlur = 0;
      c.textAlign = "start";
    }

    // A window.
    c.save();
    c.shadowColor = "rgba(4,5,25,0.5)"; c.shadowBlur = 40 * k; c.shadowOffsetY = 16 * k;
    roundRect(c, win.x, win.y, win.w, win.h, win.r);
    c.fillStyle = "#f5f6fb"; c.fill();
    c.restore();
    c.save();
    roundRect(c, win.x, win.y, win.w, win.h, win.r);
    c.clip();
    c.fillStyle = "#e6e8f2";
    c.fillRect(win.x, win.y, 124 * k, win.h);
    c.fillStyle = "rgba(0,0,0,0.06)";
    c.fillRect(win.x + 124 * k, win.y, 1, win.h);
    ["#ff5f57", "#febc2e", "#28c840"].forEach((color, i) => {
      c.fillStyle = color;
      c.beginPath(); c.arc(win.x + (17 + i * 18) * k, win.y + 17 * k, 5.6 * k, 0, TAU); c.fill();
    });
    [60, 44, 52, 38, 56].forEach((w, i) => {
      c.fillStyle = i === 1 ? "rgba(90,110,220,0.55)" : "rgba(60,70,110,0.22)";
      roundRect(c, win.x + 16 * k, win.y + (48 + i * 20) * k, w * k, 7 * k, 3.5 * k); c.fill();
    });
    const cx = win.x + 148 * k;
    c.fillStyle = "rgba(28,32,70,0.78)";
    roundRect(c, cx, win.y + 44 * k, 170 * k, 11 * k, 5 * k); c.fill();
    [250, 230, 262, 190].forEach((w, i) => {
      c.fillStyle = "rgba(40,45,85,0.2)";
      roundRect(c, cx, win.y + (70 + i * 15) * k, w * k, 6 * k, 3 * k); c.fill();
    });
    g = c.createLinearGradient(cx, 0, cx + 260 * k, 0);
    g.addColorStop(0, "#7aa7ff");
    g.addColorStop(1, "#c08cff");
    c.fillStyle = g;
    roundRect(c, cx, win.y + 138 * k, 120 * k, 96 * k, 10 * k); c.fill();
    g = c.createLinearGradient(cx, 0, cx + 260 * k, 0);
    g.addColorStop(0, "#ff9a6b");
    g.addColorStop(1, "#ff6fa8");
    c.fillStyle = g;
    roundRect(c, cx + 132 * k, win.y + 138 * k, 120 * k, 96 * k, 10 * k); c.fill();
    c.restore();

    // The Dock.
    c.save();
    c.shadowColor = "rgba(5,6,30,0.35)"; c.shadowBlur = 24 * k;
    roundRect(c, d.x, d.y, d.w, d.h, d.r);
    c.fillStyle = "rgba(255,255,255,0.16)"; c.fill();
    c.restore();
    roundRect(c, d.x, d.y, d.w, d.h, d.r);
    c.strokeStyle = "rgba(255,255,255,0.28)"; c.lineWidth = 1; c.stroke();
    const icons = [
      ["#ff8a3d", "#ffb36b"], ["#2ec4b6", "#6be3d6"], ["#ff5c9a", "#ff93bb"], ["#8b7bff", "#b6abff"],
      "app", ["#4a90ff", "#86b6ff"], ["#43c463", "#82dc98"], ["#ffcf4a", "#ffe58f"], ["#dfe2ef", "#ffffff"],
    ];
    const size = 44 * k, gap = 12 * k;
    let ix = d.x + (d.w - (icons.length * size + (icons.length - 1) * gap)) / 2;
    const iy = d.y + (d.h - size) / 2 - 1 * k;
    for (const icon of icons) {
      if (icon === "app") {
        if (appIcon.complete && appIcon.naturalWidth) c.drawImage(appIcon, ix - 3 * k, iy - 3 * k, size + 6 * k, size + 6 * k);
        c.fillStyle = "rgba(255,255,255,0.85)";
        c.beginPath(); c.arc(ix + size / 2, d.y + d.h - 4 * k, 1.8 * k, 0, TAU); c.fill();
      } else {
        g = c.createLinearGradient(0, iy, 0, iy + size);
        g.addColorStop(0, icon[1]);
        g.addColorStop(1, icon[0]);
        c.fillStyle = g;
        roundRect(c, ix, iy, size, size, 11 * k); c.fill();
      }
      ix += size + gap;
    }
  }

  function hills(c, level, color, seed) {
    const r = seeded(seed);
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, H);
    let x = 0;
    c.lineTo(0, H * level);
    while (x < W) {
      const nx = x + (80 + r() * 120) * k;
      c.quadraticCurveTo((x + nx) / 2, H * (level - 0.04 - r() * 0.06), nx, H * (level + (r() - 0.5) * 0.03));
      x = nx;
    }
    c.lineTo(W, H);
    c.closePath();
    c.fill();
  }

  // Small weather symbols for the menu bar and the widget.
  function glyph(c, type, x, y, s, color) {
    c.save();
    c.translate(x, y);
    c.strokeStyle = color;
    c.fillStyle = color;
    c.lineCap = "round";
    c.lineJoin = "round";
    c.lineWidth = Math.max(1, s * 0.15);
    const cloud = () => {
      c.beginPath();
      c.arc(-s * 0.35, -s * 0.05, s * 0.38, 0, TAU);
      c.arc(s * 0.12, -s * 0.28, s * 0.48, 0, TAU);
      c.arc(s * 0.5, s * 0.02, s * 0.34, 0, TAU);
      c.fill();
      c.fillRect(-s * 0.35, -s * 0.05, s * 0.85, s * 0.38);
    };
    switch (type) {
      case "snow":
        for (let i = 0; i < 3; i++) {
          c.rotate(Math.PI / 3);
          c.beginPath(); c.moveTo(-s, 0); c.lineTo(s, 0); c.stroke();
          for (const end of [-1, 1]) {
            c.beginPath();
            c.moveTo(end * s * 0.62, 0); c.lineTo(end * s * 0.9, s * 0.22);
            c.moveTo(end * s * 0.62, 0); c.lineTo(end * s * 0.9, -s * 0.22);
            c.stroke();
          }
        }
        break;
      case "rain":
      case "storm":
        c.translate(0, -s * 0.25);
        cloud();
        if (type === "rain") {
          for (const dx of [-0.35, 0.05, 0.45]) {
            c.beginPath(); c.moveTo(dx * s, s * 0.55); c.lineTo((dx - 0.12) * s, s * 0.95); c.stroke();
          }
        } else {
          c.beginPath();
          c.moveTo(s * 0.1, s * 0.4); c.lineTo(-s * 0.15, s * 0.8); c.lineTo(s * 0.12, s * 0.8); c.lineTo(-s * 0.1, s * 1.2);
          c.stroke();
        }
        break;
      case "leaf":
        c.rotate(-0.7);
        c.beginPath();
        c.moveTo(0, -s); c.quadraticCurveTo(s * 0.9, -s * 0.1, 0, s); c.quadraticCurveTo(-s * 0.9, -s * 0.1, 0, -s);
        c.fill();
        break;
      case "flower":
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * TAU - Math.PI / 2;
          c.beginPath(); c.arc(Math.cos(a) * s * 0.52, Math.sin(a) * s * 0.52, s * 0.38, 0, TAU); c.fill();
        }
        c.fillStyle = "#ffd34d";
        c.beginPath(); c.arc(0, 0, s * 0.26, 0, TAU); c.fill();
        break;
      case "moon":
        c.beginPath(); c.arc(0, 0, s * 0.85, 0, TAU); c.clip();
        c.beginPath();
        c.arc(0, 0, s * 0.85, 0, TAU);
        c.arc(s * 0.42, -s * 0.28, s * 0.7, 0, TAU);
        c.fill("evenodd");
        break;
    }
    c.restore();
  }

  // ---- Drawing: every frame ---------------------------------------------------------

  function leafPath(s) {
    ctx.beginPath();
    ctx.moveTo(0, -s);
    ctx.quadraticCurveTo(s * 0.85, -s * 0.2, 0, s);
    ctx.quadraticCurveTo(-s * 0.85, -s * 0.2, 0, -s);
  }

  function drawFlat(kind, s, color, rot, flip) {
    ctx.rotate(rot);
    ctx.scale(flip, 1);
    ctx.fillStyle = color;
    if (kind === "leaf") {
      leafPath(s);
      ctx.fill();
      ctx.strokeStyle = "rgba(90,35,15,0.45)";
      ctx.lineWidth = Math.max(0.6, s * 0.1);
      ctx.beginPath(); ctx.moveTo(0, -s * 0.75); ctx.lineTo(0, s * 1.3); ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.ellipse(0, 0, s * 0.62, s, 0, 0, TAU);
      ctx.fill();
    }
  }

  function drawPile(s) {
    if (!s.look) return;
    ctx.globalAlpha = s.melting ? Math.max(0, s.fade) : 1;
    ctx.beginPath();
    ctx.moveTo(s.x, s.y);
    for (let i = 0; i < s.n; i++) ctx.lineTo(s.x + (i + 0.5) * s.step, s.y - s.h[i]);
    ctx.lineTo(s.x + s.w, s.y);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, s.y - s.maxH, 0, s.y);
    if (s.look === "snow") {
      g.addColorStop(0, "#ffffff");
      g.addColorStop(1, "#d5e0ff");
      ctx.shadowColor = "rgba(190,205,255,0.6)";
      ctx.shadowBlur = 6 * k;
    } else if (s.look === "leaves") {
      g.addColorStop(0, "#a4552a");
      g.addColorStop(1, "#6a3218");
    } else {
      g.addColorStop(0, "#fbd3e1");
      g.addColorStop(1, "#e7a3bd");
    }
    ctx.fillStyle = g;
    ctx.fill();
    ctx.shadowBlur = 0;
    for (const piece of s.pieces) {
      ctx.save();
      ctx.translate(piece.x, s.y - heightAt(s, piece.x) + piece.dy);
      ctx.scale(1, 0.55);
      drawFlat(piece.kind, piece.s, piece.color, piece.rot, 1);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  function drawTrain(t) {
    const x = t.x, y = dock.y;
    const part = (color, px, py, w, h, r) => { ctx.fillStyle = color; roundRect(ctx, x + px * k, y - py * k, w * k, h * k, r * k); ctx.fill(); };
    const wheel = (px) => {
      ctx.fillStyle = "#1b1d33";
      ctx.beginPath(); ctx.arc(x + px * k, y - 3.6 * k, 3.6 * k, 0, TAU); ctx.fill();
      ctx.fillStyle = "#a3abd0";
      ctx.beginPath(); ctx.arc(x + px * k, y - 3.6 * k, 1.2 * k, 0, TAU); ctx.fill();
    };
    // Wagons behind the engine, filling up with what the plow clears.
    const load = Math.min(7, t.removed / (240 * k));
    [["#3f8fd9", 56], ["#f0a23a", 95]].forEach(([color, px]) => {
      part("#2a2d45", px - 2, 9, 38, 3, 1);
      part(color, px, 20, 34, 12, 2.5);
      if (load > 0.3) {
        ctx.fillStyle = "#f4f7ff";
        ctx.beginPath();
        ctx.ellipse(x + (px + 17) * k, y - 20 * k, 16 * k, load * k, 0, Math.PI, TAU);
        ctx.fill();
      }
      wheel(px + 7); wheel(px + 27);
    });
    // The engine, nose first.
    ctx.fillStyle = "#9aa3c7";
    ctx.beginPath();
    ctx.moveTo(x - 1 * k, y - 2 * k); ctx.lineTo(x + 8 * k, y - 13 * k); ctx.lineTo(x + 8 * k, y - 2 * k);
    ctx.closePath(); ctx.fill();
    part("#2a2d45", 4, 9, 46, 4, 1.5);
    part("#d6434b", 7, 22, 26, 13, 5);
    part("#2a2d45", 10, 31, 5, 10, 1);
    part("#b8323a", 30, 30, 19, 22, 2);
    part("#2a2d45", 28, 33, 23, 4, 1.5);
    part("#ffe08a", 34, 27, 10, 7, 1.5);
    wheel(14); wheel(26); wheel(41);
  }

  function drawGust(g) {
    ctx.strokeStyle = "rgba(255,255,255,0.4)";
    ctx.lineWidth = 1.6 * k;
    ctx.lineCap = "round";
    for (let j = 0; j < 4; j++) {
      const y = dock.y - (5 + j * 8) * k;
      const x0 = g.x + j * 14 * k;
      ctx.beginPath();
      for (let s = 0; s <= 1; s += 0.1) {
        const px = x0 + s * 70 * k;
        const py = y + Math.sin(s * 6 + g.t * 14 + j) * 2.5 * k;
        if (s === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  }

  function drawPiece(p, alpha) {
    switch (p.kind) {
      case "snow":
        ctx.fillStyle = `rgba(255,255,255,${p.alpha * alpha})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
        break;
      case "rain":
        ctx.strokeStyle = `rgba(200,215,255,${p.alpha * alpha})`;
        ctx.lineWidth = p.w;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - (p.vx / p.vy) * p.len, p.y - p.len);
        ctx.stroke();
        break;
      case "leaf":
      case "petal": {
        const c = Math.cos(p.t * 2.1 + p.phase);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(p.x, p.y);
        drawFlat(p.kind, p.s, p.color, p.rot, Math.sign(c || 1) * Math.max(0.25, Math.abs(c)));
        ctx.restore();
        break;
      }
      case "firefly": {
        const glow = Math.pow(0.5 + 0.5 * Math.sin(p.t * p.blinkSpeed + p.blink), 3) * p.appear * alpha;
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 8);
        g.addColorStop(0, `rgba(235,255,150,${0.5 * glow})`);
        g.addColorStop(1, "rgba(235,255,150,0)");
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 8, 0, TAU); ctx.fill();
        ctx.fillStyle = `rgba(248,255,200,${(0.2 + 0.8 * glow) * p.appear * alpha})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
        break;
      }
    }
  }

  function draw() {
    if (!W || !deskLayer) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(deskLayer, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    for (const s of surfaces) drawPile(s);
    if (cleaner && cleaner.kind === "train") drawTrain(cleaner);
    for (const m of smoke) {
      ctx.fillStyle = `rgba(235,238,255,${m.a})`;
      ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, TAU); ctx.fill();
    }
    if (cleaner && cleaner.kind === "gust") drawGust(cleaner);

    if (darkness > 0.005) {
      ctx.fillStyle = `rgba(6,8,32,${darkness})`;
      ctx.fillRect(0, 0, W, H);
    }

    for (const p of leaving) drawPiece(p, Math.max(0, p.fade));
    for (const p of pieces) drawPiece(p, 1);
    ctx.fillStyle = "rgba(255,255,255,0.95)";
    for (const c of clumps) { ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, TAU); ctx.fill(); }
    for (const b of blown) {
      ctx.save();
      ctx.translate(b.x, b.y);
      drawFlat(b.kind, b.s, b.color, b.rot, 1);
      ctx.restore();
    }
    for (const d of splashes) {
      ctx.fillStyle = `rgba(210,225,255,${0.8 * (1 - d.life / d.max)})`;
      ctx.beginPath(); ctx.arc(d.x, d.y, 1.1 * k, 0, TAU); ctx.fill();
    }

    if (flash > 0) {
      ctx.fillStyle = `rgba(200,215,255,${flash * 0.3})`;
      ctx.fillRect(0, 0, W, H);
      if (bolt && flash > 0.3) {
        ctx.save();
        ctx.strokeStyle = `rgba(255,255,255,${flash})`;
        ctx.lineWidth = 2 * k;
        ctx.lineJoin = "round";
        ctx.shadowColor = "rgba(170,190,255,1)";
        ctx.shadowBlur = 14 * k;
        ctx.beginPath();
        bolt.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // ---- Running ----------------------------------------------------------------------

  function simulate(seconds) {
    for (let t = 0; t < seconds; t += 1 / 30) update(1 / 30);
  }

  function frame(now) {
    if (!visible || motion.matches) { running = false; return; }
    const dt = Math.min(0.05, (now - last) / 1000 || 1 / 60);
    last = now;
    update(dt);
    draw();
    requestAnimationFrame(frame);
  }

  function run() {
    if (motion.matches) { draw(); return; }
    if (running || !visible) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(frame);
  }

  function start() {
    if (!layout()) return;
    pieces = spawnAll("warm");
    simulate(motion.matches ? 40 : 12);
    run();
  }

  // ---- Controls ---------------------------------------------------------------------

  const chips = [...document.querySelectorAll(".chip[data-effect]")];
  const clearButton = document.getElementById("clear-dock");

  function refreshButtons() {
    for (const chip of chips) chip.setAttribute("aria-pressed", String(chip.dataset.effect === effectId));
    if (clearButton) clearButton.disabled = !(EFFECTS[effectId].look || (dock && dock.look));
  }

  function setEffect(id) {
    if (id === effectId || !EFFECTS[id]) return;
    effectId = id;
    for (const p of pieces) { p.fade = 1; leaving.push(p); }
    pieces = spawnAll("join");
    const look = EFFECTS[id].look;
    for (const s of surfaces) if (s.look && s.look !== look) s.melting = true;
    flash = 0; flashAgain = 0; nextFlash = 1.5;
    paintDesk();
    refreshButtons();
    if (motion.matches) { simulate(30); draw(); }
  }

  for (const chip of chips) chip.addEventListener("click", () => setEffect(chip.dataset.effect));
  if (clearButton) {
    clearButton.addEventListener("click", () => {
      startCleaner();
      if (motion.matches) { simulate(12); draw(); }
    });
  }

  new ResizeObserver(() => {
    const width = canvas.getBoundingClientRect().width;
    if (Math.abs(width - W) < 1) return;
    start();
  }).observe(canvas);

  new IntersectionObserver((entries) => {
    visible = entries[0].isIntersecting;
    run();
  }).observe(canvas);

  motion.addEventListener("change", run);
  refreshButtons();
})();
