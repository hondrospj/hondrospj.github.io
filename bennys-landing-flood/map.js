'use strict';

const map = document.querySelector('#map');
const mapImage = document.querySelector('#map-image');
const pointLayer = document.querySelector('#points');
const marker = document.querySelector('#cursor');
const menu = document.querySelector('#road-point');
const readout = document.querySelector('#readout');
const views = { road: document.querySelector('#view-road'), overview: document.querySelector('#view-overview') };
const viewText = {
  road: {
    alt: 'Estimated flood depths along Benny’s Landing Road, within 400 feet of the centerline.',
    buffer: '400 ft each side',
    image: 'bennys-landing-road-depth.jpg',
  },
  overview: {
    alt: 'Estimated flood depths across the marsh between Benny’s Landing Road and North Wildwood Boulevard.',
    buffer: 'Study perimeter + 400 ft',
    image: 'bennys-landing-marsh-overview.jpg',
  },
};
const state = { data: null, view: 'road', grids: new Map(), query: 0 };

function setView(view) {
  state.view = view;
  state.query++;
  mapImage.src = `${view}-map.webp`;
  mapImage.alt = viewText[view].alt;
  document.querySelector('#download-map').href = viewText[view].image;
  document.querySelector('#buffer-note').textContent = viewText[view].buffer;
  for (const [id, button] of Object.entries(views)) {
    button.setAttribute('aria-pressed', id === view);
  }
  marker.hidden = true;
  pointLayer.hidden = view !== 'road';
  if (view === 'overview') {
    menu.value = '';
    readout.textContent = 'Tap the map for a depth estimate.';
  } else {
    selectPoint(state.data.points.find(point => point.peak));
  }
}

function selectPoint(point) {
  if (state.view !== 'road') setView('road');
  state.query++;
  menu.value = point.id;
  marker.hidden = true;
  for (const button of pointLayer.children) {
    button.setAttribute('aria-pressed', button.dataset.id === point.id);
  }
  const prefix = point.peak ? 'Deepest road sample' : `Point ${point.id}`;
  readout.textContent = `${prefix} · ~${point.depthFt.toFixed(1)} ft · ${point.distanceFt.toLocaleString('en-US')} ft from Bayberry Dr`;
}

async function gridFor(view) {
  if (!state.grids.has(view)) {
    const request = fetch(`${view}-depth.bin`).then(async response => {
      if (!response.ok) throw new Error('Depth grid unavailable');
      const current = state.data.views[view];
      const grid = new Uint8Array(await response.arrayBuffer());
      if (grid.length !== current.rasterWidth * current.rasterHeight) throw new Error('Invalid depth grid');
      return grid;
    }).catch(error => {
      state.grids.delete(view);
      throw error;
    });
    state.grids.set(view, request);
  }
  return state.grids.get(view);
}

async function queryMap(event) {
  if (!state.data || event.target !== mapImage) return;
  const rect = mapImage.getBoundingClientRect();
  const px = (event.clientX - rect.left) / rect.width;
  const py = (event.clientY - rect.top) / rect.height;
  if (px < 0 || px >= 1 || py < 0 || py >= 1) return;

  const view = state.view;
  const request = ++state.query;
  const { rasterWidth, rasterHeight } = state.data.views[view];
  marker.hidden = false;
  marker.style.left = `${100 * px}%`;
  marker.style.top = `${100 * py}%`;
  menu.value = '';
  for (const button of pointLayer.children) button.setAttribute('aria-pressed', 'false');
  readout.textContent = 'Checking depth…';

  try {
    const grid = await gridFor(view);
    if (request !== state.query) return;
    const row = Math.floor(py * rasterHeight);
    const col = Math.floor(px * rasterWidth);
    const code = grid[row * rasterWidth + col];
    const labels = {
      0: 'No modeled tidal flooding at this point.',
      252: 'Bridge deck · depth unavailable',
      253: 'Lidar gap · depth unavailable',
      254: 'Existing water · depth unavailable',
      255: 'Outside the mapped area.',
    };
    readout.textContent = labels[code] ?? `~${(code / 10).toFixed(1)} ft estimated peak depth`;
  } catch {
    if (request === state.query) readout.textContent = 'This map point is temporarily unavailable. Road points are still available.';
  }
}

async function initialize() {
  const response = await fetch('data.json');
  if (!response.ok) throw new Error('Road points unavailable');
  state.data = await response.json();
  const [left, bottom, right, top] = state.data.views.road.extent;
  menu.replaceChildren(new Option('Select a point', ''));
  for (const point of state.data.points) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'point';
    button.dataset.id = point.id;
    button.style.left = `${100 * (point.x - left) / (right - left)}%`;
    button.style.top = `${100 * (top - point.y) / (top - bottom)}%`;
    button.setAttribute('aria-label', `Road point ${point.id}, ${point.distanceFt.toLocaleString('en-US')} feet from Bayberry Drive`);
    button.textContent = point.id;
    button.addEventListener('click', () => selectPoint(point));
    pointLayer.append(button);
    menu.add(new Option(`${point.id} · ${point.distanceFt.toLocaleString('en-US')} ft`, point.id));
  }
  menu.addEventListener('change', () => {
    const point = state.data.points.find(sample => sample.id === menu.value);
    if (point) selectPoint(point);
  });
  for (const [view, button] of Object.entries(views)) {
    button.disabled = false;
    button.addEventListener('click', () => setView(view));
  }
  menu.disabled = false;
  map.classList.add('is-ready');
  map.addEventListener('click', queryMap);
  selectPoint(state.data.points.find(point => point.peak));
}

initialize().catch(() => {
  readout.textContent = 'Interactive depths unavailable. The map and CSV are available to download.';
});
