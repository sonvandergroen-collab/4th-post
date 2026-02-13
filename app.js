const MAP_CENTER = [51.5074, -0.1278];
const MAP_ZOOM = 10;

const map = L.map('map', { zoomControl: true }).setView(MAP_CENTER, MAP_ZOOM);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors'
}).addTo(map);

let geoData = null;
let priceRows = null;
let years = [];
let featureLayer = null;
let selectedFeatureId = null;

// Helpers
const fmtPct = (x) => (Number.isFinite(x) ? `${x.toFixed(2)}%` : '—');
const fmtGBP = (x) => (Number.isFinite(x) ? x.toLocaleString('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: 0 }) : '—');

function setText(id, text){ document.getElementById(id).textContent = text; }

function getSelectedYears(){
  const startYear = parseInt(document.getElementById('startYear').value, 10);
  const endYear = parseInt(document.getElementById('endYear').value, 10);
  return { startYear, endYear };
}

function buildIndex(rows){
  // index[msoa_code][year] = price
  const index = new Map();
  const nameIndex = new Map();
  for (const r of rows){
    const code = String(r.msoa_code).trim();
    const year = parseInt(r.year, 10);
    const price = parseFloat(r.price);
    if (!code || !Number.isFinite(year) || !Number.isFinite(price)) continue;
    if (!index.has(code)) index.set(code, new Map());
    index.get(code).set(year, price);
    if (r.msoa_name) nameIndex.set(code, String(r.msoa_name));
  }
  return { index, nameIndex };
}

function computeChanges({index, nameIndex}, startYear, endYear){
  const changes = new Map(); // code -> {start,end,pct,abs,name}
  for (const [code, yearMap] of index.entries()){
    const start = yearMap.get(startYear);
    const end = yearMap.get(endYear);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0) continue;
    const abs = end - start;
    const pct = (abs / start) * 100;
    changes.set(code, {
      code,
      name: nameIndex.get(code) || code,
      start,
      end,
      abs,
      pct
    });
  }
  return changes;
}

function updateStats(changes){
  const vals = Array.from(changes.values()).map(d => d.pct);
  if (vals.length === 0){
    setText('avgChange', '—');
    setText('maxIncrease', '—');
    setText('maxDecrease', '—');
    return;
  }
  const avg = vals.reduce((a,b)=>a+b,0) / vals.length;

  let max = -Infinity, min = Infinity;
  for (const v of vals){ if (v > max) max = v; if (v < min) min = v; }

  setText('avgChange', fmtPct(avg));
  setText('maxIncrease', fmtPct(max));
  setText('maxDecrease', fmtPct(min));
}

function updateRankLists(changes){
  const arr = Array.from(changes.values()).sort((a,b)=>b.pct - a.pct);
  const top = arr.slice(0, 5);
  const bottom = arr.slice(-5).sort((a,b)=>a.pct - b.pct);

  const topEl = document.getElementById('topList');
  const botEl = document.getElementById('bottomList');
  topEl.innerHTML = '';
  botEl.innerHTML = '';

  const makeItem = (d) => {
    const li = document.createElement('li');
    li.innerHTML = `<div><strong>${escapeHtml(d.name)}</strong>: ${fmtPct(d.pct)} <span class="sub">(${fmtGBP(d.end)})</span></div>`;
    li.style.cursor = 'pointer';
    li.onclick = () => {
      // zoom to feature
      if (!featureLayer) return;
      featureLayer.eachLayer(l => {
        const code = l.feature?.properties?.MSOA21CD;
        if (code === d.code){
          map.fitBounds(l.getBounds(), { padding: [20,20] });
          l.fire('click');
        }
      });
    };
    return li;
  };

  top.forEach(d => topEl.appendChild(makeItem(d)));
  bottom.forEach(d => botEl.appendChild(makeItem(d)));
}

function escapeHtml(str){
  return String(str)
    .replaceAll('&','&amp;')
    .replaceAll('<','&lt;')
    .replaceAll('>','&gt;')
    .replaceAll('"','&quot;')
    .replaceAll("'",'&#039;');
}

function renderAreaDetails(d, startYear, endYear){
  const el = document.getElementById('areaDetails');
  if (!d){
    el.classList.add('empty');
    el.textContent = 'Click on an area in the map to see details.';
    return;
  }
  el.classList.remove('empty');
  el.innerHTML = `
    <div class="name">${escapeHtml(d.name)}</div>
    <div class="row"><span>MSOA Code</span><span>${escapeHtml(d.code)}</span></div>
    <div class="row"><span>Price in ${startYear}</span><span>${fmtGBP(d.start)}</span></div>
    <div class="row"><span>Price in ${endYear}</span><span>${fmtGBP(d.end)}</span></div>
    <div class="row"><span>Price Change</span><span>${fmtGBP(d.abs)}</span></div>
    <div class="row"><span>Price Change (%)</span><span>${fmtPct(d.pct)}</span></div>
  `;
}

function makeLegendControl(){
  const ctrl = L.control({ position: 'topright' });
  ctrl.onAdd = function(){
    const div = L.DomUtil.create('div', 'leaflet-control legend');
    div.innerHTML = `
      <div class="title">Price Change (%)</div>
      <div class="bar"></div>
      <div class="labels"><span id="legendMin">—</span><span id="legendMax">—</span></div>
    `;
    return div;
  };
  ctrl.addTo(map);
  return ctrl;
}

const legend = makeLegendControl();

function setLegend(minV, maxV){
  document.getElementById('legendMin').textContent = fmtPct(minV);
  document.getElementById('legendMax').textContent = fmtPct(maxV);
}

function drawMap(changes, startYear, endYear){
  const values = Array.from(changes.values()).map(d => d.pct);
  const minV = values.length ? Math.min(...values) : -1;
  const maxV = values.length ? Math.max(...values) : 1;

  // Diverging scale: red (low) -> yellow (0-ish) -> green (high)
  // Use a symmetric-ish domain around 0 for nicer visuals
  const absMax = Math.max(Math.abs(minV), Math.abs(maxV));
  const scale = chroma.scale(['#d73027','#ffffbf','#1a9850']).domain([-absMax, 0, absMax]);

  setLegend(-absMax, absMax);

  if (featureLayer) featureLayer.remove();

  const defaultStyle = (feature) => {
    const code = feature.properties.MSOA21CD;
    const d = changes.get(code);
    const pct = d ? d.pct : null;
    const fill = (pct === null || !Number.isFinite(pct)) ? '#e5e7eb' : scale(pct).hex();
    return {
      weight: 1,
      opacity: 1,
      color: 'white',
      fillOpacity: 0.75,
      fillColor: fill
    };
  };

  const highlightStyle = {
    weight: 2,
    color: '#111827',
    fillOpacity: 0.85
  };

  const resetHighlight = (layer) => {
    if (!featureLayer) return;
    featureLayer.resetStyle(layer);
    if (layer._leaflet_id === selectedFeatureId){
      layer.setStyle(highlightStyle);
    }
  };

  featureLayer = L.geoJSON(geoData, {
    style: defaultStyle,
    onEachFeature: (feature, layer) => {
      layer.on('mouseover', () => { layer.setStyle(highlightStyle); });
      layer.on('mouseout', () => { resetHighlight(layer); });

      layer.on('click', () => {
        selectedFeatureId = layer._leaflet_id;
        const code = feature.properties.MSOA21CD;
        const d = changes.get(code);

        // visually "select"
        featureLayer.eachLayer(l => featureLayer.resetStyle(l));
        layer.setStyle(highlightStyle);

        const name = feature.properties.MSOA21NM;
        const enriched = d ? {...d, name: d.name || name} : {
          code,
          name,
          start: NaN, end: NaN, abs: NaN, pct: NaN
        };

        renderAreaDetails(enriched, startYear, endYear);

        const popupHtml = `
          <div style="font-size:13px;">
            <div><strong>${escapeHtml(enriched.name)}</strong></div>
            <div>MSOA Code: ${escapeHtml(enriched.code)}</div>
            <div>Price Change (%): ${fmtPct(enriched.pct)}</div>
            <div>Price in ${startYear}: ${fmtGBP(enriched.start)}</div>
            <div>Price in ${endYear}: ${fmtGBP(enriched.end)}</div>
          </div>
        `;
        layer.bindPopup(popupHtml).openPopup();
      });
    }
  }).addTo(map);

  document.getElementById('rangeTitle').textContent = `House Price Changes (${startYear} to ${endYear})`;
}

function updateAll(){
  const { startYear, endYear } = getSelectedYears();
  if (!priceRows || !geoData) return;

  if (endYear < startYear){
    // swap for user convenience
    document.getElementById('endYear').value = String(startYear);
    document.getElementById('startYear').value = String(endYear);
    return updateAll();
  }

  const idx = buildIndex(priceRows);
  const changes = computeChanges(idx, startYear, endYear);

  updateStats(changes);
  updateRankLists(changes);
  drawMap(changes, startYear, endYear);

  // If a feature was selected before, refresh its details
  if (selectedFeatureId){
    // try to re-fire click
    featureLayer.eachLayer(l => {
      if (l._leaflet_id === selectedFeatureId) l.fire('click');
    });
  } else {
    renderAreaDetails(null, startYear, endYear);
  }
}

function initDropdowns(){
  const startSel = document.getElementById('startYear');
  const endSel = document.getElementById('endYear');

  startSel.innerHTML = '';
  endSel.innerHTML = '';

  for (const y of years){
    startSel.add(new Option(y, y));
    endSel.add(new Option(y, y));
  }

  // Default like the example screenshot
  const defaultStart = years.includes(2005) ? 2005 : years[0];
  const defaultEnd = years.includes(2010) ? 2010 : years[years.length - 1];

  startSel.value = String(defaultStart);
  endSel.value = String(defaultEnd);

  startSel.addEventListener('change', updateAll);
  endSel.addEventListener('change', updateAll);

  updateAll();
}

function loadAll(){
  // Load GeoJSON
  fetch('data/msoa_london.geojson')
    .then(r => r.json())
    .then(gj => {
      geoData = gj;
      // Fit bounds once loaded
      const tmp = L.geoJSON(geoData);
      map.fitBounds(tmp.getBounds(), { padding: [20,20] });
      tmp.remove();
      maybeInit();
    });

  // Load prices
  Papa.parse('data/prices.csv', {
    download: true,
    header: true,
    dynamicTyping: true,
    complete: (results) => {
      priceRows = results.data.filter(r => r && r.msoa_code && r.year && r.price);
      years = Array.from(new Set(priceRows.map(r => parseInt(r.year,10))))
        .filter(Number.isFinite)
        .sort((a,b)=>a-b);
      maybeInit();
    }
  });
}

let initCount = 0;
function maybeInit(){
  initCount += 1;
  if (initCount === 2){
    initDropdowns();
  }
}

loadAll();
