// Zero-Build Book Progress Dashboard

const DAY_MS = 86_400_000;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DONUT_PALETTE = ['#38bdf8', '#a855f7', '#10b981', '#f59e0b', '#ec4899', '#6366f1'];
const FALLBACK_COVER = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="65" height="95" viewBox="0 0 65 95"><rect width="65" height="95" fill="#334155"/><text x="32" y="50" font-size="20" fill="#94a3b8" text-anchor="middle" dominant-baseline="middle">📚</text></svg>'
);

const READERS = {
  artur: { label: 'Artur', file: 'books.json' },
  kasia: { label: 'Kasia', file: 'books-kasia.json' }
};
const DEFAULT_READER = 'artur';

function getInitialReader() {
  const param = new URLSearchParams(window.location.search).get('reader')?.toLowerCase();
  return param && Object.prototype.hasOwnProperty.call(READERS, param) ? param : DEFAULT_READER;
}

const appState = {
  activeReader: getInitialReader(),
  loadSeq: 0,
  books: [],
  analytics: null,
  activeFilter: 'all',
  searchQuery: '',
  theme: localStorage.getItem('theme') || 'dark',
  charts: {}
};

document.addEventListener('DOMContentLoaded', () => {
  applyTheme();
  syncReaderUi();
  setupEventListeners();
  loadBooks();
});

// Formatting & Date Utilities (strictly UTC to avoid DST day-count drift)
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function parseUtcDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function toIsoDate(utcMs) {
  return new Date(utcMs).toISOString().slice(0, 10);
}

function round1(num) {
  return Math.round(num * 10) / 10;
}

function formatDuration(minutes) {
  if (!minutes || minutes <= 0) return '0h';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h && m) return `${h}h ${m}m`;
  return h ? `${h}h` : `${m}m`;
}

function formatRatingStars(rating) {
  if (!rating) return '';
  const full = Math.floor(rating);
  const half = rating % 1 >= 0.5 ? '½' : '';
  return '★'.repeat(full) + half;
}

// Client-Side Analytics Engine
function enrichBooks(rawBooks) {
  const titleCounts = new Map();
  for (const b of rawBooks) {
    const key = b.title.trim().toLowerCase();
    titleCounts.set(key, (titleCounts.get(key) || 0) + 1);
  }

  return rawBooks.map((b) => {
    const startMs = parseUtcDate(b.start_date);
    const endMs = parseUtcDate(b.end_date);
    const days = Math.max(1, Math.round((endMs - startMs) / DAY_MS) + 1);
    return {
      ...b,
      startMs,
      endMs,
      durationDays: days,
      isReread: (titleCounts.get(b.title.trim().toLowerCase()) || 0) > 1,
      year: Number(b.end_date.slice(0, 4))
    };
  });
}

function computeAnalytics(books) {
  let totalPages = 0;
  let totalAudioMin = 0;
  let totalWords = 0;
  let printCount = 0;
  let audioCount = 0;
  let latestEntry = '';

  const genreCounts = new Map();
  const languageCounts = new Map();
  const dailyPages = new Map();
  const dailyAudioMin = new Map();
  const booksByYear = new Map();
  let minMs = Infinity;
  let maxMs = -Infinity;

  for (const b of books) {
    if (b.end_date > latestEntry) latestEntry = b.end_date;
    if (b.startMs < minMs) minMs = b.startMs;
    if (b.endMs > maxMs) maxMs = b.endMs;

    if (b.format === 'audiobook') {
      audioCount += 1;
      totalAudioMin += b.audio_length_minutes || 0;
    } else {
      printCount += 1;
      totalPages += b.pages || 0;
    }
    totalWords += b.word_count || 0;

    for (const g of b.genres || []) {
      genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
    }
    const lang = b.language || 'English';
    languageCounts.set(lang, (languageCounts.get(lang) || 0) + 1);

    if (!booksByYear.has(b.year)) booksByYear.set(b.year, []);
    booksByYear.get(b.year).push(b);

    // Uniform daily spread in full floating-point precision
    const pagesPerDay = b.format === 'book' && b.pages ? b.pages / b.durationDays : 0;
    const minPerDay = b.format === 'audiobook' && b.audio_length_minutes ? b.audio_length_minutes / b.durationDays : 0;

    for (let t = b.startMs; t <= b.endMs; t += DAY_MS) {
      const d = toIsoDate(t);
      if (pagesPerDay > 0) dailyPages.set(d, (dailyPages.get(d) || 0) + pagesPerDay);
      if (minPerDay > 0) dailyAudioMin.set(d, (dailyAudioMin.get(d) || 0) + minPerDay);
    }
  }

  for (const list of booksByYear.values()) {
    list.sort((a, b) => b.end_date.localeCompare(a.end_date));
  }

  // Build continuous daily cumulative timeline & exact monthly buckets
  const timeline = [];
  const monthlyPages = new Map();
  const monthlyAudioMin = new Map();
  let cumPages = 0;
  let cumAudioMin = 0;

  if (minMs <= maxMs) {
    for (let t = minMs; t <= maxMs; t += DAY_MS) {
      const d = toIsoDate(t);
      const p = dailyPages.get(d) || 0;
      const m = dailyAudioMin.get(d) || 0;
      cumPages += p;
      cumAudioMin += m;
      timeline.push({
        ms: t,
        date: d,
        cumulativePages: round1(cumPages),
        cumulativeAudioHours: round1(cumAudioMin / 60)
      });

      const monthKey = d.slice(0, 7);
      monthlyPages.set(monthKey, (monthlyPages.get(monthKey) || 0) + p);
      monthlyAudioMin.set(monthKey, (monthlyAudioMin.get(monthKey) || 0) + m);
    }
  }

  const monthlyStats = buildContinuousMonths(monthlyPages, monthlyAudioMin);

  return {
    kpis: {
      totalBooks: books.length,
      printCount,
      audioCount,
      totalPages,
      totalAudioMin,
      totalWords,
      latestEntry
    },
    years: Array.from(booksByYear.keys()).sort((a, b) => b - a).map((yr) => ({
      year: yr,
      books: booksByYear.get(yr)
    })),
    genres: Array.from(genreCounts.entries()).sort((a, b) => b[1] - a[1]),
    languages: Array.from(languageCounts.entries()).sort((a, b) => b[1] - a[1]),
    timeline,
    monthlyStats
  };
}

function buildContinuousMonths(monthlyPages, monthlyAudioMin) {
  const keys = Array.from(new Set([...monthlyPages.keys(), ...monthlyAudioMin.keys()])).sort();
  if (keys.length === 0) return [];

  let [y, m] = keys[0].split('-').map(Number);
  const [endY, endM] = keys[keys.length - 1].split('-').map(Number);
  const result = [];

  while (y < endY || (y === endY && m <= endM)) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    result.push({
      month: key,
      label: `${MONTH_NAMES[m - 1]} '${String(y).slice(2)}`,
      pages: Math.round(monthlyPages.get(key) || 0),
      audioHours: round1((monthlyAudioMin.get(key) || 0) / 60)
    });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return result;
}

// Theme & Event Wiring
function applyTheme() {
  document.documentElement.setAttribute('data-theme', appState.theme);
  const icon = document.querySelector('.theme-icon');
  if (icon) icon.textContent = appState.theme === 'dark' ? '🌙' : '☀️';
  if (appState.analytics) renderCharts();
}

function syncReaderUi() {
  const reader = READERS[appState.activeReader] || READERS[DEFAULT_READER];
  document.querySelectorAll('.reader-btn').forEach((btn) => {
    const isActive = btn.dataset.reader === appState.activeReader;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });
  const subtitle = document.getElementById('logo-subtitle');
  if (subtitle) subtitle.textContent = `${reader.label} • Completed Books & Audiobooks`;
  const footerCode = document.getElementById('active-data-file');
  if (footerCode) footerCode.textContent = `docs/${reader.file}`;
}

function syncReaderUrl(readerKey) {
  try {
    const url = new URL(window.location.href);
    if (readerKey === DEFAULT_READER) {
      url.searchParams.delete('reader');
    } else {
      url.searchParams.set('reader', readerKey);
    }
    window.history.replaceState(null, '', url);
  } catch (_err) {
    // Ignore history errors in restricted WebViews
  }
}

function setupEventListeners() {
  document.querySelectorAll('.reader-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const nextReader = e.currentTarget.dataset.reader;
      if (!READERS[nextReader] || nextReader === appState.activeReader) return;
      appState.activeReader = nextReader;
      syncReaderUi();
      syncReaderUrl(nextReader);
      loadBooks();
    });
  });

  document.getElementById('theme-toggle').addEventListener('click', () => {
    appState.theme = appState.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('theme', appState.theme);
    applyTheme();
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      e.currentTarget.classList.add('active');
      appState.activeFilter = e.currentTarget.dataset.filter;
      renderYearlySections();
    });
  });

  document.getElementById('search-input').addEventListener('input', (e) => {
    appState.searchQuery = e.target.value.toLowerCase().trim();
    renderYearlySections();
  });

  // Single event delegation for all accordions and expandable book cards
  document.querySelector('.app-container').addEventListener('click', (e) => {
    const header = e.target.closest('.accordion-header');
    if (header) {
      header.closest('.accordion-section')?.classList.toggle('collapsed');
      return;
    }
    const card = e.target.closest('.book-card');
    if (card) {
      card.classList.toggle('expanded');
    }
  });
}

function resetDashboardOnError() {
  appState.books = [];
  appState.analytics = null;

  document.getElementById('kpi-books').textContent = '-';
  document.getElementById('kpi-books-sub').textContent = 'Print & Audio';
  document.getElementById('kpi-pages').textContent = '-';
  document.getElementById('kpi-audio').textContent = '-';
  document.getElementById('kpi-words').textContent = '-';
  document.getElementById('last-updated').textContent = 'Failed to load';

  document.getElementById('count-all').textContent = '0';
  document.getElementById('count-books').textContent = '0';
  document.getElementById('count-audio').textContent = '0';

  Object.keys(appState.charts).forEach(destroyChart);
  document.getElementById('yearly-sections-container').innerHTML =
    '<div class="empty-state">Failed to load reading history.</div>';
}

async function loadBooks() {
  const reader = READERS[appState.activeReader] || READERS[DEFAULT_READER];
  const seq = ++appState.loadSeq;
  try {
    const res = await fetch(reader.file, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    if (seq !== appState.loadSeq) return;
    appState.books = enrichBooks(raw);
    appState.analytics = computeAnalytics(appState.books);
    renderDashboard();
  } catch (err) {
    if (seq !== appState.loadSeq) return;
    console.error(`Failed to load ${reader.file}:`, err);
    resetDashboardOnError();
  }
}

// DOM Rendering
function renderDashboard() {
  const { kpis } = appState.analytics;
  document.getElementById('kpi-books').textContent = kpis.totalBooks;
  document.getElementById('kpi-books-sub').textContent = `${kpis.printCount} print • ${kpis.audioCount} audio`;
  document.getElementById('kpi-pages').textContent = kpis.totalPages.toLocaleString();
  document.getElementById('kpi-audio').textContent = formatDuration(kpis.totalAudioMin);
  document.getElementById('kpi-words').textContent = kpis.totalWords > 0
    ? (kpis.totalWords >= 1_000_000 ? `${(kpis.totalWords / 1_000_000).toFixed(2)}M` : kpis.totalWords.toLocaleString())
    : '—';
  document.getElementById('last-updated').textContent = kpis.latestEntry
    ? `Last entry: ${kpis.latestEntry}`
    : 'No entries yet';

  document.getElementById('count-all').textContent = kpis.totalBooks;
  document.getElementById('count-books').textContent = kpis.printCount;
  document.getElementById('count-audio').textContent = kpis.audioCount;

  renderCharts();
  renderYearlySections();
}

function matchesFilter(book) {
  if (appState.activeFilter !== 'all' && book.format !== appState.activeFilter) return false;
  if (!appState.searchQuery) return true;
  const q = appState.searchQuery;
  return [book.title, book.author, book.language, book.isbn, ...(book.genres || [])]
    .some((field) => field && field.toLowerCase().includes(q));
}

function summarizeBooks(books) {
  const parts = [`${books.length} book${books.length === 1 ? '' : 's'}`];
  const pages = books.reduce((sum, b) => sum + (b.pages || 0), 0);
  const words = books.reduce((sum, b) => sum + (b.word_count || 0), 0);
  const audioMin = books.reduce((sum, b) => sum + (b.audio_length_minutes || 0), 0);

  if (pages > 0) parts.push(`${pages.toLocaleString()} pages`);
  if (words > 0) parts.push(`${words.toLocaleString()} words`);
  if (audioMin > 0) parts.push(`${formatDuration(audioMin)} audio`);
  return parts.join(' • ');
}

function renderYearlySections() {
  if (!appState.analytics) return;
  const container = document.getElementById('yearly-sections-container');
  container.innerHTML = '';

  if (appState.analytics.years.length === 0) {
    container.innerHTML = '<div class="empty-state">No completed titles recorded yet.</div>';
    return;
  }

  for (const yearGroup of appState.analytics.years) {
    const matching = yearGroup.books.filter(matchesFilter);
    if (matching.length === 0 && appState.searchQuery) continue;

    const section = document.createElement('section');
    section.className = 'accordion-section';
    section.innerHTML = `
      <div class="accordion-header">
        <div class="accordion-title-wrap">
          <h2 class="accordion-title">${yearGroup.year}</h2>
          <span class="accordion-subtitle">${escapeHtml(summarizeBooks(matching))}</span>
        </div>
        <span class="accordion-toggle-icon">▼</span>
      </div>
      <div class="accordion-content"></div>
    `;

    const content = section.querySelector('.accordion-content');
    if (matching.length === 0) {
      content.innerHTML = '<div class="empty-state">No completed titles matching current filter.</div>';
    } else {
      for (const b of matching) content.appendChild(createBookCard(b));
    }
    container.appendChild(section);
  }

  if (container.children.length === 0) {
    container.innerHTML = '<div class="empty-state">No completed titles matching current search.</div>';
  }
}

function createBookCard(b) {
  const isAudio = b.format === 'audiobook';
  const formatBadge = isAudio
    ? '<span class="badge badge-audiobook">🎧 Audiobook</span>'
    : '<span class="badge badge-book">📖 Print/E-Book</span>';
  const rereadBadge = b.isReread ? '<span class="badge badge-accent">🔄 Re-read</span>' : '';

  const pills = [];
  const paceRates = [];

  if (isAudio && b.audio_length_minutes) {
    const rate = round1(b.audio_length_minutes / b.durationDays);
    pills.push(`⚡ ${rate} min/day`, `⏱️ ${formatDuration(b.audio_length_minutes)}`);
    paceRates.push(`${rate} min/day`);
  } else {
    if (b.pages) {
      const pRate = round1(b.pages / b.durationDays);
      pills.push(`⚡ ${pRate} pages/day`, `📄 ${b.pages.toLocaleString()} pages`);
      paceRates.push(`${pRate} pages/day`);
    }
    if (b.word_count) {
      const wRate = Math.round(b.word_count / b.durationDays).toLocaleString();
      if (!b.pages) pills.push(`⚡ ${wRate} words/day`);
      pills.push(`📝 ${b.word_count.toLocaleString()} words`);
      paceRates.push(`${wRate} words/day`);
    }
  }
  pills.push(`🌐 ${escapeHtml(b.language || 'English')}`, `🗓️ ${b.durationDays} days`);

  const drawerRows = [
    ['Reading Period', `${escapeHtml(b.start_date)} → ${escapeHtml(b.end_date)} (${b.durationDays} days)`],
    paceRates.length ? ['Daily Pace', escapeHtml(paceRates.join(' • '))] : null,
    b.pages ? ['Page Count', `${b.pages.toLocaleString()} pages`] : null,
    b.word_count ? ['Word Count', `${b.word_count.toLocaleString()} words`] : null,
    isAudio && b.audio_length_minutes
      ? ['Audio Duration', `${formatDuration(b.audio_length_minutes)} (${b.audio_length_minutes} mins)`]
      : null,
    b.isbn ? ['ISBN', escapeHtml(b.isbn)] : null,
    ['Language', escapeHtml(b.language || 'English')]
  ].filter(Boolean);

  const card = document.createElement('div');
  card.className = 'book-card';
  card.innerHTML = `
    <div class="book-main">
      <div class="book-cover-wrap">
        <img class="book-cover" loading="lazy">
      </div>
      <div class="book-info">
        <div class="book-top">
          <div class="book-badges">${formatBadge}${rereadBadge}</div>
          <div class="book-rating">${formatRatingStars(b.rating)}</div>
        </div>
        <div class="book-title">${escapeHtml(b.title)}</div>
        <div class="book-author">by ${escapeHtml(b.author)}</div>
        <div class="book-meta-pills">
          ${pills.map((p) => `<span class="pill">${p}</span>`).join('')}
        </div>
      </div>
    </div>
    <div class="book-drawer">
      ${drawerRows.map(([label, val]) => `
        <div class="drawer-row">
          <span class="drawer-label">${label}:</span>
          <span>${val}</span>
        </div>`).join('')}
      ${b.genres?.length ? `
        <div class="drawer-genres">
          ${b.genres.map((g) => `<span class="genre-tag">${escapeHtml(g)}</span>`).join('')}
        </div>` : ''}
      ${b.notes ? `<div class="drawer-notes">“${escapeHtml(b.notes)}”</div>` : ''}
    </div>
  `;

  const coverImg = card.querySelector('.book-cover');
  coverImg.alt = b.title;
  coverImg.src = b.cover_url || FALLBACK_COVER;
  coverImg.addEventListener('error', (e) => {
    e.currentTarget.src = FALLBACK_COVER;
  }, { once: true });

  return card;
}

// DRY Chart.js Rendering
function getChartTheme() {
  const isDark = appState.theme === 'dark';
  return {
    textColor: isDark ? '#94a3b8' : '#475569',
    gridColor: isDark ? 'rgba(51, 65, 85, 0.4)' : 'rgba(226, 232, 240, 0.8)',
    tooltipBg: isDark ? '#1e293b' : '#ffffff',
    tooltipText: isDark ? '#f8fafc' : '#0f172a'
  };
}

function destroyChart(key) {
  if (appState.charts[key]) {
    appState.charts[key].destroy();
    delete appState.charts[key];
  }
}

function mountChart(key, canvasId, config) {
  const ctx = document.getElementById(canvasId);
  if (!ctx) return;
  destroyChart(key);
  appState.charts[key] = new Chart(ctx, config);
}

function baseTooltip(theme) {
  return {
    backgroundColor: theme.tooltipBg,
    titleColor: theme.tooltipText,
    bodyColor: theme.tooltipText,
    borderColor: theme.gridColor,
    borderWidth: 1,
    multiKeyBackground: theme.tooltipBg,
    boxPadding: 4
  };
}

const INT_AXIS_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
const FRAC_AXIS_STEPS = [1, 2, 2.5, 5, 10];

function cleanFloat(num) {
  return num === 0 ? 0 : Number(num.toPrecision(12));
}

function maxDatasetY(data) {
  let max = 0;
  for (const pt of data || []) {
    const val = typeof pt === 'number' ? pt : pt?.y;
    if (typeof val === 'number' && Number.isFinite(val) && val > max) max = val;
  }
  return max;
}

function niceAxisStep(maxVal, stepCount, integerOnly = false, zeroStep = 1) {
  if (maxVal <= 0) return zeroStep;
  const raw = maxVal / stepCount;
  if (integerOnly && raw <= 1) return 1;

  const exp = Math.floor(Math.log10(raw));
  const base = 10 ** exp;
  const mults = !integerOnly && raw < 1 ? FRAC_AXIS_STEPS : INT_AXIS_STEPS;

  for (const m of mults) {
    const rawCand = cleanFloat(m * base);
    const cand = integerOnly ? Math.ceil(rawCand) : rawCand;
    if (cand * stepCount >= maxVal - 1e-9) return cand;
  }
  const fallback = cleanFloat(10 * base);
  return integerOnly ? Math.ceil(fallback) : fallback;
}

function axisStepPenalty(step) {
  if (step <= 0) return 0;
  const base = 10 ** Math.floor(Math.log10(step));
  const norm = cleanFloat(step / base);
  if (norm === 1 || norm === 2 || norm === 5 || norm === 10) return 0;
  if (norm === 2.5) return 0.03;
  if (norm === 1.5 || norm === 4 || norm === 8) return 0.06;
  return 0.1;
}

function buildAlignedDualAxisSpec(maxPages, maxHours) {
  let best = null;

  for (const stepCount of [4, 5, 6]) {
    const yStep = niceAxisStep(maxPages, stepCount, true, 10);
    const hoursIntOnly = maxHours >= stepCount || maxHours <= 0;
    const y1Step = niceAxisStep(maxHours, stepCount, hoursIntOnly, 1);
    const yMax = cleanFloat(yStep * stepCount);
    const y1Max = cleanFloat(y1Step * stepCount);

    const yWaste = maxPages > 0 ? (yMax - maxPages) / yMax : 0;
    const y1Waste = maxHours > 0 ? (y1Max - maxHours) / y1Max : 0;
    const countPenalty = stepCount === 5 ? 0 : (stepCount === 4 ? 0.02 : 0.04);
    const score = yWaste + y1Waste + axisStepPenalty(yStep) + axisStepPenalty(y1Step) + countPenalty;

    if (!best || score < best.score) {
      best = { score, stepCount, yStep, y1Step, yMax, y1Max };
    }
  }

  const yTicks = [];
  const y1Ticks = [];
  for (let i = 0; i <= best.stepCount; i += 1) {
    yTicks.push(cleanFloat(i * best.yStep));
    y1Ticks.push(cleanFloat(i * best.y1Step));
  }

  return {
    stepCount: best.stepCount,
    yMax: best.yMax,
    yTicks,
    y1Max: best.y1Max,
    y1Ticks
  };
}

function buildTimeAxisSpec(minMs, maxMs) {
  if (minMs === maxMs) {
    return {
      min: minMs - DAY_MS,
      max: maxMs + DAY_MS,
      ticks: [minMs],
      formatTick: (ms) => {
        const d = new Date(ms);
        return `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()} '${String(d.getUTCFullYear()).slice(2)}`;
      }
    };
  }

  const start = new Date(minMs);
  const end = new Date(maxMs);
  const startY = start.getUTCFullYear();
  const startM = start.getUTCMonth();
  const endY = end.getUTCFullYear();
  const endM = end.getUTCMonth();
  const totalMonths = (endY - startY) * 12 + (endM - startM) + 1;

  let monthStep = 1;
  if (totalMonths > 96) monthStep = 12 * Math.max(1, Math.ceil(totalMonths / 120));
  else if (totalMonths > 48) monthStep = 6;
  else if (totalMonths > 26) monthStep = 3;
  else if (totalMonths > 13) monthStep = 2;

  const monthTicks = [];
  for (let y = startY; y <= endY; y += 1) {
    if (monthStep >= 12 && (y - startY) % Math.round(monthStep / 12) !== 0) continue;
    const mStride = monthStep >= 12 ? 12 : monthStep;
    for (let m = 0; m < 12; m += mStride) {
      const tickMs = Date.UTC(y, m, 1);
      if (tickMs >= minMs && tickMs <= maxMs) monthTicks.push(tickMs);
    }
  }

  if (monthTicks.length >= 2) {
    return {
      min: minMs,
      max: maxMs,
      ticks: monthTicks,
      formatTick: (ms) => {
        const d = new Date(ms);
        return `${MONTH_NAMES[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)}`;
      }
    };
  }

  // Short date range (< 2 month boundaries): use uniform multi-day intervals
  const spanDays = Math.max(1, Math.round((maxMs - minMs) / DAY_MS));
  const dayStep = [1, 2, 5, 7, 10, 14].find((s) => Math.ceil(spanDays / s) <= 7) || Math.ceil(spanDays / 6);
  const dayTicks = [];
  for (let t = minMs; t <= maxMs; t += dayStep * DAY_MS) dayTicks.push(t);

  return {
    min: minMs,
    max: maxMs,
    ticks: dayTicks,
    formatTick: (ms) => {
      const d = new Date(ms);
      return `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}`;
    }
  };
}

function renderDualAxisChart(key, canvasId, type, labels, pagesDataset, audioDataset, optionsOverride = {}) {
  const theme = getChartTheme();
  const xScale = optionsOverride.xScale || {
    grid: { color: theme.gridColor },
    ticks: { color: theme.textColor, font: { size: 10 } }
  };
  const dualAxisSpec = buildAlignedDualAxisSpec(
    maxDatasetY(pagesDataset.data),
    maxDatasetY(audioDataset.data)
  );
  const tooltipConfig = {
    ...baseTooltip(theme),
    callbacks: {
      labelColor: (item) => {
        const color = item.dataset.borderColor || item.dataset.backgroundColor;
        return {
          borderColor: color,
          backgroundColor: color,
          borderWidth: 0,
          borderRadius: 2
        };
      },
      ...(optionsOverride.tooltipCallbacks || {})
    }
  };
  const chartData = labels ? { labels, datasets: [pagesDataset, audioDataset] } : { datasets: [pagesDataset, audioDataset] };

  mountChart(key, canvasId, {
    type,
    data: chartData,
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          align: 'start',
          labels: {
            color: theme.textColor,
            boxWidth: 12,
            boxHeight: 12,
            useBorderRadius: true,
            borderRadius: 3,
            padding: 12,
            font: { size: 11, weight: '600' }
          }
        },
        tooltip: tooltipConfig
      },
      scales: {
        x: xScale,
        y: {
          type: 'linear',
          position: 'left',
          min: 0,
          max: dualAxisSpec.yMax,
          afterBuildTicks: (axis) => {
            axis.ticks = dualAxisSpec.yTicks.map((value) => ({ value }));
          },
          grid: { color: theme.gridColor },
          ticks: { color: theme.textColor, font: { size: 10 }, autoSkip: false },
          title: { display: true, text: 'Pages', color: '#38bdf8', font: { size: 11 } }
        },
        y1: {
          type: 'linear',
          position: 'right',
          min: 0,
          max: dualAxisSpec.y1Max,
          afterBuildTicks: (axis) => {
            axis.ticks = dualAxisSpec.y1Ticks.map((value) => ({ value }));
          },
          grid: { drawOnChartArea: false },
          ticks: { color: theme.textColor, font: { size: 10 }, autoSkip: false },
          title: { display: true, text: 'Hours', color: '#a855f7', font: { size: 11 } }
        }
      }
    }
  });
}

function renderDonutChart(key, canvasId, labels, values, colors = DONUT_PALETTE) {
  if (labels.length === 0 || values.every((v) => v === 0)) {
    destroyChart(key);
    return;
  }
  const theme = getChartTheme();
  mountChart(key, canvasId, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{ data: values, backgroundColor: colors, borderColor: theme.tooltipBg, borderWidth: 2 }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '65%',
      plugins: {
        legend: {
          position: 'right',
          labels: {
            color: theme.textColor,
            boxWidth: 12,
            boxHeight: 12,
            useBorderRadius: true,
            borderRadius: 3,
            font: { size: 10 }
          }
        },
        tooltip: baseTooltip(theme)
      }
    }
  });
}

function renderCharts() {
  if (typeof Chart === 'undefined' || !appState.analytics) return;
  const { timeline, monthlyStats, genres, languages, kpis } = appState.analytics;

  if (timeline.length > 0) {
    const theme = getChartTheme();
    const axisSpec = buildTimeAxisSpec(timeline[0].ms, timeline[timeline.length - 1].ms);
    renderDualAxisChart(
      'cumulative',
      'cumulativeChart',
      'line',
      null,
      {
        label: 'Cumulative Pages (Print/E-Book)',
        data: timeline.map((p) => ({ x: p.ms, y: p.cumulativePages })),
        borderColor: '#38bdf8',
        backgroundColor: 'rgba(56, 189, 248, 0.1)',
        fill: true,
        cubicInterpolationMode: 'monotone',
        tension: 0.15,
        borderWidth: 2.5,
        pointRadius: 0,
        pointHoverRadius: 5,
        yAxisID: 'y'
      },
      {
        label: 'Cumulative Audio (Hours)',
        data: timeline.map((p) => ({ x: p.ms, y: p.cumulativeAudioHours })),
        borderColor: '#a855f7',
        backgroundColor: 'rgba(168, 85, 247, 0.1)',
        fill: true,
        cubicInterpolationMode: 'monotone',
        tension: 0.15,
        borderWidth: 2.5,
        pointRadius: 0,
        pointHoverRadius: 5,
        yAxisID: 'y1'
      },
      {
        xScale: {
          type: 'linear',
          min: axisSpec.min,
          max: axisSpec.max,
          grid: { color: theme.gridColor },
          afterBuildTicks: (axis) => {
            axis.ticks = axisSpec.ticks.map((value) => ({ value }));
          },
          ticks: {
            color: theme.textColor,
            font: { size: 10 },
            maxRotation: 0,
            autoSkip: true,
            autoSkipPadding: 14,
            callback: (val) => axisSpec.formatTick(val)
          }
        },
        tooltipCallbacks: {
          title: (items) => (items.length ? toIsoDate(items[0].parsed.x) : ''),
          label: (item) => {
            const unit = item.dataset.yAxisID === 'y1' ? 'h' : ' pages';
            return `${item.dataset.label}: ${item.parsed.y.toLocaleString()}${unit}`;
          }
        }
      }
    );
  } else {
    destroyChart('cumulative');
  }

  if (monthlyStats.length > 0) {
    renderDualAxisChart(
      'monthly',
      'monthlyChart',
      'bar',
      monthlyStats.map((m) => m.label),
      { label: 'Pages Read', data: monthlyStats.map((m) => m.pages), backgroundColor: 'rgba(56, 189, 248, 0.85)', borderRadius: 4, yAxisID: 'y' },
      { label: 'Audio Hours', data: monthlyStats.map((m) => m.audioHours), backgroundColor: 'rgba(168, 85, 247, 0.85)', borderRadius: 4, yAxisID: 'y1' }
    );
  } else {
    destroyChart('monthly');
  }

  const topGenres = genres.slice(0, 6);
  renderDonutChart('genre', 'genreChart', topGenres.map(([g]) => g), topGenres.map(([, c]) => c));
  renderDonutChart('format', 'formatChart', ['Print / E-Books', 'Audiobooks'], [kpis.printCount, kpis.audioCount], ['#10b981', '#a855f7']);
  renderDonutChart('language', 'languageChart', languages.map(([l]) => l), languages.map(([, c]) => c), ['#06b6d4', '#f59e0b', '#3b82f6', '#ec4899', '#10b981', '#8b5cf6']);
}
