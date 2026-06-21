'use strict';

const API_URL = '/api/search';
let currentSuppliers = [];

// ── Init ────────────────────────────────────────────
document.getElementById('searchForm').addEventListener('submit', handleSearch);
document.getElementById('sortSelect').addEventListener('change', renderSuppliers);

document.querySelectorAll('.example-tag').forEach(btn => {
  btn.addEventListener('click', () => {
    document.getElementById('queryInput').value = btn.dataset.query;
    if (btn.dataset.region) {
      document.getElementById('regionInput').value = btn.dataset.region;
    }
    document.getElementById('searchForm').requestSubmit();
  });
});

// ── Search ───────────────────────────────────────────
async function handleSearch(e) {
  e.preventDefault();

  const query    = document.getElementById('queryInput').value.trim();
  const region   = document.getElementById('regionInput').value.trim();
  const category = document.getElementById('categorySelect').value;

  if (!query) return;

  setLoading(true);
  hideResults();

  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, region, category }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Ошибка сервера' }));
      throw new Error(err.detail || `HTTP ${res.status}`);
    }

    const data = await res.json();
    currentSuppliers = data.suppliers || [];

    setResultsInfo(data);
    renderSuppliers();
    showResults();

  } catch (err) {
    showToast(err.message);
  } finally {
    setLoading(false);
  }
}

// ── Render ────────────────────────────────────────────
function renderSuppliers() {
  const sortBy = document.getElementById('sortSelect').value;

  const sorted = [...currentSuppliers].sort((a, b) => {
    if (sortBy === 'rating') return (b.rating || 0) - (a.rating || 0);
    if (sortBy === 'name')   return (a.name || '').localeCompare(b.name || '', 'ru');
    return (b.recommendation_score || 0) - (a.recommendation_score || 0);
  });

  document.getElementById('suppliersGrid').innerHTML =
    sorted.map(supplierCard).join('');
}

function supplierCard(s) {
  const score = s.recommendation_score ?? 0;
  const scoreClass = score >= 75 ? 'score-high' : score >= 50 ? 'score-mid' : 'score-low';

  const stars = renderStars(s.rating);

  const certs = (s.certificates || [])
    .map(c => `<span class="cert-chip">${esc(c)}</span>`)
    .join('');

  const deliveryRegions = (s.delivery_regions || []).slice(0, 5)
    .map(r => `<span class="region-chip">${esc(r)}</span>`)
    .join('');

  const recBox = s.recommendation_reason ? `
    <div class="rec-box">
      <svg class="rec-check" viewBox="0 0 16 16" fill="none">
        <circle cx="8" cy="8" r="7" fill="#52B788"/>
        <path d="m4.5 8 2.5 2.5 4-5" stroke="white" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span>${esc(s.recommendation_reason)}</span>
    </div>` : '';

  const minOrderRow = s.min_order ? detailItem('Мин. заказ', s.min_order) : '';
  const priceRow    = s.price_range ? detailItem('Цена', s.price_range) : '';
  const deliveryRow = s.delivery    ? detailItem('Доставка', s.delivery, true) : '';

  const contacts = buildContacts(s);
  const notesBox = s.notes ? `<div class="notes-box">${esc(s.notes)}</div>` : '';

  const certsSection = certs ? `
    <div>
      <div class="detail-label" style="margin-bottom:6px">Сертификаты</div>
      <div class="chips-group">${certs}</div>
    </div>` : '';

  const regionsSection = deliveryRegions ? `
    <div>
      <div class="detail-label" style="margin-bottom:6px">Регионы доставки</div>
      <div class="chips-group">${deliveryRegions}</div>
    </div>` : '';

  return `
    <article class="supplier-card">
      <div class="card-top">
        <div class="card-header-row">
          <h2 class="supplier-name">${esc(s.name)}</h2>
          <div class="score-badge ${scoreClass}">
            <span class="score-value">${score}</span>
            <span class="score-label">балл</span>
          </div>
        </div>
        <div class="meta-row">
          <span class="category-badge">${esc(s.category || '')}</span>
          <div class="stars-row">
            <span class="stars">${stars}</span>
            <span class="rating-val">${(s.rating || 0).toFixed(1)}</span>
          </div>
          ${s.region ? `<span class="region-text">${esc(s.region)}</span>` : ''}
        </div>
        <p class="supplier-description">${esc(s.description || '')}</p>
      </div>

      ${recBox}

      <div class="card-body">
        ${(minOrderRow || priceRow || deliveryRow) ? `
          <div class="details-grid">
            ${minOrderRow}
            ${priceRow}
            ${deliveryRow}
          </div>` : ''}

        ${certsSection}
        ${regionsSection}

        ${contacts ? `<div class="contacts-row">${contacts}</div>` : ''}
        ${notesBox}
      </div>
    </article>`;
}

function detailItem(label, value, full = false) {
  return `
    <div class="detail-item${full ? ' full' : ''}">
      <span class="detail-label">${label}</span>
      <span class="detail-value">${esc(value)}</span>
    </div>`;
}

function buildContacts(s) {
  const parts = [];
  const c = s.contacts || {};

  if (c.phone) {
    parts.push(`
      <a href="tel:${esc(c.phone)}" class="contact-link">
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
          <path d="M3 5a2 2 0 0 1 2-2h1.5a1 1 0 0 1 .97.757l.8 3.2a1 1 0 0 1-.287.993l-1.21 1.21a11.05 11.05 0 0 0 4.267 4.267l1.21-1.21a1 1 0 0 1 .993-.288l3.2.8A1 1 0 0 1 17 13.5V15a2 2 0 0 1-2 2C7.163 17 3 12.837 3 8V5Z"
            stroke="currentColor" stroke-width="1.5" fill="none"/>
        </svg>
        ${esc(c.phone)}
      </a>`);
  }

  if (c.email) {
    parts.push(`
      <a href="mailto:${esc(c.email)}" class="contact-link">
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
          <rect x="2" y="4" width="16" height="12" rx="2" stroke="currentColor" stroke-width="1.5"/>
          <path d="m2 7 8 5 8-5" stroke="currentColor" stroke-width="1.5"/>
        </svg>
        ${esc(c.email)}
      </a>`);
  }

  if (s.website) {
    parts.push(`
      <a href="${esc(s.website)}" target="_blank" rel="noopener noreferrer" class="contact-link">
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none">
          <circle cx="10" cy="10" r="8" stroke="currentColor" stroke-width="1.5"/>
          <path d="M10 2C10 2 7 6 7 10s3 8 3 8M10 2c0 0 3 4 3 8s-3 8-3 8M2 10h16"
            stroke="currentColor" stroke-width="1.5"/>
        </svg>
        Сайт
      </a>`);
  }

  return parts.join('');
}

function renderStars(rating) {
  const r = Math.round((rating || 0) * 2) / 2;
  let s = '';
  for (let i = 1; i <= 5; i++) {
    s += i <= r ? '★' : (i - 0.5 === r ? '½' : '☆');
  }
  return s;
}

// ── UI helpers ────────────────────────────────────────
const LOADING_STEPS = [
  { text: 'Ищем поставщиков в интернете...', sub: 'Запускаем параллельный поиск по трём запросам' },
  { text: 'Открываем сайты поставщиков...', sub: 'Загружаем и анализируем страницы' },
  { text: 'ИИ изучает данные...', sub: 'DeepSeek извлекает контакты, цены и условия' },
  { text: 'Формируем карточки...', sub: 'Почти готово — оцениваем и сортируем результаты' },
];
let _loadingTimer = null;

function setLoading(on) {
  document.getElementById('loadingOverlay').hidden = !on;
  const btn = document.getElementById('searchBtn');
  btn.disabled = on;
  btn.textContent = on ? 'Ищем...' : 'Найти поставщиков';

  clearInterval(_loadingTimer);
  if (on) {
    let step = 0;
    const textEl = document.querySelector('.loading-text');
    const subEl  = document.querySelector('.loading-sub');
    const update = () => {
      const s = LOADING_STEPS[step % LOADING_STEPS.length];
      textEl.textContent = s.text;
      subEl.textContent  = s.sub;
      step++;
    };
    update();
    _loadingTimer = setInterval(update, 4000);
  }
}

function showResults() {
  document.getElementById('resultsSection').hidden = false;
}

function hideResults() {
  document.getElementById('resultsSection').hidden = true;
}

function setResultsInfo(data) {
  const regionPart = data.region && data.region !== 'Вся Россия'
    ? ` в <strong>${esc(data.region)}</strong>` : '';
  document.getElementById('resultsInfo').innerHTML =
    `Найдено <strong>${data.total}</strong> поставщиков для «<strong>${esc(data.query)}</strong>»${regionPart}`;
}

function showToast(msg) {
  const t = document.getElementById('errorToast');
  t.textContent = msg;
  t.hidden = false;
  setTimeout(() => { t.hidden = true; }, 6000);
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
