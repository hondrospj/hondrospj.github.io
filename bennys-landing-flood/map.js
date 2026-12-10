'use strict';

const byId = id => document.getElementById(id);
const controls = {
  opacity: byId('opacity'), roadNames: byId('road-names'), event: byId('timeline-event'),
  slider: byId('hourSlider'), play: byId('playBtn'), speed: byId('timelineSpeedBtn'),
};
const eventButtons = {
  september: byId('event-september'), thanksgiving: byId('event-thanksgiving'),
};
const clockFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit',
});
const depthColors = [
  [125, 249, 255], [93, 231, 255], [56, 211, 255], [27, 183, 245],
  [22, 140, 235], [21, 107, 224], [24, 83, 198], [23, 62, 168],
  [19, 47, 132], [11, 30, 91], [5, 14, 51],
];
const depthBreaks = [10, 25, 50, 100, 150, 200, 250, 300, 400, 500];
const BRIDGE = 32764;
const OPEN_WATER = 32766;
const OUTSIDE = 32767;
const noDepth = {
  [BRIDGE]: 'Bridge deck · depth unavailable',
  32765: 'Lidar gap · depth unavailable',
  32767: 'Outside the outlined area.',
};

function localTime(iso) {
  return clockFormat.format(new Date(iso)).replace(' ', ' ');
}

function crestTime(storm) {
  const first = localTime(storm.crest[0]);
  if (storm.crest.length === 1) return first;
  const last = localTime(storm.crest[storm.crest.length - 1]);
  return `${first.slice(-2) === last.slice(-2) ? first.slice(0, -3) : first}–${last}`;
}

function depthAt(level, ground, connection) {
  return connection <= level ? Math.max(0, level - ground) : 0;
}

function formatDepth({depth, label, note}) {
  if (depth === undefined) return {number: label, unit: '', note};
  if (depth >= 100) return {number: (depth / 100).toFixed(2), unit: 'ft'};
  if (depth > 0 && depth <= 10) return {number: '0–1.2', unit: 'in'};
  return {number: String(Number((depth * .12).toFixed(1))), unit: 'in'};
}

// NWPS SHBN4 publishes these Stone Harbor levels in MLLW and a 2.66 ft
// offset from NAVD88. The USGS observations and terrain model remain in NAVD88.
const mllwOffset = 266;
const stageThresholds = [610, 710, 810].map(level => level - mllwOffset);
const stageColors = [[118, 209, 85], [202, 136, 11], [197, 68, 103], [119, 87, 212]];
const stagePaint = ['#76d155', '#ca880b', '#c54467', '#7757d4'];
const dayFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', weekday: 'short', day: 'numeric',
});
const dateFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric',
});

function stageCategory(level) {
  return level < stageThresholds[1] ? Number(level >= stageThresholds[0]) : 2 + Number(level >= stageThresholds[2]);
}

function stageGradient(storm) {
  const levels = storm.frames.map(frame => stageCategory(frame.level));
  const stops = [];
  let start = 0;
  for (let end = 1; end <= levels.length; end++) {
    if (levels[end] === levels[start]) continue;
    stops.push(`${stagePaint[levels[start]]} ${100 * start / levels.length}% ${100 * end / levels.length}%`);
    start = end;
  }
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

function initMobilePanels() {
  const buttons = {controls: byId('mobileControlsToggle'), legend: byId('nwwMobileLegendToggle')};
  function setPanel(panel) {
    if (panel) document.body.dataset.panel = panel;
    else delete document.body.dataset.panel;
    for (const [name, button] of Object.entries(buttons)) {
      button.setAttribute('aria-expanded', name === panel);
    }
  }
  for (const [name, button] of Object.entries(buttons)) {
    button.addEventListener('click', () => setPanel(document.body.dataset.panel === name ? '' : name));
  }
  byId('mobileControlsClose').addEventListener('click', () => {
    setPanel('');
    buttons.controls.focus();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') setPanel('');
  });
  return () => setPanel('');
}

function setupHelp() {
  const sections = {
    replay: ['Flood Data'],
    overlay: ['Flood Depth & Stages', 'Flood Depth shows feet of water above ground. Flood Stages colors wet ground by the Stone Harbor gauge category when tidewater first reaches it. Dark blue marks existing open water. “Very deep” is the open-water display category; bathymetry is unavailable.'],
    datum: ['Vertical Datum', 'NAVD88 is the elevation datum for the lidar and observations. The MLLW display uses the NWS 2.66 ft gauge offset. Road depths use the same terrain and gauge data in either display.'],
    layers: ['Layers', 'Switch to satellite imagery or toggle road names. Tap the map to check depth.'],
  };
  const dialog = byId('infoDialog');
  for (const button of document.querySelectorAll('[data-help]')) {
    button.addEventListener('click', () => {
      const [title, copy] = sections[button.dataset.help];
      byId('info-title').textContent = title;
      const content = byId('info-content');
      if (copy) {
        const paragraph = document.createElement('p');
        paragraph.textContent = copy;
        content.replaceChildren(paragraph);
      } else {
        content.replaceChildren(byId('source-notes').content.cloneNode(true));
      }
      dialog.showModal();
    });
  }
}

function createAddressLookup(bounds, center) {
  const endpoint = 'https://geo.nj.gov/arcgis/rest/services/Tasks/NJ_Geocode/GeocodeServer';
  const spatialReference = {wkid: 4326};
  const searchExtent = {
    xmin: bounds.getWest(), ymin: bounds.getSouth(),
    xmax: bounds.getEast(), ymax: bounds.getNorth(), spatialReference,
  };
  const location = {x: center.lng, y: center.lat, spatialReference};
  const area = {f: 'json', searchExtent: JSON.stringify(searchExtent), location: JSON.stringify(location)};
  const houseNumber = text => text.toLowerCase().match(/^\d+[a-z]?\b/)?.[0];
  const addressTypes = ['Subaddress', 'PointAddress', 'StreetAddress'];
  const streetTypes = ['StreetName', 'StreetInt'];

  async function request(operation, args, signal) {
    const params = new URLSearchParams({...area, ...args});
    const response = await fetch(`${endpoint}/${operation}?${params}`, {signal});
    if (!response.ok) throw new Error('Address request failed');
    const data = await response.json();
    if (data.error) throw new Error('Address lookup failed');
    return data;
  }

  async function find(address, signal, magicKey) {
    const args = {SingleLine: address, outSR: '4326', outFields: 'Addr_type', maxLocations: '5'};
    if (magicKey) args.magicKey = magicKey;
    const {candidates} = await request('findAddressCandidates', args, signal);
    if (!Array.isArray(candidates)) throw new Error('Address results unavailable');
    const number = houseNumber(address);
    const matches = [];
    for (const candidate of candidates) {
      const {location: point, address: label, score, attributes} = candidate;
      const type = attributes?.Addr_type;
      if (!Number.isFinite(score) || score < 85 || !label || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) continue;
      if (number && (!addressTypes.includes(type) || houseNumber(label) !== number)) continue;
      if (!addressTypes.includes(type) && !streetTypes.includes(type)) continue;
      const position = L.latLng(point.y, point.x);
      if (bounds.contains(position)) matches.push({position, label, score});
    }
    return matches.sort((a, b) => b.score - a.score || center.distanceTo(a.position) - center.distanceTo(b.position));
  }

  async function suggest(address, signal, allowApproximate = true) {
    const args = {text: address.replace(/['’]/g, ''), maxSuggestions: '5', returnCollections: 'false'};
    const {suggestions} = await request('suggest', args, signal);
    if (!Array.isArray(suggestions)) throw new Error('Address suggestions unavailable');
    const matches = suggestions.filter(item => item.text && item.magicKey && !item.isCollection)
      .map(item => ({label: item.text, key: item.magicKey}));
    return matches.length || !allowApproximate ? matches : find(address, signal);
  }

  return {find, suggest};
}

async function readGzip(url) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Replay asset unavailable: ${url}`);
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

function rgbaPalette(colors) {
  return new Uint32Array(Uint8Array.from([0, 0, 0, 0, ...colors.flatMap(color => [...color, 255])]).buffer);
}

class FootTerrain {
  constructor(spec) {
    this.spec = spec;
    this.available = new Set(spec.tiles);
    this.columns = Math.ceil(spec.width / spec.tileSize);
    this.cache = new Map();
    this.project = proj4('EPSG:3857', '+proj=utm +zone=18 +ellps=GRS80 +units=m +no_defs');
  }

  async loadTiles(minX, minY, maxX, maxY) {
    const {width, height, tileSize: size} = this.spec;
    const firstCol = Math.max(0, Math.floor((minX - 1) / size));
    const firstRow = Math.max(0, Math.floor((minY - 1) / size));
    const lastCol = Math.floor(Math.min(width - 1, maxX + 1) / size);
    const lastRow = Math.floor(Math.min(height - 1, maxY + 1) / size);
    const tiles = [];
    const pending = [];
    for (let row = firstRow; row <= lastRow; row++) {
      for (let col = firstCol; col <= lastCol; col++) {
        const name = `${col}-${row}`;
        if (!this.available.has(name)) continue;
        let tile = this.cache.get(name);
        this.cache.delete(name);
        if (!tile) {
          const stride = Math.min(size, width - col * size);
          const count = stride * Math.min(size, height - row * size);
          tile = readGzip(`foot-terrain/${name}.bin.gz`).then(buffer => {
            if (buffer.byteLength !== count * 4) throw new Error('Unexpected terrain tile size');
            return {values: new DataView(buffer), stride, count};
          }).catch(error => {
            if (this.cache.get(name) === tile) this.cache.delete(name);
            throw error;
          });
        }
        this.cache.set(name, tile);
        pending.push(tile.then(value => { tiles[row * this.columns + col] = value; }));
      }
    }
    while (this.cache.size > 32) this.cache.delete(this.cache.keys().next().value);
    await Promise.all(pending);
    return tiles;
  }

  offset(x, y) {
    const [east, north] = this.project.forward([x, y]);
    const [west, top] = this.spec.origin;
    return [east - west, top - north];
  }

  nativeAt(tiles, row, col, sill = false) {
    const {width, height, tileSize: size} = this.spec;
    if (row < 0 || row >= height || col < 0 || col >= width) return OUTSIDE;
    const tile = tiles[Math.floor(row / size) * this.columns + Math.floor(col / size)];
    if (!tile) return OUTSIDE;
    const offset = row % size * tile.stride + col % size + (sill ? tile.count : 0);
    return tile.values.getInt16(2 * offset, true);
  }

  sample(tiles, x, y) {
    const size = this.spec.cellMeters;
    x = (Math.floor(x / size) + .5) * size;
    y = (Math.floor(y / size) + .5) * size;
    const row = Math.floor(y);
    const col = Math.floor(x);
    const nearest = this.nativeAt(tiles, row, col);
    if (nearest >= BRIDGE) return (OUTSIDE << 16) | nearest;

    // Bilinear elevation at the one-foot cell center. Water, bridges and
    // gaps keep their class and never enter the elevation interpolation.
    const left = Math.floor(x - .5);
    const top = Math.floor(y - .5);
    const dx = x - .5 - left;
    const dy = y - .5 - top;
    let weighted = 0;
    let total = 0;
    for (let j = 0; j < 2; j++) {
      for (let i = 0; i < 2; i++) {
        const value = this.nativeAt(tiles, top + j, left + i);
        if (value >= BRIDGE) continue;
        const weight = (i ? dx : 1 - dx) * (j ? dy : 1 - dy);
        weighted += value * weight;
        total += weight;
      }
    }
    // Preserve the native terrain's tidal connectivity and barrier classes.
    return (this.nativeAt(tiles, row, col, true) << 16) | (Math.round(weighted / total) & 0xffff);
  }

  async query(position) {
    const point = L.CRS.EPSG3857.project(position);
    const [x, y] = this.offset(point.x, point.y);
    const tiles = await this.loadTiles(x, y, x, y);
    return this.sample(tiles, x, y);
  }

  async view(bounds, width, height, isCurrent) {
    const {x: west, y: south} = L.CRS.EPSG3857.project(bounds.getSouthWest());
    const {x: east, y: north} = L.CRS.EPSG3857.project(bounds.getNorthEast());
    const corners = [this.offset(west, north), this.offset(east, north),
      this.offset(west, south), this.offset(east, south)];
    const xs = corners.map(point => point[0]);
    const ys = corners.map(point => point[1]);
    const tiles = await this.loadTiles(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
    if (!isCurrent()) return null;
    const result = new Int32Array(width * height);
    for (let row = 0; row < height; row++) {
      const y = north - (row + .5) * (north - south) / height;
      // Short spans keep the viewport reprojection sub-millimetric. The
      // sample itself is snapped to the one-foot UTM lattice above.
      let start = this.offset(west, y);
      for (let left = 0; left < width; left += 64) {
        const right = Math.min(left + 64, width);
        const end = this.offset(west + right * (east - west) / width, y);
        const dx = (end[0] - start[0]) / (right - left);
        const dy = (end[1] - start[1]) / (right - left);
        for (let col = left; col < right; col++) {
          const step = col - left + .5;
          result[row * width + col] = this.sample(tiles, start[0] + dx * step, start[1] + dy * step);
        }
        start = end;
      }
    }
    return result;
  }
}

// Use the same zoom and view-reset transforms as Leaflet's image overlay.
// A persistent canvas keeps the previous frame visible throughout zoom.
class DepthSurface extends L.ImageOverlay {
  constructor(spec) {
    super('', spec.bounds, {pane: 'flood'});
    this.spec = spec;
    this.canvas = L.DomUtil.create('canvas', 'leaflet-image-layer leaflet-zoom-animated depth-overlay');
    this.canvas.width = spec.width;
    this.canvas.height = spec.height;
    this.canvas.setAttribute('aria-hidden', 'true');
    this._image = this.canvas;
    this.context = this.canvas.getContext('2d');
    this.image = this.context.createImageData(spec.width, spec.height);
    this.pixels = new Uint32Array(this.image.data.buffer);
    this.palettes = {depth: rgbaPalette(depthColors), stage: rgbaPalette(stageColors)};
    this.stage = null;
    this.mode = null;
    this.stripeCount = Math.ceil(spec.height / spec.stripeRows);
    this.levelIndex = new Map(spec.levels.map((level, index) => [level, index]));
  }

  async preload() {
    const encoded = await readGzip(this.spec.frames);
    const frameBytes = new DataView(encoded);
    const offsets = 1 + this.stripeCount * 2 * this.spec.levels.length;
    const headerSize = offsets * 4;
    if (frameBytes.byteLength !== headerSize + 2 * this.spec.words) {
      throw new Error('Unexpected replay data size');
    }
    this.offsets = new Uint32Array(offsets);
    for (let i = 0; i < offsets; i++) this.offsets[i] = frameBytes.getUint32(i * 4, true);
    const littleEndian = new Uint16Array(Uint8Array.of(1, 0).buffer)[0] === 1;
    if (littleEndian) {
      this.runs = new Uint16Array(encoded, headerSize);
    } else {
      this.runs = new Uint16Array(this.spec.words);
      for (let i = 0; i < this.runs.length; i++) {
        this.runs[i] = frameBytes.getUint16(headerSize + i * 2, true);
      }
    }
  }

  render(level, mode) {
    if (!this.runs || (level === this.stage && mode === this.mode)) return;
    const levelIndex = this.levelIndex.get(level);
    const levelCount = this.spec.levels.length;
    const palette = this.palettes[mode];
    const modeIndex = mode === 'stage' ? 1 : 0;
    let cell = 0;
    for (let stripe = 0; stripe < this.stripeCount; stripe++) {
      const slot = (stripe * 2 + modeIndex) * levelCount + levelIndex;
      const stop = this.offsets[slot + 1];
      for (let cursor = this.offsets[slot]; cursor < stop; cursor++) {
        const run = this.runs[cursor];
        const end = cell + (run >>> 4) + 1;
        this.pixels.fill(palette[run & 15], cell, end);
        cell = end;
      }
    }
    if (cell !== this.pixels.length) throw new Error('Incomplete replay frame');
    this.context.putImageData(this.image, 0, 0);
    this.stage = level;
    this.mode = mode;
  }
}

class FootSurface extends L.ImageOverlay {
  constructor(bounds) {
    super('', bounds, {pane: 'flood'});
    this._image = L.DomUtil.create('canvas', 'leaflet-image-layer leaflet-zoom-animated foot-overlay');
    this._image.setAttribute('aria-hidden', 'true');
    this.context = this._image.getContext('2d');
    this.water = rgbaPalette([[12, 27, 60]])[1];
    this.depthBins = Uint8Array.from({length: 501}, (_, depth) => depthBreaks.filter(limit => depth >= limit).length + 1);
  }

  setView(bounds, width, height, cells) {
    this._image.width = width;
    this._image.height = height;
    this.image = this.context.createImageData(width, height);
    this.pixels = new Uint32Array(this.image.data.buffer);
    this.cells = cells;
    this.setBounds(bounds);
  }

  render(level, mode, opacity) {
    if (!this.cells) return;
    const colors = mode === 'depth' ? depthColors : stageColors;
    const alpha = Math.round(opacity * 255);
    const palette = new Uint32Array(Uint8Array.from([0, 0, 0, 0, ...colors.flatMap(color => [...color, alpha])]).buffer);
    for (let i = 0; i < this.cells.length; i++) {
      const sample = this.cells[i];
      const ground = (sample << 16) >> 16;
      const sill = sample >> 16;
      let pixel = 0;
      if (ground === OPEN_WATER) pixel = this.water;
      else if (ground < BRIDGE && sill <= level && ground < level) {
        const bin = mode === 'depth' ? this.depthBins[Math.min(level - ground, 500)] : stageCategory(sill) + 1;
        pixel = palette[bin];
      }
      this.pixels[i] = pixel;
    }
    this.context.putImageData(this.image, 0, 0);
  }
}

function styleStreetMap(style) {
  const buildingPattern = /building|footprint|structure/;
  return {
    ...style,
    light: {...style.light, anchor: 'viewport', color: '#ffffff', intensity: 0.18},
    layers: style.layers.map(layer => {
      const isBuilding = buildingPattern.test(`${layer.id} ${layer['source-layer'] ?? ''}`.toLowerCase());
      if (layer.type === 'symbol' || (isBuilding && layer.type === 'line')) {
        return {...layer, layout: {...layer.layout, visibility: 'none'}};
      }
      if (isBuilding && layer.type === 'fill') {
        return {...layer, paint: {...layer.paint, 'fill-color': '#d8d2c6',
          'fill-opacity': .98,
          'fill-outline-color': ['interpolate', ['linear'], ['zoom'], 15, '#d8d2c6', 18, '#bcb2a2']}};
      }
      return layer;
    }),
  };
}

function makeRoadAerialOverlays(extent) {
  const [west, south, east, north] = extent;
  const projection = L.CRS.EPSG3857;
  const count = 4;
  const width = (east - west) / count;
  const height = (north - south) / count;
  const tiles = [];
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      const lower = projection.unproject(L.point(west + col * width, north - (row + 1) * height));
      const upper = projection.unproject(L.point(west + (col + 1) * width, north - row * height));
      const url = `bennys-aerial-2025/${row}-${col}.webp`;
      tiles.push(L.imageOverlay(url, [lower, upper], {pane: 'roadAerial', alt: '', attribution: 'NJOGIS 2025 aerial'}));
    }
  }
  return tiles;
}

async function downloadFrame({aerial, water, surface, extent, outline, road, date, time, datum, stage, mode, opacity, name}) {
  const img = aerial.getElement();
  const waterImage = water.getElement();
  await Promise.all([img.decode(), waterImage.decode()]);
  const projection = L.CRS.EPSG3857;
  const [west, south, east, north] = extent;
  const [fullWest, fullSouth, fullEast, fullNorth] = surface.spec.meters;
  const crop = [
    surface.canvas.width * (west - fullWest) / (fullEast - fullWest),
    surface.canvas.height * (fullNorth - north) / (fullNorth - fullSouth),
    surface.canvas.width * (east - west) / (fullEast - fullWest),
    surface.canvas.height * (north - south) / (fullNorth - fullSouth),
  ];
  const width = Math.max(900, Math.round(crop[2]));
  const size = [width, Math.round(width * (north - south) / (east - west))];
  const imageBounds = aerial.getBounds();
  const sw = projection.project(imageBounds.getSouthWest());
  const ne = projection.project(imageBounds.getNorthEast());
  const canvas = document.createElement('canvas');
  canvas.width = size[0];
  canvas.height = size[1];
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#55736b';
  ctx.fillRect(0, 0, ...size);
  const x = value => size[0] * (value - west) / (east - west);
  const y = value => size[1] * (north - value) / (north - south);
  ctx.drawImage(img, x(sw.x), y(ne.y), x(ne.x) - x(sw.x), y(sw.y) - y(ne.y));
  ctx.drawImage(waterImage, ...crop, 0, 0, ...size);
  ctx.globalAlpha = opacity;
  ctx.drawImage(surface.canvas, ...crop, 0, 0, ...size);
  ctx.globalAlpha = 1;

  function strokeLine(line, style, width) {
    ctx.beginPath();
    for (const [index, latlng] of line.entries()) {
      const point = projection.project(L.latLng(latlng));
      if (index === 0) ctx.moveTo(x(point.x), y(point.y));
      else ctx.lineTo(x(point.x), y(point.y));
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  const scale = Math.max(1, size[0] / 1000);
  strokeLine(outline, '#101722', 4 * scale);
  strokeLine(road, '#efcc7e', 3 * scale);
  const inset = 12 * scale;
  ctx.font = `bold ${17 * scale}px Inter, sans-serif`;
  const detail = `${date} · ${time} · ${stage} ft ${datum}`;
  const badgeWidth = Math.min(size[0] - inset * 2, Math.max(246 * scale, ctx.measureText(detail).width + inset * 2));
  ctx.fillStyle = '#111826';
  ctx.fillRect(inset, inset, badgeWidth, 64 * scale);
  ctx.fillStyle = '#edf4ff';
  ctx.fillText(`Benny’s Landing · ${mode === 'depth' ? 'Flood Depth' : 'Flood Stages'}`,
    inset * 2, 37 * scale, badgeWidth - inset * 2);
  ctx.font = `${13 * scale}px Inter, sans-serif`;
  ctx.fillText(detail, inset * 2, 57 * scale, badgeWidth - inset * 2);
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#111826';
  ctx.lineWidth = 3;
  const credit = 'USGS 3DEP · NJ aerial imagery · Stone Harbor gauge';
  ctx.strokeText(credit, size[0] - inset, size[1] - inset);
  ctx.fillText(credit, size[0] - inset, size[1] - inset);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Frame export failed');
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.download = name;
  link.href = href;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 2000);
}

function initMap(data) {
  const searchBounds = L.latLngBounds([[38.93, -74.96], [39.16, -74.67]]);
  const map = L.map('map', {
    minZoom: 11, maxZoom: 22, zoomSnap: 0.25, zoomDelta: 1, zoomControl: false,
    zoomAnimation: false, wheelDebounceTime: 24, wheelPxPerZoomLevel: 40,
    maxBounds: searchBounds, maxBoundsViscosity: 0.85,
  });
  map.attributionControl.setPrefix(false);
  map.attributionControl.addAttribution('<a href="https://www.nj.gov/njgin/edata/elevation/">USGS / NJOGIS</a>');
  L.control.scale({position: 'bottomleft', metric: false}).addTo(map);
  map.createPane('aerial').style.zIndex = 180;
  map.createPane('aerialTiles').style.zIndex = 185;
  map.createPane('orthoTiles').style.zIndex = 190;
  map.createPane('roadAerial').style.zIndex = 193;
  map.createPane('streetFallback').style.zIndex = 195;
  map.createPane('mask').style.zIndex = 401;
  map.createPane('openWater').style.zIndex = 408;
  map.createPane('flood').style.zIndex = 410;
  map.createPane('outlines').style.zIndex = 420;
  map.createPane('roadsPane').style.zIndex = 440;

  const aerial = L.imageOverlay('nj-aerial.webp?v=7', data.aerialBounds, {
    pane: 'aerial', alt: 'New Jersey aerial imagery',
  });
  const streets = L.esri?.Vector?.vectorTileLayer(
    'https://basemaps.arcgis.com/arcgis/rest/services/OpenStreetMap_v2/VectorTileServer',
    {pane: 'tilePane', style: styleStreetMap},
  );
  const transportation = window.ShorelyRoadLabels?.createLayer({pane: 'roadsPane'});
  const esriTiles = 'https://server.arcgisonline.com/ArcGIS/rest/services';
  const tileOptions = {keepBuffer: 4, updateWhenIdle: true, maxZoom: map.getMaxZoom()};
  const streetFallback = L.tileLayer(`${esriTiles}/World_Street_Map/MapServer/tile/{z}/{y}/{x}`, {
    ...tileOptions, pane: 'streetFallback', maxNativeZoom: 19,
    attribution: 'Esri, HERE, Garmin, USGS',
  });
  const aerialTiles = L.tileLayer(`${esriTiles}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, {
    ...tileOptions, pane: 'aerialTiles', maxNativeZoom: 19, attribution: 'Esri imagery',
  });
  const orthoTiles = L.tileLayer('https://maps.nj.gov/arcgis/rest/services/Basemap/Orthos_Natural_2020_NJ_WM/MapServer/tile/{z}/{y}/{x}?blankTile=false', {
    ...tileOptions, pane: 'orthoTiles', minZoom: 15, maxNativeZoom: 20, attribution: 'NJOGIS 2020 aerial',
  });
  const roadAerials = makeRoadAerialOverlays(data.views.road.meters);
  let satellite = false;
  let streetsFailed = !streets;

  function updateSatelliteDetail() {
    const bounds = satellite && map.getZoom() >= 17 ? map.getBounds().pad(.08) : null;
    for (const tile of roadAerials) {
      if (bounds?.intersects(tile.getBounds())) tile.addTo(map);
      else tile.remove();
    }
  }

  function activateBase(useStreet) {
    satellite = !useStreet || streetsFailed;
    if (!satellite) {
      streetFallback.addTo(map);
      streets.addTo(map);
      if (streets._ready) retireStreetFallback();
      aerialTiles.remove();
      orthoTiles.remove();
    } else {
      aerialTiles.addTo(map);
      orthoTiles.addTo(map);
      if (streets?._ready) streets.remove();
    }
    if (satellite) streetFallback.remove();
    byId('satellite-toggle').checked = satellite;
    updateSatelliteDetail();
  }
  function retireStreetFallback() {
    streets._maplibreGL.getMaplibreMap()?.once('idle', () => streetFallback.remove());
  }
  streets?.once('load-error', () => {
    streetsFailed = true;
    activateBase(false);
  });
  streets?.once('ready', () => queueMicrotask(() => {
    if (satellite) streets.remove();
    else retireStreetFallback();
  }));
  map.on('moveend', updateSatelliteDetail);

  const overview = data.views.overview;
  const outline = overview.outline;
  const coverage = L.latLngBounds(outline);
  L.polygon([[[38.8, -75.1], [39.3, -75.1], [39.3, -74.5], [38.8, -74.5]], outline], {
    pane: 'mask', stroke: false, fillColor: '#c1cdd5', fillOpacity: 0.20, interactive: false,
  }).addTo(map);
  L.polygon(outline, {
    pane: 'outlines', color: '#0b1118', weight: 4, fill: false, interactive: false,
  }).addTo(map);
  L.polyline(data.roadLine, {
    pane: 'outlines', color: '#eac266', weight: 3.5, interactive: false,
  }).addTo(map);

  const surface = new DepthSurface(overview);
  const terrain = new FootTerrain(data.footTerrain);
  const footSurface = new FootSurface(overview.bounds);
  const water = L.imageOverlay('foot-open-water.webp', overview.bounds, {
    pane: 'openWater', alt: '',
  });
  const waterLabels = L.layerGroup();
  const roadLabels = L.layerGroup();
  for (const label of data.labels.filter(item => item.view === 'overview' && !item.route)) {
    L.marker(label.position, {
      interactive: false, keyboard: false,
      icon: L.divIcon({className: label.water ? 'map-label is-water' : 'map-label', html: label.text, iconSize: [130, 22]}),
    }).addTo(label.water ? waterLabels : roadLabels);
  }

  let storm = data.events[0];
  let index = storm.peakIndex;
  let playback = null;
  let speed = 1;
  let datum = 'navd';
  let mode = 'depth';
  let started = false;
  let query;
  let repaintPending = false;
  let detailVisible = false;
  let viewGeneration = 0;
  const mobile = window.matchMedia('(max-width:990px), (max-width:1366px) and (any-pointer:coarse), (max-height:560px) and (pointer:coarse)');
  const closePanels = initMobilePanels();
  const rail = byId('rightRail');
  const desktopRailParent = rail.parentElement;
  const desktopRailAnchor = rail.nextSibling;
  const app = byId('app');
  const addressInput = byId('address-input');
  const viewport = window.visualViewport;
  function syncAddressKeyboard() {
    const keyboard = mobile.matches && viewport?.scale === 1 && document.activeElement === addressInput &&
      viewport.height + 95 < app.clientHeight;
    if (!keyboard) {
      document.body.removeAttribute('data-mobile-keyboard');
      return;
    }
    const height = `${Math.floor(viewport.height)}px`;
    const top = `${Math.max(0, Math.floor(viewport.offsetTop))}px`;
    if (app.style.getPropertyValue('--keyboard-height') === height &&
        app.style.getPropertyValue('--keyboard-top') === top && document.body.hasAttribute('data-mobile-keyboard')) return;
    app.style.setProperty('--keyboard-height', height);
    app.style.setProperty('--keyboard-top', top);
    document.body.setAttribute('data-mobile-keyboard', '');
    addressInput.scrollIntoView({block: 'nearest', inline: 'nearest'});
  }
  function mountRail() {
    if (mobile.matches) byId('mobileRailMount').append(rail);
    else desktopRailParent.insertBefore(rail, desktopRailAnchor);
    closePanels();
    syncAddressKeyboard();
  }
  mobile.addEventListener('change', mountRail);
  viewport?.addEventListener('resize', syncAddressKeyboard);
  viewport?.addEventListener('scroll', syncAddressKeyboard);
  addressInput.addEventListener('blur', () => requestAnimationFrame(syncAddressKeyboard));
  mountRail();
  const frame = () => storm.frames[index];

  function showDetail(visible) {
    detailVisible = visible;
    surface.canvas.style.visibility = visible ? 'hidden' : '';
    water.getElement().style.visibility = visible ? 'hidden' : '';
    footSurface.getElement().style.visibility = visible ? '' : 'hidden';
  }

  function drawDetail() {
    footSurface.render(frame().level, mode, Number(controls.opacity.value) / 100);
  }

  function refreshDetail() {
    const generation = ++viewGeneration;
    const isCurrent = () => generation === viewGeneration;
    if (map.getZoom() < 18) return;
    const bounds = map.getBounds();
    const size = map.getSize();
    const scale = Math.min(1, Math.sqrt(1400000 / (size.x * size.y)));
    const width = Math.max(1, Math.round(size.x * scale));
    const height = Math.max(1, Math.round(size.y * scale));
    terrain.view(bounds, width, height, isCurrent).then(cells => {
      if (!cells || !isCurrent()) return;
      footSurface.setView(bounds, width, height, cells);
      drawDetail();
      showDetail(true);
    }).catch(() => { if (isCurrent()) showDetail(false); });
  }

  function fitView(animated = false) {
    const padding = mobile.matches ? mobileMapPadding() : [[304, 94], [284, 165]];
    map.fitBounds(coverage, {
      paddingTopLeft: padding[0], paddingBottomRight: padding[1], animate: animated,
    });
  }

  function toggleRoadNames() {
    for (const layer of [roadLabels, transportation]) {
      if (!layer) continue;
      if (controls.roadNames.checked) layer.addTo(map);
      else map.removeLayer(layer);
    }
  }

  function updateQuery() {
    if (!query) return;
    const {sample, failed, value, unit, note} = query;
    let depth;
    if (sample === undefined) depth = {label: 'N/A', note: failed ? 'Depth unavailable.' : 'Loading depth…'};
    else {
      const elevation = (sample << 16) >> 16;
      if (elevation === OPEN_WATER) depth = {label: 'Very deep', note: 'Open water · depth unavailable'};
      else if (elevation >= BRIDGE) depth = {label: 'N/A', note: noDepth[elevation]};
      else depth = {depth: depthAt(frame().level, elevation, sample >> 16)};
    }
    const result = formatDepth(depth);
    if (value.textContent !== result.number) value.textContent = result.number;
    if (unit.textContent !== result.unit) unit.textContent = result.unit;
    unit.hidden = !result.unit;
    if (note.textContent !== (result.note ?? '')) note.textContent = result.note ?? '';
    note.hidden = !result.note;
  }

  function openQuery(position, address) {
    map.closePopup();
    const card = document.createElement('div');
    card.className = 'depth-query-popup';
    card.setAttribute('role', 'status');
    card.setAttribute('aria-live', 'polite');
    card.innerHTML = `<h3>Water Depth</h3>
      <div class="depth-query-value"><span class="depth-query-number"></span> <span class="depth-query-unit"></span></div>
      <small class="depth-query-note"></small>`;
    if (address) {
      const match = document.createElement('small');
      match.className = 'address-match';
      match.textContent = address;
      card.firstElementChild.after(match);
    }
    const padding = mobile.matches ? mobileMapPadding() : [[byId('leftPanel').offsetWidth + 24, 86], [rail.offsetWidth + 24, 132]];
    const popup = L.popup({
      className: 'shorely-flood-popup shorely-depth-popup',
      offset: [0, 7], minWidth: 0, maxWidth: 320,
      autoPanPaddingTopLeft: padding[0], autoPanPaddingBottomRight: padding[1],
    }).setLatLng(position).setContent(card);
    const active = {popup, address, value: card.querySelector('.depth-query-number'),
      unit: card.querySelector('.depth-query-unit'), note: card.querySelector('.depth-query-note')};
    query = active;
    updateQuery();
    popup.openOn(map);
    terrain.query(position).then(sample => {
      active.sample = sample;
    }).catch(() => {
      active.failed = true;
    }).finally(() => {
      if (query === active) updateQuery();
    });
  }

  function mobileMapPadding() {
    const bounds = app.getBoundingClientRect();
    const dock = byId('timelineDock').getBoundingClientRect();
    const bubble = byId('timelineBubble').getBoundingClientRect();
    const top = byId('nwwMobileUtilities').getBoundingClientRect().bottom - bounds.top;
    return [[dock.left - bounds.left + 4, top + 4], [bounds.right - dock.right + 4, bounds.bottom - bubble.top + 4]];
  }

  function setupAddressSearch() {
    const form = byId('address-form');
    const input = byId('address-input');
    const status = byId('address-status');
    const list = byId('address-options');
    const lookup = createAddressLookup(searchBounds, coverage.getCenter());
    const icon = L.divIcon({className: 'address-pin', iconSize: [26, 26], iconAnchor: [13, 24]});
    const noMatch = 'No nearby match. Try adding a town or ZIP code.';
    let pending;
    let debounce;
    let marker;
    let options = [];
    let activeIndex = -1;

    function cancelSearch() {
      clearTimeout(debounce);
      pending?.abort();
      pending = null;
      status.textContent = '';
    }

    function clearMatch() {
      if (query?.address) map.closePopup();
      marker?.remove();
      marker = null;
    }

    function setOptions(matches) {
      options = matches;
      activeIndex = -1;
      input.removeAttribute('aria-activedescendant');
      input.setAttribute('aria-expanded', Boolean(matches.length));
      list.replaceChildren(...matches.map((match, index) => {
        const option = document.createElement('li');
        option.id = `address-option-${index}`;
        option.dataset.index = index;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.textContent = match.label;
        return option;
      }));
      list.hidden = !matches.length;
      if (mobile.matches && matches.length) list.firstElementChild.scrollIntoView({block: 'nearest'});
    }

    function showMatch({position, label}) {
      clearMatch();
      setOptions([]);
      input.value = label;
      const showDepth = () => openQuery(position, label);
      marker = L.marker(position, {icon, title: label}).on('click', showDepth).addTo(map);
      if (mobile.matches) {
        input.blur();
        closePanels();
      }
      map.setView(position, Math.max(17, map.getZoom()), {animate: false});
      showDepth();
    }

    async function search(load, onResults, announce = false) {
      cancelSearch();
      const request = new AbortController();
      pending = request;
      if (announce) status.textContent = 'Searching…';
      const timeout = setTimeout(() => request.abort(), 10000);
      try {
        const matches = await load(request.signal);
        if (pending !== request) return;
        status.textContent = matches.length ? '' : noMatch;
        onResults(matches);
      } catch {
        if (pending === request) status.textContent = 'Address search unavailable. Try again.';
      } finally {
        clearTimeout(timeout);
        if (pending === request) pending = null;
      }
    }

    function findMatch(address, key) {
      setOptions([]);
      clearMatch();
      search(async signal => {
        const matches = await lookup.find(address, signal, key);
        if (matches.length || key) return matches;
        const [suggestion] = await lookup.suggest(address, signal, false);
        return suggestion ? lookup.find(suggestion.label, signal, suggestion.key) : [];
      }, ([match]) => {
        if (match) showMatch(match);
      }, true);
    }

    function selectOption(option) {
      cancelSearch();
      if (option.position) showMatch(option);
      else findMatch(option.label, option.key);
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      const option = options[Math.max(activeIndex, 0)];
      if (option) {
        selectOption(option);
        return;
      }
      const address = input.value.trim();
      if (address) findMatch(address);
      else status.textContent = 'Enter an address or street.';
    });

    input.addEventListener('input', () => {
      cancelSearch();
      setOptions([]);
      const address = input.value.trim();
      if (!address) clearMatch();
      if (address.length < 3) return;
      debounce = setTimeout(() => {
        search(signal => lookup.suggest(address, signal), matches => {
          if (document.activeElement === input) setOptions(matches);
        });
      }, 275);
    });
    input.addEventListener('focus', () => {
      if (input.value === input.defaultValue) input.select();
    });
    input.addEventListener('keydown', event => {
      if (!options.length) return;
      if (event.key === 'Tab') {
        setOptions([]);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOptions([]);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (activeIndex >= 0) list.children[activeIndex].setAttribute('aria-selected', 'false');
        const step = event.key === 'ArrowDown' ? 1 : -1;
        activeIndex = activeIndex < 0 && step < 0 ? options.length - 1 :
          Math.max(0, Math.min(options.length - 1, activeIndex + step));
        const option = list.children[activeIndex];
        option.setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', option.id);
        option.scrollIntoView({block: 'nearest'});
      }
    });
    list.addEventListener('mousedown', event => event.preventDefault());
    document.addEventListener('pointerdown', event => {
      if (options.length && !form.contains(event.target)) setOptions([]);
    });
    list.addEventListener('click', event => {
      const option = event.target.closest('[role="option"]');
      if (option) selectOption(options[Number(option.dataset.index)]);
    });
    byId('clear-address').addEventListener('click', () => {
      cancelSearch();
      clearMatch();
      setOptions([]);
      input.value = '';
      input.focus();
    });
  }

  function displayedLevel(level) {
    return ((level + (datum === 'mllw' ? mllwOffset : 0)) / 100).toFixed(2);
  }

  function placeBubble() {
    const sliderRect = controls.slider.getBoundingClientRect();
    const dock = byId('timelineDock').getBoundingClientRect();
    const bubble = byId('timelineBubble');
    const half = bubble.offsetWidth / 2;
    const pointer = sliderRect.left - dock.left + 13 +
      (sliderRect.width - 26) * index / (storm.frames.length - 1);
    const center = Math.max(half + 5, Math.min(dock.width - half - 5, pointer));
    bubble.style.setProperty('--current-position', `${center}px`);
    bubble.style.setProperty('--bubble-arrow', `${50 + (pointer - center) / (2 * half) * 100}%`);
  }

  function renderFrame() {
    const current = frame();
    surface.render(current.level, mode);
    if (detailVisible) drawDetail();
    const time = `${localTime(current.time)} ${storm.zone}`;
    const parts = Object.fromEntries(dayFormat.formatToParts(new Date(current.time)).map(part => [part.type, part.value]));
    const day = `${parts.weekday} ${parts.day}`;
    const stage = displayedLevel(current.level);
    byId('event-clock').textContent = `${day} · ${localTime(current.time)}`;
    byId('gauge-value').textContent = `${stage} ft`;
    byId('timelineBubble').title = `${time} · ${stage} ft ${datum === 'mllw' ? 'MLLW' : 'NAVD88'} · Road max ~${(current.roadMax / 100).toFixed(1)} ft`;
    controls.slider.value = index;
    controls.slider.setAttribute('aria-valuetext', `${time}, ${stage} feet ${datum === 'mllw' ? 'MLLW' : 'NAVD88'}`);
    updateQuery();
    placeBubble();
  }

  function scheduleRepaint() {
    if (repaintPending) return;
    repaintPending = true;
    requestAnimationFrame(() => {
      repaintPending = false;
      renderFrame();
    });
  }

  function pause() {
    clearInterval(playback);
    playback = null;
    controls.play.firstElementChild.className = 'playIcon playTriangle';
    controls.play.setAttribute('aria-label', 'Play replay');
  }

  function play() {
    if (!started || index === storm.frames.length - 1) {
      index = 0;
      started = true;
      scheduleRepaint();
    }
    controls.play.firstElementChild.className = 'playIcon pauseIcon';
    controls.play.setAttribute('aria-label', 'Pause replay');
    playback = setInterval(() => {
      index++;
      scheduleRepaint();
      if (index >= storm.frames.length - 1) pause();
    }, 200 / speed);
  }

  function setEvent(event) {
    pause();
    map.closePopup();
    storm = event;
    index = event.peakIndex;
    started = false;
    for (const [name, button] of Object.entries(eventButtons)) {
      button.setAttribute('aria-pressed', name === event.id);
    }
    controls.slider.max = storm.frames.length - 1;
    const gradient = stageGradient(storm);
    controls.slider.style.setProperty('--stage-gradient', gradient);
    controls.event.style.setProperty('--day-gradient', gradient);
    controls.event.value = event.id;
    controls.event.title = `Crest ${crestTime(storm)} ${storm.zone}`;
    scheduleRepaint();
  }

  controls.roadNames.addEventListener('change', toggleRoadNames);
  controls.opacity.addEventListener('input', () => {
    byId('opacity-value').value = `${controls.opacity.value}%`;
    surface.setOpacity(Number(controls.opacity.value) / 100);
    if (detailVisible) drawDetail();
  });
  controls.play.addEventListener('click', () => playback ? pause() : play());
  controls.speed.addEventListener('click', () => {
    const wasPlaying = Boolean(playback);
    if (wasPlaying) pause();
    speed = speed === 1 ? 2 : 1;
    controls.speed.textContent = `${speed}×`;
    controls.speed.setAttribute('aria-label', `Playback speed, ${speed} times`);
    if (wasPlaying) play();
  });
  function step(amount) {
    pause();
    index = Math.max(0, Math.min(index + amount, storm.frames.length - 1));
    started = true;
    scheduleRepaint();
  }
  byId('timelineStepBack').addEventListener('click', () => step(-10));
  byId('timelineStepForward').addEventListener('click', () => step(10));
  controls.slider.addEventListener('input', () => {
    pause();
    index = Number(controls.slider.value);
    started = true;
    scheduleRepaint();
  });
  for (const event of data.events) {
    const button = eventButtons[event.id];
    button.title = `Crest ${crestTime(event)} ${event.zone}`;
    button.addEventListener('click', () => {
      setEvent(event);
      closePanels();
    });
  }
  controls.event.addEventListener('change', () => {
    setEvent(data.events.find(event => event.id === controls.event.value));
    closePanels();
  });
  for (const choice of ['navd', 'mllw']) {
    byId(`datum-${choice}`).addEventListener('click', () => {
      datum = choice;
      for (const option of ['navd', 'mllw']) {
        const button = byId(`datum-${option}`);
        button.setAttribute('aria-pressed', option === choice);
      }
      scheduleRepaint();
    });
  }
  for (const choice of ['depth', 'stage']) {
    byId(`${choice}-mode`).addEventListener('click', () => {
      mode = choice;
      for (const option of ['depth', 'stage']) {
        const button = byId(`${option}-mode`);
        button.setAttribute('aria-pressed', option === choice);
        byId(`${option}-legend`).hidden = option !== choice;
      }
      byId('legendTitle').textContent = choice === 'depth' ? 'Flood Depth' : 'Flood Stages';
      scheduleRepaint();
    });
  }
  byId('satellite-toggle').addEventListener('change', event => activateBase(!event.target.checked));
  byId('zoom-in').addEventListener('click', () => map.zoomIn());
  byId('zoom-out').addEventListener('click', () => map.zoomOut());
  byId('reset-map').addEventListener('click', () => fitView(true));
  map.on('click', ({latlng}) => {
    if (mobile.matches) closePanels();
    openQuery(latlng);
  });
  map.on('popupclose', ({popup}) => {
    if (query?.popup === popup) query = null;
  });

  setupHelp();
  setupAddressSearch();
  fitView();
  aerial.addTo(map);
  waterLabels.addTo(map);
  toggleRoadNames();
  water.addTo(map);
  surface.setOpacity(Number(controls.opacity.value) / 100).addTo(map);
  footSurface.addTo(map);
  showDetail(false);
  map.on('movestart', () => {
    viewGeneration++;
    showDetail(false);
  });
  map.on('moveend', refreshDetail);
  setEvent(storm);
  activateBase(Boolean(streets));
  new ResizeObserver(scheduleRepaint).observe(byId('timelineDock'));
  new ResizeObserver(() => {
    map.invalidateSize();
    if (mobile.matches && query) {
      const [autoPanPaddingTopLeft, autoPanPaddingBottomRight] = mobileMapPadding();
      L.setOptions(query.popup, {autoPanPaddingTopLeft, autoPanPaddingBottomRight});
      query.popup.update();
    }
  }).observe(map.getContainer());
  const replayControls = [controls.play, controls.speed, controls.slider, byId('timelineStepBack'),
    byId('timelineStepForward'), byId('export-frame')];
  Promise.all([surface.preload(), water.getElement().decode()]).then(() => {
    renderFrame();
    for (const control of replayControls) control.disabled = false;
    byId('replay-loading').hidden = true;
    byId('timelineDock').dataset.ready = 'true';
  }).catch(error => {
    console.error(error);
    byId('replay-loading').hidden = true;
    byId('map-error').hidden = false;
  });

  const exportDialog = byId('exportDialog');
  byId('export-map').addEventListener('click', () => {
    pause();
    exportDialog.showModal();
  });
  byId('export-frame').addEventListener('click', async () => {
    const button = byId('export-frame');
    const label = button.textContent;
    button.disabled = true;
    try {
      surface.render(frame().level, mode);
      const date = dateFormat.format(new Date(frame().time));
      const time = `${localTime(frame().time)} ${storm.zone}`;
      await downloadFrame({
        aerial, water, surface, extent: overview.meters, outline, road: data.roadLine, date, time, datum: datum === 'mllw' ? 'MLLW' : 'NAVD88',
        stage: displayedLevel(frame().level), mode, opacity: Number(controls.opacity.value) / 100,
        name: `bennys-landing-${storm.id}-${frame().time.slice(11, 16).replace(':', '')}.png`,
      });
      exportDialog.close();
    } catch (error) {
      console.error(error);
      button.textContent = 'Retry frame export';
    } finally {
      button.disabled = false;
      if (!exportDialog.open) button.textContent = label;
    }
  });

}

fetch('replay.json?v=8').then(response => {
  if (!response.ok) throw new Error('Replay data unavailable');
  return response.json();
}).then(initMap).catch(error => {
  console.error(error);
  byId('replay-loading').hidden = true;
  byId('map-error').hidden = false;
});
