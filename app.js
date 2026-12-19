const FLEX_ORDER = ["Flexible", "Medium", "Stiff", "Extra Stiff"];
const BRAND_COLOR_VAR = {
  Yonex: "--brand-yonex",
  Victor: "--brand-victor",
  "Li-Ning": "--brand-lining",
  Mizuno: "--brand-mizuno"
};
const CONFIDENCE_LABEL = { measured: "実測値", estimated: "推定値", unknown: "データなし(概算)" };

// Swing weight approximation: treats the racket as a point mass at its balance
// point, rotating about a pivot ~100mm from the butt cap (a common simplification
// used for racket-sport swingweight estimates). This is NOT a lab-measured moment
// of inertia — actual MOI depends on the full mass distribution along the frame,
// not just weight + balance point. Useful as a relative "does this feel heavier
// in the swing" indicator across models/weight classes, not an absolute physical spec.
const PIVOT_MM = 100;

let RACKETS = [];
let FEATURES = {};
let MATERIALS = [];
const SELECTED_IDS = new Set();

// Matrix zoom state: matrixViewBox holds the current SVG viewBox window (in the
// fixed 0..MATRIX_W x 0..MATRIX_H coordinate space used to lay out points), or
// null for the full/default view. Persists across re-renders (filter changes,
// selection changes) until the user resets it or drags a new selection.
const MATRIX_W = 680, MATRIX_H = 480;
let matrixViewBox = null;
let matrixZoomSelectMode = false;
let lastMatrixRackets = [];

function brandColorVar(brand) {
  return `var(${BRAND_COLOR_VAR[brand] || "--accent"})`;
}

function swingWeight(weightG, balanceMm) {
  if (weightG == null || balanceMm == null) return null;
  const weightKg = weightG / 1000;
  const armCm = (balanceMm - PIVOT_MM) / 10;
  return weightKg * armCm * armCm; // kg·cm²
}

// Flatten each racket's weight-class variants into individually plottable/listable items.
function getVariantItems(racket) {
  const variants = racket.variants && racket.variants.length ? racket.variants : [null];
  return variants.map(v => {
    const weightG = v ? v.weight_g : null;
    const balanceMm = v ? v.balance_point_mm : null;
    return {
      pointId: v ? `${racket.id}::${v.weight_class}` : racket.id,
      racket,
      variant: v,
      weightClass: v ? v.weight_class : null,
      weightG,
      balanceMm,
      balanceConfidence: v ? v.balance_confidence : null,
      sw: swingWeight(weightG, balanceMm)
    };
  });
}

function allVariantItems() {
  return RACKETS.flatMap(getVariantItems);
}

async function loadData() {
  const res = await fetch("data/rackets.json", { cache: "no-store" });
  RACKETS = await res.json();
  try {
    const fres = await fetch("data/features.json", { cache: "no-store" });
    FEATURES = fres.ok ? await fres.json() : {};
  } catch (_) {
    FEATURES = {};
  }
  try {
    const mres = await fetch("data/materials.json", { cache: "no-store" });
    MATERIALS = mres.ok ? await mres.json() : [];
  } catch (_) {
    MATERIALS = [];
  }
  populateBrandFilter();
  renderMatrix(RACKETS);
  renderList();
  renderMaterialGuide();
}

function populateBrandFilter() {
  const panel = document.getElementById("brand-filter-panel");
  const brands = [...new Set(RACKETS.map(r => r.brand))].sort();
  panel.innerHTML = brands.map(b => `<label><input type="checkbox" value="${escapeHtml(b)}"> ${escapeHtml(b)}</label>`).join("");
}

function getCheckedValues(panelId) {
  return Array.from(document.querySelectorAll(`#${panelId} input:checked`)).map(el => el.value);
}

function updateSeriesFilterPanel() {
  const brands = getCheckedValues("brand-filter-panel");
  const panel = document.getElementById("series-filter-panel");
  const btn = document.getElementById("series-filter-btn");
  panel.innerHTML = "";
  panel.classList.remove("open");
  if (brands.length === 0) {
    btn.disabled = true;
    btn.textContent = "すべてのシリーズ ▾";
    btn.classList.remove("active");
    return;
  }
  btn.disabled = false;
  btn.textContent = "すべてのシリーズ ▾";
  btn.classList.remove("active");
  const seriesList = [...new Set(RACKETS.filter(r => brands.includes(r.brand)).map(r => r.series).filter(Boolean))].sort();
  panel.innerHTML = seriesList.map(s => `<label><input type="checkbox" value="${escapeHtml(s)}"> ${escapeHtml(s)}</label>`).join("");
}

function getFiltered() {
  const q = document.getElementById("search-input").value.trim().toLowerCase();
  const brands = getCheckedValues("brand-filter-panel");
  const seriesList = getCheckedValues("series-filter-panel");
  const balances = getCheckedValues("balance-filter-panel");
  const flexes = getCheckedValues("flex-filter-panel");
  return RACKETS.filter(r => {
    if (brands.length && !brands.includes(r.brand)) return false;
    if (seriesList.length && !seriesList.includes(r.series)) return false;
    if (balances.length && !balances.includes(r.head_balance)) return false;
    if (flexes.length && !flexes.includes(r.flex)) return false;
    if (q && !(`${r.brand} ${r.model}`.toLowerCase().includes(q))) return false;
    return true;
  });
}

function setupFilterDropdowns() {
  const groups = [
    { key: "brand", label: "すべてのブランド" },
    { key: "series", label: "すべてのシリーズ" },
    { key: "balance", label: "すべてのバランス" },
    { key: "flex", label: "すべての硬さ" }
  ];
  groups.forEach(({ key, label }) => {
    const btn = document.getElementById(`${key}-filter-btn`);
    const panel = document.getElementById(`${key}-filter-panel`);

    btn.addEventListener("click", e => {
      e.stopPropagation();
      if (btn.disabled) return;
      const willOpen = !panel.classList.contains("open");
      document.querySelectorAll(".filter-panel.open").forEach(p => p.classList.remove("open"));
      if (willOpen) panel.classList.add("open");
    });

    panel.addEventListener("change", () => {
      if (key === "brand") updateSeriesFilterPanel();
      const checked = getCheckedValues(`${key}-filter-panel`);
      btn.textContent = (checked.length ? `${label.replace("すべての", "")} (${checked.length}) ` : label) + " ▾";
      btn.classList.toggle("active", checked.length > 0);
      renderList();
    });
  });

  document.addEventListener("click", () => {
    document.querySelectorAll(".filter-panel.open").forEach(p => p.classList.remove("open"));
  });
}

function getMatrixRackets(filteredList) {
  if (SELECTED_IDS.size > 0) {
    return RACKETS.filter(r => SELECTED_IDS.has(r.id));
  }
  return filteredList;
}

function renderSelectionBar() {
  const bar = document.getElementById("selection-bar");
  if (!bar) return;
  if (SELECTED_IDS.size === 0) {
    bar.innerHTML = "";
    bar.classList.add("hidden");
    return;
  }
  bar.classList.remove("hidden");
  bar.innerHTML = `
    <span>${SELECTED_IDS.size}件を選択中(マトリクス図は選択したラケットのみ表示されます)</span>
    <button type="button" id="selection-clear-btn">選択を解除</button>
  `;
  document.getElementById("selection-clear-btn").addEventListener("click", () => {
    SELECTED_IDS.clear();
    renderList();
  });
}

const BRAND_ORDER = ["Li-Ning", "Yonex"]; // fixed priority order; any other brand falls back to alphabetical

function groupByBrandAndSeries(list) {
  const byBrand = {};
  for (const r of list) {
    const series = r.series || "その他";
    (byBrand[r.brand] ||= {});
    (byBrand[r.brand][series] ||= []).push(r);
  }
  const brands = Object.keys(byBrand).sort((a, b) => {
    const ai = BRAND_ORDER.indexOf(a), bi = BRAND_ORDER.indexOf(b);
    if (ai === -1 && bi === -1) return a.localeCompare(b);
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });
  return brands.map(brand => ({
    brand,
    seriesGroups: Object.keys(byBrand[brand]).sort().map(series => ({ series, items: byBrand[brand][series] }))
  }));
}

function buildRacketCard(r, list) {
  const card = document.createElement("div");
  card.className = "racket-card" + (SELECTED_IDS.has(r.id) ? " selected" : "");
  const weightChips = (r.variants || []).map(v => {
    const sw = swingWeight(v.weight_g, v.balance_point_mm);
    return `<span class="tag weight-tag">${escapeHtml(v.weight_class)}${v.weight_g ? ` ${v.weight_g}g` : ""}${sw ? ` ・SW${sw.toFixed(1)}` : ""}</span>`;
  }).join("");
  card.innerHTML = `
    <label class="select-check" title="比較用に選択">
      <input type="checkbox" ${SELECTED_IDS.has(r.id) ? "checked" : ""}>
    </label>
    <div class="brand">${escapeHtml(r.brand)}</div>
    <div class="model">${escapeHtml(r.model)}</div>
    <div class="tag-row">
      <span class="tag balance-${cssEscape(r.head_balance)}">${escapeHtml(r.head_balance)}</span>
      <span class="tag">${escapeHtml(r.flex)}</span>
    </div>
    <div class="tag-row" style="margin-top:6px;">${weightChips}</div>
  `;
  card.querySelector(".select-check input").addEventListener("click", e => {
    e.stopPropagation();
    if (e.target.checked) SELECTED_IDS.add(r.id); else SELECTED_IDS.delete(r.id);
    card.classList.toggle("selected", e.target.checked);
    renderSelectionBar();
    renderMatrix(getMatrixRackets(list));
  });
  card.addEventListener("click", () => openDetail(r.id));
  return card;
}

function renderList() {
  const list = getFiltered();
  const grid = document.getElementById("racket-grid");
  grid.innerHTML = "";
  if (list.length === 0) {
    grid.innerHTML = '<p style="color:var(--text-muted)">該当するラケットがありません。</p>';
  } else {
    for (const { brand, seriesGroups } of groupByBrandAndSeries(list)) {
      const brandSection = document.createElement("div");
      brandSection.className = "brand-group";
      const brandTitle = document.createElement("h3");
      brandTitle.className = "brand-group-title";
      brandTitle.style.color = brandColorVar(brand);
      brandTitle.textContent = brand;
      brandSection.appendChild(brandTitle);

      for (const { series, items } of seriesGroups) {
        const seriesBlock = document.createElement("div");
        seriesBlock.className = "series-group";
        seriesBlock.innerHTML = `<h4 class="series-group-title">${escapeHtml(series)}</h4>`;
        const cardsWrap = document.createElement("div");
        cardsWrap.className = "racket-grid";
        for (const r of items) cardsWrap.appendChild(buildRacketCard(r, list));
        seriesBlock.appendChild(cardsWrap);
        brandSection.appendChild(seriesBlock);
      }
      grid.appendChild(brandSection);
    }
  }
  renderSelectionBar();
  renderMatrix(getMatrixRackets(list));
}

function cssEscape(s) {
  return String(s).replace(/ /g, "\\ ");
}

function escapeHtml(s) {
  if (s === null || s === undefined) return "";
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function renderMatrix(rackets) {
  lastMatrixRackets = rackets;
  const container = document.getElementById("matrix-chart");
  const racketIds = new Set(rackets.map(r => r.id));
  const items = allVariantItems().filter(it => racketIds.has(it.racket.id) && FLEX_ORDER.includes(it.racket.flex) && it.sw !== null);

  const width = MATRIX_W, height = MATRIX_H;
  const margin = { top: 20, right: 24, bottom: 56, left: 56 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;
  const cols = FLEX_ORDER.length;
  const colW = plotW / cols;

  // Y domain: continuous, based on computed swing weight (kg·cm²), padded and rounded to nice 5-unit steps
  const swValues = items.map(it => it.sw);
  const rawMin = swValues.length ? Math.min(...swValues) : 25;
  const rawMax = swValues.length ? Math.max(...swValues) : 45;
  const yMin = Math.max(0, Math.floor((rawMin - 3) / 5) * 5);
  const yMax = Math.ceil((rawMax + 3) / 5) * 5;
  const yScale = sw => margin.top + plotH * (1 - (sw - yMin) / (yMax - yMin));

  const vb = matrixViewBox || { x: 0, y: 0, w: width, h: height };
  // As the user zooms in (vb.w shrinks below the base width), shrink points/labels
  // more aggressively than the zoom itself so a dense cluster actually gains
  // breathing room instead of just getting proportionally bigger.
  const zoomScale = width / vb.w;
  const pointR = Math.max(1.6, 5 / (zoomScale * 1.4));
  const pointHoverR = Math.max(pointR + 1, 7 / (zoomScale * 1.4));
  const pointStrokeW = Math.max(0.35, 1.2 / (zoomScale * 1.4));
  const labelFontSize = Math.max(3, 7 / (zoomScale * 1.6));
  const labelYOffset = Math.max(4, 13 / (zoomScale * 1.6));

  let svg = `<svg viewBox="${vb.x} ${vb.y} ${vb.w} ${vb.h}" xmlns="http://www.w3.org/2000/svg" font-family="inherit" style="--point-hover-r:${pointHoverR}">`;

  // vertical guide lines between flex columns
  for (let c = 0; c <= cols; c++) {
    const x = margin.left + c * colW;
    svg += `<line x1="${x}" y1="${margin.top}" x2="${x}" y2="${margin.top + plotH}" style="stroke:var(--border)" stroke-width="1" stroke-dasharray="${c === 0 || c === cols ? "0" : "3,3"}"/>`;
  }

  // horizontal swing-weight ticks every 5 units
  for (let sw = yMin; sw <= yMax; sw += 5) {
    const y = yScale(sw);
    svg += `<line x1="${margin.left}" y1="${y}" x2="${margin.left + plotW}" y2="${y}" style="stroke:var(--border)" stroke-width="1" stroke-opacity="0.5"/>`;
    svg += `<text x="${margin.left - 8}" y="${y + 3}" text-anchor="end" font-size="9" style="fill:var(--text-muted)">${sw}</text>`;
  }

  // column labels (flex, bottom)
  FLEX_ORDER.forEach((label, ci) => {
    const x = margin.left + ci * colW + colW / 2;
    svg += `<text x="${x}" y="${margin.top + plotH + 20}" text-anchor="middle" font-size="12" style="fill:var(--text-muted)">${escapeHtml(label)}</text>`;
  });
  svg += `<text x="${margin.left + plotW / 2}" y="${height - 4}" text-anchor="middle" font-size="12" font-weight="600" style="fill:var(--text)">硬さ (Flex) →</text>`;

  svg += `<text x="14" y="${margin.top + 6}" font-size="10" style="fill:var(--text-muted)">重い(振り応えあり)</text>`;
  svg += `<text x="14" y="${margin.top + plotH - 2}" font-size="10" style="fill:var(--text-muted)">軽い(振り抜き易い)</text>`;
  svg += `<text x="14" y="${margin.top + plotH / 2}" text-anchor="middle" font-size="12" font-weight="600" style="fill:var(--text)" transform="rotate(-90 14 ${margin.top + plotH / 2})">推定スイングウェイト(kg・cm²) ←→</text>`;

  // group by flex column, then resolve close-in-y collisions with left/right offsets
  const byCol = {};
  for (const it of items) {
    const ci = FLEX_ORDER.indexOf(it.racket.flex);
    (byCol[ci] ||= []).push(it);
  }

  // group by racket id within column, to draw a connecting line across its weight-class variants
  for (const ci in byCol) {
    const colCenterX = margin.left + Number(ci) * colW + colW / 2;
    const byRacket = {};
    for (const it of byCol[ci]) (byRacket[it.racket.id] ||= []).push(it);
    for (const rid in byRacket) {
      const vitems = byRacket[rid].sort((a, b) => a.sw - b.sw);
      if (vitems.length > 1) {
        const y1 = yScale(vitems[0].sw), y2 = yScale(vitems[vitems.length - 1].sw);
        svg += `<line x1="${colCenterX}" y1="${y1}" x2="${colCenterX}" y2="${y2}" style="stroke:${brandColorVar(vitems[0].racket.brand)}" stroke-width="2" stroke-opacity="0.35"/>`;
      }
    }

    const group = byCol[ci].slice().sort((a, b) => a.sw - b.sw);
    const placed = [];
    const minGap = 20;
    group.forEach(it => {
      const py = yScale(it.sw);
      let side = 0;
      const overlapCount = placed.filter(p => Math.abs(p.py - py) < minGap).length;
      if (overlapCount > 0) side = Math.ceil(overlapCount / 2) * (overlapCount % 2 === 1 ? 1 : -1);
      const px = colCenterX + side * 16;
      placed.push({ py });

      const conf = it.balanceConfidence;
      const color = brandColorVar(it.racket.brand);
      const dash = conf === "measured" ? "" : `stroke-dasharray="3,2"`;
      const fillOpacity = conf === "unknown" ? "0.15" : "0.85";
      const shortName = it.racket.short_label || it.racket.model;
      const label = it.weightClass ? `${shortName} ${it.weightClass}` : shortName;

      svg += `<g class="matrix-point" data-id="${it.pointId}" transform="translate(${px},${py})">
        <circle r="${pointR}" style="fill:${color};stroke:${color}" fill-opacity="${fillOpacity}" stroke-width="${pointStrokeW}" ${dash}/>
        <text x="0" y="${labelYOffset}" text-anchor="middle" font-size="${labelFontSize}" style="fill:var(--text)">${escapeHtml(label)}</text>
      </g>`;
    });
  }

  svg += `</svg>`;
  container.innerHTML = svg;

  const totalItems = rackets.flatMap(getVariantItems).length;
  const skipped = totalItems - items.length;
  const legend = document.getElementById("matrix-legend");
  if (legend) {
    legend.innerHTML = `
      <span class="legend-item"><span class="legend-dot solid"></span>バランス実測値ベース</span>
      <span class="legend-item"><span class="legend-dot dashed"></span>バランス推定値</span>
      <span class="legend-item"><span class="legend-dot hollow"></span>バランスデータなし(概算)</span>
      <span class="legend-item"><span class="legend-line"></span>同一モデルの重量クラス違い</span>
      ${skipped > 0 ? `<span class="legend-item">※${skipped}件は算出に必要なデータ不足のため図に非表示</span>` : ""}
    `;
  }

  container.querySelectorAll(".matrix-point").forEach(el => {
    el.addEventListener("click", () => openDetail(el.dataset.id.split("::")[0]));
  });

  const resetBtn = document.getElementById("matrix-zoom-reset");
  if (resetBtn) resetBtn.classList.toggle("hidden", !matrixViewBox);
}

// Converts a pointer event's screen coordinates into the SVG's own user-space
// coordinates (the fixed 0..MATRIX_W x 0..MATRIX_H layout space), accounting
// for both the current zoom viewBox and the responsive CSS scaling.
function svgPointFromClient(svg, clientX, clientY) {
  const pt = svg.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const local = pt.matrixTransform(ctm.inverse());
  return { x: local.x, y: local.y };
}

function clampMatrixViewBox(rawX, rawY, rawW, rawH) {
  const minW = MATRIX_W * 0.08, minH = MATRIX_H * 0.08;
  let x = rawX, y = rawY, w = Math.max(rawW, minW), h = Math.max(rawH, minH);
  // re-center if we had to grow a too-small selection up to the minimum size
  x -= (w - rawW) / 2;
  y -= (h - rawH) / 2;
  // a little breathing room around the selection so edge points/labels aren't clipped
  const padX = w * 0.08, padY = h * 0.08;
  x -= padX; y -= padY; w += padX * 2; h += padY * 2;
  // clamp within the base coordinate space
  w = Math.min(w, MATRIX_W);
  h = Math.min(h, MATRIX_H);
  x = Math.max(0, Math.min(x, MATRIX_W - w));
  y = Math.max(0, Math.min(y, MATRIX_H - h));
  return { x, y, w, h };
}

function setupMatrixZoomControls() {
  const container = document.getElementById("matrix-chart");
  const toggleBtn = document.getElementById("matrix-zoom-toggle");
  const resetBtn = document.getElementById("matrix-zoom-reset");
  const hint = document.getElementById("matrix-zoom-hint");
  if (!container || !toggleBtn || !resetBtn) return;

  const setSelectMode = on => {
    matrixZoomSelectMode = on;
    toggleBtn.classList.toggle("active", on);
    container.classList.toggle("zoom-select-mode", on);
    hint.classList.toggle("hidden", !on);
  };

  toggleBtn.addEventListener("click", () => setSelectMode(!matrixZoomSelectMode));

  resetBtn.addEventListener("click", () => {
    matrixViewBox = null;
    renderMatrix(lastMatrixRackets);
  });

  container.addEventListener("dblclick", () => {
    if (matrixViewBox) {
      matrixViewBox = null;
      renderMatrix(lastMatrixRackets);
    }
  });

  let drag = null; // { startX, startY, lastX, lastY, rectEl, svg }
  const MIN_DRAG = 6; // in SVG user units; smaller than this is treated as a tap/click, not a zoom drag

  container.addEventListener("pointerdown", e => {
    if (!matrixZoomSelectMode) return;
    const svg = container.querySelector("svg");
    if (!svg) return;
    const p = svgPointFromClient(svg, e.clientX, e.clientY);
    const rectEl = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rectEl.setAttribute("class", "matrix-select-rect");
    rectEl.setAttribute("x", p.x);
    rectEl.setAttribute("y", p.y);
    rectEl.setAttribute("width", 0);
    rectEl.setAttribute("height", 0);
    svg.appendChild(rectEl);
    drag = { startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, rectEl, svg };
    container.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  container.addEventListener("pointermove", e => {
    if (!drag) return;
    const p = svgPointFromClient(drag.svg, e.clientX, e.clientY);
    drag.lastX = p.x;
    drag.lastY = p.y;
    const x = Math.min(drag.startX, p.x), y = Math.min(drag.startY, p.y);
    const w = Math.abs(p.x - drag.startX), h = Math.abs(p.y - drag.startY);
    drag.rectEl.setAttribute("x", x);
    drag.rectEl.setAttribute("y", y);
    drag.rectEl.setAttribute("width", w);
    drag.rectEl.setAttribute("height", h);
    e.preventDefault();
  });

  const endDrag = e => {
    if (!drag) return;
    const w = Math.abs(drag.lastX - drag.startX), h = Math.abs(drag.lastY - drag.startY);
    drag.rectEl.remove();
    if (w >= MIN_DRAG && h >= MIN_DRAG) {
      const x = Math.min(drag.startX, drag.lastX), y = Math.min(drag.startY, drag.lastY);
      matrixViewBox = clampMatrixViewBox(x, y, w, h);
      setSelectMode(false);
      renderMatrix(lastMatrixRackets);
    }
    drag = null;
    if (e && e.pointerId != null) {
      try { container.releasePointerCapture(e.pointerId); } catch (_) { /* already released */ }
    }
  };

  container.addEventListener("pointerup", endDrag);
  container.addEventListener("pointercancel", endDrag);
}

function productCodeCellHtml(r) {
  if (!r.product_code) {
    return `不明${r.product_code_note ? ` <span style="color:var(--text-muted);font-size:0.85em;">(${escapeHtml(r.product_code_note)})</span>` : ""}`;
  }
  return `${escapeHtml(r.product_code)}${r.product_code_note ? `<div style="font-size:0.8em;color:var(--text-muted);margin-top:2px;">${escapeHtml(r.product_code_note)}</div>` : ""}`;
}

function grommetsRowHtml(r) {
  if (!r.grommets || !r.grommets.length) return "";
  const items = r.grommets.map(g => {
    const link = g.source ? ` <a href="${escapeHtml(g.source)}" target="_blank" rel="noopener" style="color:var(--accent);">出典</a>` : "";
    return `<div style="margin-bottom:6px;">
      <strong>${escapeHtml(g.kind)}</strong>${g.name ? `「${escapeHtml(g.name)}」` : ""}<br>
      ${escapeHtml(g.detail)}
      <span style="font-size:0.8em;color:var(--text-muted);">(${escapeHtml(g.basis)})</span>${link}
    </div>`;
  }).join("");
  return `<tr><th>グロメット</th><td>${items}</td></tr>`;
}

function featuresRowHtml(r) {
  const items = (r.features || []).filter(f => FEATURES[f.id]);
  if (!items.length) return "";
  const chips = items.map(f => `<button type="button" class="feature-chip" data-feature="${escapeHtml(f.id)}">${escapeHtml(FEATURES[f.id].name)}</button>`).join("");
  return `<tr><th>機能性</th><td>
    <div class="feature-chips">${chips}</div>
    <div id="feature-detail-panel" class="feature-detail hidden"></div>
    <div style="font-size:0.75em;color:var(--text-muted);margin-top:4px;">各機能名をクリックすると説明が表示されます。</div>
  </td></tr>`;
}

function setupFeatureChips(r) {
  const panel = document.getElementById("feature-detail-panel");
  if (!panel) return;
  const chips = document.querySelectorAll("#detail-content .feature-chip[data-feature]");
  chips.forEach(chip => {
    chip.addEventListener("click", () => {
      const id = chip.dataset.feature;
      const wasActive = chip.classList.contains("active");
      chips.forEach(c => c.classList.remove("active"));
      if (wasActive) {
        panel.classList.add("hidden");
        return;
      }
      chip.classList.add("active");
      const f = FEATURES[id];
      const own = (r.features || []).find(x => x.id === id);
      const meta = [f.brand, f.category].filter(Boolean).join("・");
      panel.innerHTML = `
        <strong>${escapeHtml(f.name)}</strong>${f.en ? ` <span style="color:var(--text-muted);">(${escapeHtml(f.en)})</span>` : ""}
        ${meta ? `<span style="font-size:0.8em;color:var(--text-muted);"> ${escapeHtml(meta)}</span>` : ""}
        <p style="margin:4px 0;color:var(--text);">${escapeHtml(f.description)}</p>
        ${own && own.note ? `<p style="margin:4px 0;font-size:0.9em;">このラケットでは: ${escapeHtml(own.note)}</p>` : ""}
        <div style="font-size:0.8em;color:var(--text-muted);">${escapeHtml(f.basis || "")}${f.source ? ` <a href="${escapeHtml(f.source)}" target="_blank" rel="noopener" style="color:var(--accent);">出典</a>` : ""}</div>`;
      panel.classList.remove("hidden");
    });
  });
}

// ---- Material dictionary (data/materials.json) ----
const MATERIAL_GROUPS = [
  ["carbon", "炭素繊維のグレード"],
  ["lining", "リーニンの素材区分"],
  ["generic", "一般的な炭素繊維の表記"],
  ["other", "炭素繊維以外の素材"],
];

function materialParts(r, m) {
  if (!m.pattern) return [];
  const re = new RegExp(m.pattern);
  const parts = [];
  if (re.test(r.frame_material || "")) parts.push("フレーム");
  if (re.test(r.shaft_material || "")) parts.push("シャフト");
  return parts;
}

function materialNumbersHtml(m) {
  const nums = [];
  if (m.modulus != null) nums.push(`弾性率(硬さ) ${m.modulus.toLocaleString()} GPa`);
  if (m.strength != null) nums.push(`引張強度 ${m.strength.toLocaleString()} MPa`);
  if (m.elongation != null) nums.push(`伸び ${m.elongation}%`);
  return nums.length ? `<p style="margin:4px 0;font-size:0.9em;">${nums.join(" / ")}</p>` : "";
}

function materialDetailHtml(m, parts) {
  return `
    <strong>${escapeHtml(m.name)}</strong> <span style="font-size:0.8em;color:var(--text-muted);">${escapeHtml(m.maker)}</span>
    ${materialNumbersHtml(m)}
    <p style="margin:4px 0;color:var(--text);">${escapeHtml(m.summary)}</p>
    <p style="margin:4px 0;color:var(--text);"><b>近い素材との違い:</b> ${escapeHtml(m.compare)}</p>
    ${parts && parts.length ? `<p style="margin:4px 0;font-size:0.9em;">このラケットでは: ${parts.join("・")}の素材表記に含まれる</p>` : ""}
    <div style="font-size:0.8em;color:var(--text-muted);">${escapeHtml(m.basis)}${m.source ? ` <a href="${escapeHtml(m.source)}" target="_blank" rel="noopener" style="color:var(--accent);">出典</a>` : ""}</div>`;
}

function materialsRowHtml(r) {
  const items = MATERIALS.filter(m => materialParts(r, m).length);
  if (!items.length) return "";
  const chips = items.map(m => `<button type="button" class="feature-chip" data-material="${escapeHtml(m.id)}">${escapeHtml(m.name)}</button>`).join("");
  return `<tr><th>素材解説</th><td>
    <div class="feature-chips">${chips}</div>
    <div id="material-detail-panel" class="feature-detail hidden"></div>
    <div style="font-size:0.75em;color:var(--text-muted);margin-top:4px;">素材名をクリックすると特徴と近い素材との違いが表示されます。</div>
  </td></tr>`;
}

function setupMaterialChips(r) {
  const panel = document.getElementById("material-detail-panel");
  if (!panel) return;
  const chips = document.querySelectorAll("#detail-content .feature-chip[data-material]");
  chips.forEach(chip => {
    chip.addEventListener("click", () => {
      const wasActive = chip.classList.contains("active");
      chips.forEach(c => c.classList.remove("active"));
      if (wasActive) {
        panel.classList.add("hidden");
        return;
      }
      chip.classList.add("active");
      const m = MATERIALS.find(x => x.id === chip.dataset.material);
      panel.innerHTML = materialDetailHtml(m, materialParts(r, m));
      panel.classList.remove("hidden");
    });
  });
}

function renderMaterialGuide() {
  const box = document.getElementById("material-guide");
  if (!box || !MATERIALS.length) return;
  const maxMod = Math.max(...MATERIALS.map(m => m.modulus || 0));
  const maxStr = Math.max(...MATERIALS.map(m => m.strength || 0));
  const bar = (v, max, unit) => v == null
    ? `<span style="color:var(--text-muted);">非公表・未確認</span>`
    : `<span class="mat-bar"><span style="width:${Math.round(v / max * 100)}%"></span></span>${v.toLocaleString()} ${unit}`;
  const count = m => {
    const n = RACKETS.filter(r => materialParts(r, m).length).length;
    return n ? n + "本" : "参考";
  };
  const nameButton = m => `<button type="button" class="feature-chip" data-guide="${escapeHtml(m.id)}">${escapeHtml(m.name)}</button>`;

  box.innerHTML = MATERIAL_GROUPS.map(([group, title]) => {
    const list = MATERIALS.filter(m => m.group === group);
    const rows = list.map(m => group === "carbon"
      ? `<tr><td>${nameButton(m)}</td><td>${bar(m.modulus, maxMod, "GPa")}</td><td>${bar(m.strength, maxStr, "MPa")}</td><td>${escapeHtml(m.short)}</td><td>${count(m)}</td></tr>`
      : `<tr><td>${nameButton(m)}</td><td>${escapeHtml(m.short)}</td><td>${count(m)}</td></tr>`).join("");
    const head = group === "carbon"
      ? "<tr><th>素材</th><th>弾性率(硬さ)</th><th>引張強度</th><th>ひとことで</th><th>搭載</th></tr>"
      : "<tr><th>素材</th><th>ひとことで</th><th>搭載</th></tr>";
    return `<h3 class="mat-title">${title}</h3>
      <div class="mat-scroll"><table class="mat-table">${head}${rows}</table></div>
      <div class="feature-detail hidden" data-guide-panel="${group}"></div>`;
  }).join("");

  const buttons = box.querySelectorAll("[data-guide]");
  buttons.forEach(btn => {
    btn.addEventListener("click", () => {
      const wasActive = btn.classList.contains("active");
      buttons.forEach(b => b.classList.remove("active"));
      box.querySelectorAll("[data-guide-panel]").forEach(p => p.classList.add("hidden"));
      if (wasActive) return;
      btn.classList.add("active");
      const m = MATERIALS.find(x => x.id === btn.dataset.guide);
      const panel = box.querySelector(`[data-guide-panel="${m.group}"]`);
      panel.innerHTML = materialDetailHtml(m);
      panel.classList.remove("hidden");
      panel.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  });
}

function variantsTableHtml(r) {
  if (!r.variants || !r.variants.length) return "";
  const rows = r.variants.map(v => {
    const sw = swingWeight(v.weight_g, v.balance_point_mm);
    const confLabel = CONFIDENCE_LABEL[v.balance_confidence] || "";
    return `<tr>
      <td>${escapeHtml(v.weight_class)}</td>
      <td>${v.weight_g != null ? v.weight_g + " g" : "不明"}${v.weight_confidence === "estimated" ? " <span style=\"color:var(--text-muted);font-size:0.85em;\">(推定)</span>" : ""}</td>
      <td>${v.grip_size ? escapeHtml(v.grip_size) : "―"}</td>
      <td>${v.shaft_diameter_mm != null ? v.shaft_diameter_mm + " mm" : "―"}</td>
      <td>${v.balance_point_mm != null ? v.balance_point_mm + " mm" : "不明"}${confLabel ? ` <span style="color:var(--text-muted);font-size:0.85em;">(${escapeHtml(confLabel)})</span>` : ""}</td>
      <td>${sw != null ? sw.toFixed(1) : "―"}</td>
    </tr>`;
  }).join("");
  return `
    <div class="review-block">
      <h4>重量クラス別スペック</h4>
      <table class="spec-table variant-table">
        <tr><th>クラス</th><th>重量</th><th>グリップ</th><th>シャフト径</th><th>バランス</th><th>推定SW(kg・cm²)</th></tr>
        ${rows}
      </table>
      <p style="font-size:0.78em;color:var(--text-muted);margin-top:4px;">
        SW(スイングウェイト)は重量×バランス位置(支点=グリップエンドから${PIVOT_MM}mm)から算出した目安の指数で、実測の慣性モーメントではありません。
      </p>
    </div>`;
}

function openDetail(id) {
  const r = RACKETS.find(x => x.id === id);
  if (!r) return;
  const content = document.getElementById("detail-content");
  const sources = (r.sources || []).map(u => /^https?:/.test(u)
    ? `<li><a href="${escapeHtml(u)}" target="_blank" rel="noopener">${escapeHtml(u)}</a></li>`
    : `<li>${escapeHtml(u)}</li>`).join("");
  content.innerHTML = `
    <h3>${escapeHtml(r.model)}</h3>
    <div class="detail-brand">${escapeHtml(r.brand)}${r.release_year ? " ・ " + escapeHtml(r.release_year) + "年" : ""}</div>
    <table class="spec-table">
      <tr><th>品番</th><td>${productCodeCellHtml(r)}</td></tr>
      <tr><th>ヘッドバランス</th><td>${escapeHtml(r.head_balance)}</td></tr>
      <tr><th>硬さ (Flex)</th><td>${escapeHtml(r.flex)}</td></tr>
      <tr><th>フレーム素材</th><td>${escapeHtml(r.frame_material) || "不明"}</td></tr>
      <tr><th>シャフト素材</th><td>${escapeHtml(r.shaft_material) || "不明"}</td></tr>
      ${materialsRowHtml(r)}
      ${grommetsRowHtml(r)}
      ${featuresRowHtml(r)}
      <tr><th>推奨テンション</th><td>${escapeHtml(r.string_tension_lbs) || "不明"}</td></tr>
      <tr><th>参考価格</th><td>${r.price_jpy_approx ? "¥" + Number(r.price_jpy_approx).toLocaleString() + (r.price_tax_verified === false ? " (目安・税込か未確認)" : " (税込目安)") : "不明"}${r.price_note ? `<div style="font-size:0.8em;color:var(--text-muted);margin-top:2px;">${escapeHtml(r.price_note)}</div>` : ""}</td></tr>
    </table>
    ${variantsTableHtml(r)}
    <div class="review-block">
      <h4>レビューまとめ</h4>
      <p>${escapeHtml(r.review_summary_ja)}</p>
    </div>
    <div>
      <h4 style="font-size:0.9rem;margin-bottom:4px;">出典</h4>
      <ul class="source-list">${sources}</ul>
    </div>
  `;
  setupFeatureChips(r);
  setupMaterialChips(r);
  document.getElementById("detail-overlay").classList.remove("hidden");
}

function closeDetail() {
  document.getElementById("detail-overlay").classList.add("hidden");
}

document.getElementById("detail-close").addEventListener("click", closeDetail);
document.getElementById("detail-overlay").addEventListener("click", e => {
  if (e.target.id === "detail-overlay") closeDetail();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") closeDetail();
});

document.getElementById("search-input").addEventListener("input", renderList);
setupFilterDropdowns();
setupMatrixZoomControls();

loadData();
