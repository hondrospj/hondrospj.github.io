const header = document.querySelector('[data-header]');
const menuToggle = document.querySelector('.menu-toggle');
const nav = document.querySelector('.site-nav');

const updateHeader = () => header?.classList.toggle('is-scrolled', window.scrollY > 24);
updateHeader();
window.addEventListener('scroll', updateHeader, { passive: true });

menuToggle?.addEventListener('click', () => {
  const open = menuToggle.getAttribute('aria-expanded') === 'true';
  menuToggle.setAttribute('aria-expanded', String(!open));
  nav?.classList.toggle('is-open', !open);
  document.body.style.overflow = open ? '' : 'hidden';
});

nav?.querySelectorAll('a').forEach((link) => {
  link.addEventListener('click', () => {
    menuToggle?.setAttribute('aria-expanded', 'false');
    nav.classList.remove('is-open');
    document.body.style.overflow = '';
  });
});

const researchTopics = {
  flooding: {
    code: 'RF.01 / WATER LEVEL',
    title: 'When does water become disruption?',
    copy: 'I study the local thresholds where high tide, surge, waves, rainfall, and drainage combine to turn a forecast number into flooded streets and real consequences.'
  },
  shoreline: {
    code: 'RF.02 / POSITION',
    title: 'Where is the shoreline moving—and why?',
    copy: 'Repeated surveys and imagery reveal patterns of erosion, recovery, and intervention across beaches, dunes, inlets, and engineered shorelines.'
  },
  sediment: {
    code: 'RF.03 / MATERIAL',
    title: 'Where does the sand go next?',
    copy: 'Sediment size, volume, and transport connect individual storms to the longer story of beach change, nourishment performance, and coastal resilience.'
  },
  geospatial: {
    code: 'RF.04 / LOCATION',
    title: 'How can a map become a decision tool?',
    copy: 'I build geospatial workflows that connect elevation, water levels, imagery, and infrastructure—then make those relationships clear at a useful local scale.'
  },
  habitat: {
    code: 'RF.05 / ECOLOGY',
    title: 'Where can back-bay habitat persist?',
    copy: 'I’m interested in mapping environmental conditions that shape habitat suitability as sea levels rise and back-bay shorelines continue to adjust.'
  },
  communication: {
    code: 'RF.06 / PEOPLE',
    title: 'What makes risk information actionable?',
    copy: 'Effective communication links an accurate forecast to a familiar place, a clear timeframe, and an understandable next step—without flattening the science.'
  }
};

const tabs = [...document.querySelectorAll('[data-topic]')];
const panel = document.querySelector('#research-panel');
const panelCode = document.querySelector('[data-panel-code]');
const panelTitle = document.querySelector('[data-panel-title]');
const panelCopy = document.querySelector('[data-panel-copy]');

function selectTopic(tab) {
  const topic = researchTopics[tab.dataset.topic];
  if (!topic) return;
  tabs.forEach((item) => item.setAttribute('aria-selected', String(item === tab)));
  panel?.setAttribute('aria-labelledby', tab.id);
  panelCode.textContent = topic.code;
  panelTitle.textContent = topic.title;
  panelCopy.textContent = topic.copy;
}

tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectTopic(tab));
  tab.addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(event.key)) return;
    event.preventDefault();
    const direction = ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1;
    const nextTab = tabs[(index + direction + tabs.length) % tabs.length];
    nextTab.focus();
    selectTopic(nextTab);
  });
});

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const revealItems = document.querySelectorAll('.reveal');
if (reducedMotion || !('IntersectionObserver' in window)) {
  revealItems.forEach((item) => item.classList.add('is-visible'));
} else {
  const observer = new IntersectionObserver((entries, instance) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-visible');
      instance.unobserve(entry.target);
    });
  }, { threshold: 0.12 });
  revealItems.forEach((item) => observer.observe(item));
}

document.querySelector('[data-year]').textContent = new Date().getFullYear();
