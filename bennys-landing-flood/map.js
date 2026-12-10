'use strict';

const byId = id => document.getElementById(id);
const controls = {
  road: byId('view-road'), overview: byId('view-overview'),
  menu: byId('road-point'), readout: byId('readout'),
  points: byId('show-points'), opacity: byId('opacity'),
};

const config = {
  road: {buffer: '400 ft each side', image: 'bennys-landing-road-depth.jpg'},
  overview: {buffer: '400-ft buffer', image: 'bennys-landing-marsh-overview.jpg'},
};

const labels = {
  0: 'No modeled tidal flooding at this point.',
  252: 'Bridge deck · depth unavailable',
  253: 'Lidar gap · depth unavailable',
  254: 'Existing water · depth unavailable',
  255: 'Outside the mapped area.',
};

async function loadData() {
  const response = await fetch('map-location.json');
  if (!response.ok) throw new Error('Map data unavailable');
  return response.json();
}

function drawGauge(gauge) {
  const canvas = byId('gauge-chart');
  const {width, height} = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const pixelRatio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  const ctx = canvas.getContext('2d');
  ctx.scale(pixelRatio, pixelRatio);
  const levels = gauge.readings;
  const min = Math.floor(Math.min(...levels));
  const x = i => i * width / 240;
  const y = level => height - 4 - (level - min) / (gauge.peak - min) * (height - 8);

  ctx.strokeStyle = '#435771';
  ctx.lineWidth = 0.75;
  for (const index of [0, 60, 120, 180, 240]) {
    ctx.beginPath();
    ctx.moveTo(x(index), 0);
    ctx.lineTo(x(index), height);
    ctx.stroke();
  }

  const crest = levels.indexOf(gauge.peak);
  ctx.beginPath();
  ctx.moveTo(0, height);
  levels.forEach((level, i) => ctx.lineTo(x(i), y(level)));
  ctx.lineTo(x(levels.length - 1), height);
  ctx.closePath();
  ctx.fillStyle = '#2771b757';
  ctx.fill();
  ctx.beginPath();
  levels.forEach((level, i) => i ? ctx.lineTo(x(i), y(level)) : ctx.moveTo(0, y(level)));
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#68adff';
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x(crest), 1);
  ctx.lineTo(x(crest), height);
  ctx.strokeStyle = '#eaf3ff';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x(crest), y(gauge.peak), 3.6, 0, 2 * Math.PI);
  ctx.fillStyle = '#91c8ff';
  ctx.fill();
}

function fitMap(map, outline, animated = false) {
  const compact = window.matchMedia('(max-width:990px), (max-width:1280px) and (any-pointer:coarse)').matches;
  const padding = compact ? [[18, 67], [20, 155]] : [[335, 95], [322, 170]];
  map.fitBounds(outline.getBounds(), {
    paddingTopLeft: padding[0], paddingBottomRight: padding[1], animate: animated,
  });
}

function initMobilePanels() {
  const toggleButtons = {'controls': byId('controls-toggle'), 'legend': byId('legend-toggle')};
  function setPanel(panel) {
    if (panel) document.body.dataset.panel = panel;
    else delete document.body.dataset.panel;
    for (const [name, button] of Object.entries(toggleButtons)) {
      button.setAttribute('aria-expanded', name === panel);
    }
  }
  for (const [name, button] of Object.entries(toggleButtons)) {
    button.addEventListener('click', () => setPanel(document.body.dataset.panel === name ? '' : name));
  }
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') setPanel('');
  });
  return () => setPanel('');
}

function initMapper(data) {
  const map = L.map('map', {
    minZoom: 11, maxZoom: 20, zoomSnap: 0.25, zoomDelta: 0.5, zoomControl: false,
    maxBounds: [[38.93, -74.96], [39.16, -74.67]], maxBoundsViscosity: 0.85,
  });
  map.attributionControl.setPrefix(false);
  map.attributionControl.addAttribution('<a href="https://www.nj.gov/njgin/edata/elevation/">USGS / NJOGIS</a>');
  L.control.scale({position: 'bottomleft', metric: false, imperial: true}).addTo(map);
  map.createPane('aerial').style.zIndex = 190;
  map.createPane('flood').style.zIndex = 410;
  map.createPane('outlines').style.zIndex = 420;

  const aerial = L.imageOverlay('nj-aerial.webp', data.aerialBounds, {pane: 'aerial', alt: 'New Jersey aerial imagery'});
  let streets;
  if (L.esri?.Vector?.vectorTileLayer) {
    streets = L.esri.Vector.vectorTileLayer(
      'https://basemaps.arcgis.com/arcgis/rest/services/OpenStreetMap_v2/VectorTileServer',
      {pane: 'tilePane'}
    );
    streets.once('error', () => {
      if (map.hasLayer(streets)) map.removeLayer(streets);
      streets = null;
      if (mode === 'streets') {
        aerial.addTo(map);
        byId('streets').disabled = true;
        activateBase('aerial');
      }
    });
  }

  let mode = 'streets';
  function activateBase(base) {
    mode = base;
    const streetMode = mode === 'streets' && streets;
    byId('streets').setAttribute('aria-pressed', Boolean(streetMode));
    byId('aerial').setAttribute('aria-pressed', !streetMode);
    if (streetMode) {
      streets.addTo(map);
    } else if (streets && map.hasLayer(streets)) {
      map.removeLayer(streets);
    }
    if (!map.hasLayer(aerial)) aerial.addTo(map);
  }

  const opacity = () => Number(controls.opacity.value) / 100;
  const views = Object.fromEntries(Object.entries(data.layers).map(([name, layer]) => {
    const outline = L.polygon(layer.outline, {
      pane: 'outlines', color: '#0b1118', weight: 4, fill: false, opacity: 0.98, interactive: false,
    });
    const overlay = L.imageOverlay(layer.overlay, layer.bounds, {
      pane: 'flood', opacity: opacity(), alt: `${name === 'road' ? 'Road' : 'Marsh'} peak flood depth`,
    });
    const placeLabels = L.layerGroup(data.mapLabels.filter(label => label.view === name && (name !== 'road' || label.text !== 'Benny’s Landing Rd')).map(label => {
      const style = label.water ? ' is-water' : label.route ? ' is-route' : '';
      return L.marker(label.position, {
        interactive: false, keyboard: false,
        icon: L.divIcon({className: `map-label${style}`, html: label.text, iconSize: [label.route ? 51 : 130, 22]}),
      });
    }));
    return [name, {outline, overlay, group: L.layerGroup([outline, overlay, placeLabels])}];
  }));

  const line = L.polyline(data.roadLine, {
    pane: 'outlines', color: '#eac266', weight: 3.5, opacity: 1, interactive: false,
  }).addTo(map);
  const grids = new Map();
  const points = L.layerGroup();
  const markers = new Map();
  const closePanels = initMobilePanels();
  let view;
  let active;
  let querySequence = 0;
  const peakPoint = data.roadPoints.find(point => point.peak);

  function icon(point, selected) {
    return L.divIcon({className: `sample-icon${selected ? ' is-active' : ''}`,
      html: point.id, iconSize: [24, 24], iconAnchor: [12, 12]});
  }

  function selectPoint(point, showPopup, pan = false) {
    querySequence++;
    if (view !== 'road') setView('road', false);
    if (active && active !== point) markers.get(active.id).setIcon(icon(active, false));
    active = point;
    const selected = markers.get(point.id);
    selected.setIcon(icon(point, true));
    controls.menu.value = showPopup ? point.id : '';
    const depth = `~${point.depthFt.toFixed(1)} ft`;
    const location = `${point.distanceFt.toLocaleString('en-US')} ft from Bayberry Drive`;
    const title = point.peak ? 'Deepest road sample' : `Road point ${point.id}`;
    controls.readout.textContent = `${title} · ${depth} · ${location}`;
    if (showPopup) {
      if (pan) map.panTo(point.position);
      L.popup({offset: [0, -10], closeButton: true, maxWidth: 225})
        .setLatLng(point.position).setContent(`<strong>${title} · ${depth}</strong><br>${location}`).openOn(map);
    }
  }

  function togglePoints() {
    if (view === 'road' && controls.points.checked) points.addTo(map);
    else map.removeLayer(points);
  }

  function setView(next, setDefault = true) {
    querySequence++;
    map.closePopup();
    if (view) map.removeLayer(views[view].group);
    view = next;
    views[view].overlay.setOpacity(opacity());
    views[view].group.addTo(map);
    controls.road.setAttribute('aria-pressed', view === 'road');
    controls.overview.setAttribute('aria-pressed', view === 'overview');
    byId('download-map').href = config[view].image;
    byId('buffer-note').textContent = config[view].buffer;
    togglePoints();
    fitMap(map, views[view].outline);
    line.bringToFront();
    if (view === 'road' && setDefault) {
      selectPoint(active ?? peakPoint, false);
    } else if (view === 'overview') {
      controls.menu.value = '';
      controls.readout.textContent = 'Tap the map for an estimated depth.';
    }
    closePanels();
  }

  function loadGrid(name) {
    const layer = data.layers[name];
    if (!grids.has(name)) {
      const task = fetch(layer.query).then(async response => {
        if (!response.ok) throw new Error('Depth unavailable');
        const values = new Uint8Array(await response.arrayBuffer());
        if (values.length !== layer.width * layer.height) throw new Error('Unexpected depth dimensions');
        return values;
      }).catch(error => {
        grids.delete(name);
        throw error;
      });
      grids.set(name, task);
    }
    return grids.get(name);
  }

  async function queryMap({latlng}) {
    const request = ++querySequence;
    const layer = data.layers[view];
    const [west, south, east, north] = layer.meters;
    const point = L.CRS.EPSG3857.project(latlng);
    let text = labels[255];
    if (point.x >= west && point.x < east && point.y > south && point.y <= north) {
      const col = Math.floor((point.x - west) / (east - west) * layer.width);
      const row = Math.floor((north - point.y) / (north - south) * layer.height);
      try {
        const raster = await loadGrid(view);
        const code = raster[row * layer.width + col];
        text = labels[code] ?? `~${(code / 10).toFixed(1)} ft estimated peak depth`;
      } catch {
        text = 'Map depth temporarily unavailable.';
      }
    }
    if (request !== querySequence) return;
    controls.readout.textContent = text;
    L.popup({maxWidth: 220}).setLatLng(latlng).setContent(text).openOn(map);
  }

  controls.menu.replaceChildren(new Option('Road points', ''));
  for (const point of data.roadPoints) {
    const marker = L.marker(point.position, {
      icon: icon(point, false), title: `Road point ${point.id}`, alt: `Road point ${point.id}`,
    }).on('click', () => selectPoint(point, true));
    markers.set(point.id, marker);
    points.addLayer(marker);
    controls.menu.add(new Option(`${point.id} · ${point.distanceFt.toLocaleString('en-US')} ft`, point.id));
  }
  controls.menu.addEventListener('change', () => {
    const selected = data.roadPoints.find(point => point.id === controls.menu.value);
    if (selected) {
      closePanels();
      selectPoint(selected, true, true);
    }
  });
  for (const name of ['road', 'overview']) {
    controls[name].disabled = false;
    controls[name].addEventListener('click', () => setView(name));
  }
  controls.opacity.addEventListener('input', () => {
    byId('opacity-value').value = `${controls.opacity.value}%`;
    views[view].overlay.setOpacity(opacity());
  });
  controls.points.addEventListener('change', togglePoints);
  byId('streets').addEventListener('click', () => activateBase('streets'));
  byId('aerial').addEventListener('click', () => activateBase('aerial'));
  byId('streets').disabled = !streets;
  byId('zoom-in').addEventListener('click', () => map.zoomIn());
  byId('zoom-out').addEventListener('click', () => map.zoomOut());
  byId('reset-map').addEventListener('click', () => fitMap(map, views[view].outline, true));

  controls.menu.disabled = false;
  controls.opacity.disabled = false;
  setView('road');
  activateBase(streets ? 'streets' : 'aerial');
  map.on('click', queryMap);
  new ResizeObserver(() => drawGauge(data.gauges)).observe(byId('gauge-chart'));
  drawGauge(data.gauges);
}

loadData().then(initMapper).catch(error => {
  console.error(error);
  byId('map-error').hidden = false;
});
