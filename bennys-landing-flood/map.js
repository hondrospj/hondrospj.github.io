'use strict';

const byId = id => document.getElementById(id);
const controls = {
  road: byId('view-road'), overview: byId('view-overview'),
  menu: byId('road-point'), readout: byId('readout'),
  points: byId('show-points'), opacity: byId('opacity'),
  slider: byId('time-slider'), play: byId('play'), speed: byId('speed'), crest: byId('go-crest'),
};
const eventButtons = {
  september: byId('event-september'), thanksgiving: byId('event-thanksgiving'),
};
const clockFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit',
});
const depthBreaks = [10, 25, 50, 100, 150, 200, 250, 300, 400, 500];
const depthColors = [
  [125, 249, 255], [93, 231, 255], [56, 211, 255], [27, 183, 245],
  [22, 140, 235], [21, 107, 224], [24, 83, 198], [23, 62, 168],
  [19, 47, 132], [11, 30, 91], [5, 14, 51],
];
const colorsAtDepth = Array.from({length: 501},
  (_, depth) => depthColors[depthBreaks.filter(limit => depth >= limit).length]);
const BRIDGE = 32764;
const noDepth = {
  [BRIDGE]: 'Bridge deck · depth unavailable',
  32765: 'Lidar gap · depth unavailable',
  32766: 'Existing water · depth unavailable',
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

function gaugeChart(storm, index) {
  const canvas = byId('gauge-chart');
  const {width, height} = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const ratio = window.devicePixelRatio || 1;
  const backingWidth = Math.round(width * ratio);
  const backingHeight = Math.round(height * ratio);
  if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
    canvas.width = backingWidth;
    canvas.height = backingHeight;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const levels = storm.frames.map(frame => frame.level);
  const count = levels.length;
  const low = Math.floor(Math.min(...levels) / 100) * 100;
  const x = i => 4 + i / (count - 1) * (width - 8);
  const y = level => height - 4 - (level - low) / (storm.peak - low) * (height - 9);
  const peakX = x(storm.peakIndex);

  ctx.beginPath();
  ctx.moveTo(x(0), height);
  levels.forEach((level, i) => ctx.lineTo(x(i), y(level)));
  ctx.lineTo(x(count - 1), height);
  ctx.closePath();
  ctx.fillStyle = '#2771b757';
  ctx.fill();
  ctx.beginPath();
  levels.forEach((level, i) => i ? ctx.lineTo(x(i), y(level)) : ctx.moveTo(x(0), y(level)));
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#68adff';
  ctx.stroke();

  ctx.beginPath();
  ctx.setLineDash([3, 3]);
  ctx.moveTo(peakX, 0);
  ctx.lineTo(peakX, height);
  ctx.strokeStyle = '#a8c4e4';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(x(index), y(levels[index]), 4, 0, 2 * Math.PI);
  ctx.fillStyle = '#e9f6ff';
  ctx.fill();
  ctx.strokeStyle = '#338bf0';
  ctx.stroke();
}

function initMobilePanels() {
  const buttons = {controls: byId('controls-toggle'), legend: byId('legend-toggle')};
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
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') setPanel('');
  });
  return () => setPanel('');
}

class DepthSurface extends L.Layer {
  constructor(spec) {
    super();
    this.spec = spec;
    this.bounds = L.latLngBounds(spec.bounds);
    this.canvas = L.DomUtil.create('canvas', 'leaflet-image-layer leaflet-zoom-hide depth-overlay');
    this.canvas.width = spec.width;
    this.canvas.height = spec.height;
    this.canvas.setAttribute('aria-hidden', 'true');
    this.context = this.canvas.getContext('2d');
    this.image = this.context.createImageData(spec.width, spec.height);
    this.stage = null;
  }

  onAdd(map) {
    map.getPane('flood').append(this.canvas);
    this.position();
  }

  onRemove() {
    this.canvas.remove();
  }

  getEvents() {
    return {zoom: this.position, viewreset: this.position};
  }

  position() {
    const topLeft = this._map.latLngToLayerPoint(this.bounds.getNorthWest());
    const bottomRight = this._map.latLngToLayerPoint(this.bounds.getSouthEast());
    L.DomUtil.setPosition(this.canvas, topLeft);
    this.canvas.style.width = `${bottomRight.x - topLeft.x}px`;
    this.canvas.style.height = `${bottomRight.y - topLeft.y}px`;
  }

  async load() {
    if (!this.request) {
      this.request = this.readGrid().catch(error => {
        this.request = null;
        throw error;
      });
    }
    return this.request;
  }

  async readGrid() {
    const response = await fetch(this.spec.grid);
    if (!response.ok || !response.body) throw new Error('Depth grid unavailable');
    const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
    const bytes = new DataView(await new Response(stream).arrayBuffer());
    const count = this.spec.width * this.spec.height;
    if (bytes.byteLength !== 4 * count) throw new Error('Unexpected terrain grid size');
    this.ground = new Int16Array(count);
    this.connection = new Int16Array(count);
    for (let offset = 0; offset < count; offset++) {
      this.ground[offset] = bytes.getInt16(offset * 2, true);
      this.connection[offset] = bytes.getInt16((count + offset) * 2, true);
    }
  }

  render(level) {
    if (!this.ground || level === this.stage) return;
    this.stage = level;
    const pixels = this.image.data;
    const ground = this.ground;
    const connection = this.connection;
    for (let cell = 0, offset = 0; cell < ground.length; cell++, offset += 4) {
      if (ground[cell] >= BRIDGE || connection[cell] > level || ground[cell] >= level) {
        pixels[offset + 3] = 0;
        continue;
      }
      const color = colorsAtDepth[Math.min(level - ground[cell], 500)];
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
      pixels[offset + 3] = 255;
    }
    this.context.putImageData(this.image, 0, 0);
  }

  query(latlng, level) {
    if (!this.ground) return 'Loading depth…';
    const [west, south, east, north] = this.spec.meters;
    const {width, height} = this.spec;
    const point = L.CRS.EPSG3857.project(latlng);
    if (point.x < west || point.x >= east || point.y <= south || point.y > north) return noDepth[32767];
    const col = Math.floor((point.x - west) / (east - west) * width);
    const row = Math.floor((north - point.y) / (north - south) * height);
    const cell = row * width + col;
    const elevation = this.ground[cell];
    if (elevation >= BRIDGE) return noDepth[elevation];
    const depth = depthAt(level, elevation, this.connection[cell]);
    return depth ? `~${(depth / 100).toFixed(1)} ft estimated depth` : 'No modeled tidal flooding at this time.';
  }
}

function initMap(data) {
  const map = L.map('map', {
    minZoom: 11, maxZoom: 20, zoomSnap: 0.25, zoomDelta: 0.5, zoomControl: false,
    maxBounds: [[38.93, -74.96], [39.16, -74.67]], maxBoundsViscosity: 0.85,
  });
  map.attributionControl.setPrefix(false);
  map.attributionControl.addAttribution('<a href="https://www.nj.gov/njgin/edata/elevation/">USGS / NJOGIS</a>');
  L.control.scale({position: 'bottomleft', metric: false}).addTo(map);
  map.createPane('aerial').style.zIndex = 190;
  map.createPane('mask').style.zIndex = 401;
  map.createPane('flood').style.zIndex = 410;
  map.createPane('outlines').style.zIndex = 420;

  const aerial = L.imageOverlay('nj-aerial.webp', data.aerialBounds, {
    pane: 'aerial', alt: 'New Jersey aerial imagery',
  });
  let streets = L.esri?.Vector?.vectorTileLayer(
    'https://basemaps.arcgis.com/arcgis/rest/services/OpenStreetMap_v2/VectorTileServer', {pane: 'tilePane'},
  );
  function activateBase(useStreet) {
    if (useStreet && streets) streets.addTo(map);
    else if (streets && map.hasLayer(streets)) map.removeLayer(streets);
    byId('streets').setAttribute('aria-pressed', Boolean(useStreet && streets));
    byId('aerial').setAttribute('aria-pressed', !useStreet || !streets);
    aerial.addTo(map);
  }
  if (streets) {
    streets.once('error', () => {
      map.removeLayer(streets);
      streets = null;
      byId('streets').disabled = true;
      activateBase(false);
    });
  } else {
    byId('streets').disabled = true;
  }

  const outline = data.views.overview.outline;
  L.polygon([[[38.8, -75.1], [39.3, -75.1], [39.3, -74.5], [38.8, -74.5]], outline], {
    pane: 'mask', stroke: false, fillColor: '#c1cdd5', fillOpacity: 0.20, interactive: false,
  }).addTo(map);
  L.polygon(outline, {
    pane: 'outlines', color: '#0b1118', weight: 4, fill: false, interactive: false,
  }).addTo(map);
  L.polyline(data.roadLine, {
    pane: 'outlines', color: '#eac266', weight: 3.5, interactive: false,
  }).addTo(map);

  const layers = Object.fromEntries(Object.entries(data.views).map(([name, spec]) => {
    const mapLabels = data.labels.filter(label => label.view === name &&
      (name !== 'road' || label.text !== 'Benny’s Landing Rd'));
    const placeLabels = L.layerGroup(mapLabels.map(label => {
      const style = label.water ? ' is-water' : label.route ? ' is-route' : '';
      return L.marker(label.position, {
        interactive: false, keyboard: false,
        icon: L.divIcon({className: `map-label${style}`, html: label.text, iconSize: [label.route ? 51 : 130, 22]}),
      });
    }));
    return [name, {surface: new DepthSurface(spec), labels: placeLabels, fit: L.latLngBounds(spec.outline)}];
  }));

  let storm = data.events[0];
  let index = storm.peakIndex;
  let playback = null;
  let speed = 1;
  let started = false;
  let view;
  let query;
  let repaintPending = false;
  const mobile = window.matchMedia('(max-width:990px), (max-width:1280px) and (any-pointer:coarse)');
  const closePanels = initMobilePanels();
  const points = L.layerGroup();
  const frame = () => storm.frames[index];

  function fitView(animated = false) {
    const padding = mobile.matches ? [[19, 69], [21, 156]] : [[304, 94], [284, 165]];
    map.fitBounds(layers[view].fit, {
      paddingTopLeft: padding[0], paddingBottomRight: padding[1], animate: animated,
    });
  }

  function togglePoints() {
    if (view === 'road' && controls.points.checked) points.addTo(map);
    else map.removeLayer(points);
  }

  async function setView(next) {
    if (view) {
      map.removeLayer(layers[view].surface);
      map.removeLayer(layers[view].labels);
    }
    map.closePopup();
    view = next;
    fitView();
    const {surface, labels} = layers[next];
    surface.canvas.style.opacity = Number(controls.opacity.value) / 100;
    surface.addTo(map);
    labels.addTo(map);
    controls.road.setAttribute('aria-pressed', view === 'road');
    controls.overview.setAttribute('aria-pressed', view === 'overview');
    togglePoints();
    closePanels();
    try {
      await surface.load();
      if (view === next) renderFrame();
    } catch (error) {
      console.error(error);
      if (view === next) byId('map-error').hidden = false;
    }
  }

  function updateQuery() {
    if (!query) return;
    const {point, position, value} = query;
    const level = frame().level;
    if (point) {
      const depth = depthAt(level, point.ground, point.connection);
      value.textContent = depth ? `~${(depth / 100).toFixed(1)} ft estimated depth` : 'No modeled tidal flooding at this time.';
    } else {
      value.textContent = layers[view].surface.query(position, level);
    }
  }

  function openQuery(position, point) {
    map.closePopup();
    const text = document.createElement('div');
    const value = document.createElement('strong');
    const time = document.createElement('small');
    if (point) {
      text.append(`Point ${point.id} · ${point.distanceFt.toLocaleString('en-US')} ft from Bayberry Dr`,
        document.createElement('br'));
    }
    text.append(value, document.createElement('br'), time);
    const popup = L.popup({offset: [0, -8], maxWidth: 230})
      .setLatLng(position).setContent(text).openOn(map);
    query = {popup, point, position, value, time};
    updateQuery();
    time.textContent = `${localTime(frame().time)} ${storm.zone}`;
    controls.readout.textContent = text.textContent;
  }

  function renderFrame() {
    const current = frame();
    layers[view].surface.render(current.level);
    const time = `${localTime(current.time)} ${storm.zone}`;
    byId('event-clock').textContent = time;
    byId('gauge-value').textContent = `${(current.level / 100).toFixed(2)} ft`;
    byId('road-max').textContent = current.roadMax ? `~${(current.roadMax / 100).toFixed(1)} ft` : '0 ft';
    controls.slider.value = index;
    controls.slider.setAttribute('aria-valuetext', `${time}, ${(current.level / 100).toFixed(2)} feet NAVD88`);
    if (query) {
      updateQuery();
      query.time.textContent = time;
    }
    gaugeChart(storm, index);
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
    controls.play.textContent = '▶';
    controls.play.setAttribute('aria-label', 'Play replay');
  }

  function play() {
    if (!started || index === storm.frames.length - 1) {
      index = 0;
      started = true;
      scheduleRepaint();
    }
    controls.play.textContent = '❚❚';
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
    controls.crest.textContent = `Crest ${crestTime(storm)}`;
    controls.crest.setAttribute('aria-label', `Jump to crest, ${crestTime(storm)} ${storm.zone}`);
    const ticks = [0, storm.peakIndex, storm.frames.length - 1];
    byId('gauge-ticks').replaceChildren(...ticks.map(i => {
      const tick = document.createElement('span');
      tick.textContent = localTime(storm.frames[i].time);
      return tick;
    }));
    scheduleRepaint();
  }

  controls.menu.replaceChildren(new Option('Road points', ''));
  for (const point of data.roadPoints) {
    const icon = L.divIcon({
      className: `sample-icon${point.peak ? ' is-active' : ''}`,
      html: point.id, iconSize: [24, 24], iconAnchor: [12, 12],
    });
    L.marker(point.position, {icon, title: `Road point ${point.id}`})
      .on('click', () => {
        controls.menu.value = point.id;
        openQuery(point.position, point);
      }).addTo(points);
    controls.menu.add(new Option(`${point.id} · ${point.distanceFt.toLocaleString('en-US')} ft`, point.id));
  }

  controls.menu.addEventListener('change', () => {
    const point = data.roadPoints.find(item => item.id === controls.menu.value);
    if (point) {
      if (view !== 'road') setView('road');
      closePanels();
      openQuery(point.position, point);
    }
  });
  for (const name of ['road', 'overview']) {
    controls[name].addEventListener('click', () => {
      if (view !== name) controls.menu.value = '';
      setView(name);
    });
  }
  controls.opacity.addEventListener('input', () => {
    byId('opacity-value').value = `${controls.opacity.value}%`;
    layers[view].surface.canvas.style.opacity = Number(controls.opacity.value) / 100;
  });
  controls.points.addEventListener('change', togglePoints);
  controls.play.addEventListener('click', () => playback ? pause() : play());
  controls.speed.addEventListener('click', () => {
    const wasPlaying = Boolean(playback);
    if (wasPlaying) pause();
    speed = speed === 1 ? 2 : 1;
    controls.speed.textContent = `${speed}×`;
    controls.speed.setAttribute('aria-label', `Playback speed, ${speed} times`);
    if (wasPlaying) play();
  });
  controls.crest.addEventListener('click', () => {
    pause();
    index = storm.peakIndex;
    started = false;
    scheduleRepaint();
  });
  controls.slider.addEventListener('input', () => {
    pause();
    index = Number(controls.slider.value);
    started = true;
    scheduleRepaint();
  });
  for (const event of data.events) {
    eventButtons[event.id].addEventListener('click', () => setEvent(event));
  }
  byId('streets').addEventListener('click', () => activateBase(true));
  byId('aerial').addEventListener('click', () => activateBase(false));
  byId('zoom-in').addEventListener('click', () => map.zoomIn());
  byId('zoom-out').addEventListener('click', () => map.zoomOut());
  byId('reset-map').addEventListener('click', () => fitView(true));
  map.on('click', ({latlng}) => openQuery(latlng));
  map.on('popupclose', ({popup}) => {
    if (query?.popup === popup) query = null;
  });

  setView('overview');
  setEvent(storm);
  activateBase(Boolean(streets));
  new ResizeObserver(scheduleRepaint).observe(byId('gauge-chart'));
  for (const control of [...Object.values(controls), ...Object.values(eventButtons)]) {
    if ('disabled' in control) control.disabled = false;
  }
}

fetch('replay.json').then(response => {
  if (!response.ok) throw new Error('Replay data unavailable');
  return response.json();
}).then(initMap).catch(error => {
  console.error(error);
  byId('map-error').hidden = false;
});
