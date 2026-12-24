// Zero-Build Book Progress Dashboard

const DAY_MS = 86_400_000;
const DAYS_PER_YEAR = 365.25;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DONUT_PALETTE = ['#38bdf8', '#a855f7', '#10b981', '#f59e0b', '#ec4899', '#6366f1'];
const FALLBACK_COVER = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="65" height="95" viewBox="0 0 65 95"><rect width="65" height="95" fill="#334155"/><text x="32" y="50" font-size="20" fill="#94a3b8" text-anchor="middle" dominant-baseline="middle">📚</text></svg>'
);

const READERS = {
  artur: { label: 'Artur', file: 'books.json' },
  kasia: { label: 'Kasia', file: 'books-kasia.json' }
};
const COMPARE_MODE = 'compare';
const DEFAULT_READER = 'artur';

function getInitialReader() {
  const param = new URLSearchParams(window.location.search).get('reader')?.toLowerCase();
  if (param === COMPARE_MODE) return COMPARE_MODE;
  return param && Object.prototype.hasOwnProperty.call(READERS, param) ? param : DEFAULT_READER;
}

const appState = {
  activeReader: getInitialReader(),
  loadSeq: 0,
  books: [],
  analytics: null,
  comparison: null,
  activeFilter: 'all',
  searchQuery: '',
  volumeMode: 'monthly',
  authorMetric: 'titles',
  compareMetric: 'pp_day',
  theme: localStorage.getItem('theme') || 'dark',
  charts: {}
};

document.addEventListener('DOMContentLoaded', () => {
  applyTheme();
  syncReaderUi();
  setupEventListeners();
  loadActiveView();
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

function getTodayUtcMs(now = new Date()) {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

function round1(num) {
  return Math.round(num * 10) / 10;
}

function median(values) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function formatDuration(minutes) {
  if (!minutes || minutes <= 0) return '0h';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h && m) return `${h.toLocaleString()}h ${m}m`;
  return h ? `${h.toLocaleString()}h` : `${m}m`;
}

function formatCompactWords(words) {
  if (!words || words <= 0) return '0';
  if (words >= 1_000_000) return `${(words / 1_000_000).toFixed(2)}M`;
  if (words >= 10_000) return `${Math.round(words / 1_000)}k`;
  return Math.round(words).toLocaleString();
}

function formatRatingStars(rating) {
  if (!rating) return '';
  const full = Math.floor(rating);
  const half = rating % 1 >= 0.5 ? '½' : '';
  return '★'.repeat(full) + half;
}

function getYearActiveDays(year, minStartMs, anchorEndMs) {
  if (!Number.isFinite(minStartMs) || !Number.isFinite(anchorEndMs)) return 0;
  const yrStart = Math.max(Date.UTC(year, 0, 1), minStartMs);
  const yrEnd = Math.min(Date.UTC(year, 11, 31), anchorEndMs);
  if (yrEnd < yrStart) return 0;
  return Math.max(1, Math.round((yrEnd - yrStart) / DAY_MS) + 1);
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

function computeAnalytics(books, todayMs = getTodayUtcMs()) {
  let totalPages = 0;
  let totalAudioMin = 0;
  let totalWords = 0;
  let totalPrintWords = 0;
  let printPagesBookCount = 0;
  let printWordsBookCount = 0;
  let printCount = 0;
  let audioCount = 0;
  let latestEntry = '';

  const genreCounts = new Map();
  const languageCounts = new Map();
  const authorMap = new Map();
  const dailyPages = new Map();
  const dailyAudioMin = new Map();
  const booksByYear = new Map();
  const rereadTitles = new Set();

  let minMs = Infinity;
  let maxMs = -Infinity;
  let minPrintMs = Infinity;
  let minAudioMs = Infinity;
  let minWordsMs = Infinity;

  const printRates = [];
  const printDurations = [];
  const allDurations = [];

  for (const b of books) {
    if (b.end_date > latestEntry) latestEntry = b.end_date;
    if (b.startMs < minMs) minMs = b.startMs;
    if (b.endMs > maxMs) maxMs = b.endMs;
    if (b.isReread) rereadTitles.add(b.title.trim().toLowerCase());
    allDurations.push(b.durationDays);

    if (b.format === 'audiobook') {
      audioCount += 1;
      totalAudioMin += b.audio_length_minutes || 0;
      if (b.startMs < minAudioMs) minAudioMs = b.startMs;
    } else {
      printCount += 1;
      totalPages += b.pages || 0;
      if (b.startMs < minPrintMs) minPrintMs = b.startMs;
      printDurations.push(b.durationDays);
      if (b.pages) {
        printPagesBookCount += 1;
        printRates.push(b.pages / b.durationDays);
      }
      if (b.word_count) {
        totalPrintWords += b.word_count;
        printWordsBookCount += 1;
      }
    }
    if (b.word_count) {
      totalWords += b.word_count;
      if (b.startMs < minWordsMs) minWordsMs = b.startMs;
    }

    for (const g of b.genres || []) {
      genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
    }
    const lang = b.language || 'English';
    languageCounts.set(lang, (languageCounts.get(lang) || 0) + 1);

    const authorName = b.author.trim();
    if (!authorMap.has(authorName)) {
      authorMap.set(authorName, {
        author: authorName,
        titles: 0,
        printCount: 0,
        audioCount: 0,
        pages: 0,
        words: 0,
        audioMin: 0
      });
    }
    const aStat = authorMap.get(authorName);
    aStat.titles += 1;
    if (b.format === 'audiobook') {
      aStat.audioCount += 1;
      aStat.audioMin += b.audio_length_minutes || 0;
    } else {
      aStat.printCount += 1;
      aStat.pages += b.pages || 0;
    }
    aStat.words += b.word_count || 0;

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

  // Span & averages strictly from tracking start till today (not rolling 365d)
  const hasBooks = books.length > 0 && minMs <= maxMs;
  const anchorEndMs = hasBooks ? Math.max(todayMs, maxMs) : todayMs;
  const elapsedDays = hasBooks ? Math.max(1, Math.round((anchorEndMs - minMs) / DAY_MS) + 1) : 0;
  const elapsedYears = elapsedDays / DAYS_PER_YEAR;

  const printElapsedDays = printCount > 0 ? Math.max(1, Math.round((anchorEndMs - minPrintMs) / DAY_MS) + 1) : 0;
  const printElapsedYears = printElapsedDays / DAYS_PER_YEAR;

  const audioElapsedDays = audioCount > 0 ? Math.max(1, Math.round((anchorEndMs - minAudioMs) / DAY_MS) + 1) : 0;
  const audioElapsedYears = audioElapsedDays / DAYS_PER_YEAR;

  const wordsElapsedDays = totalWords > 0 && Number.isFinite(minWordsMs)
    ? Math.max(1, Math.round((anchorEndMs - minWordsMs) / DAY_MS) + 1)
    : 0;
  const wordsElapsedYears = wordsElapsedDays / DAYS_PER_YEAR;

  const averages = {
    sinceDate: hasBooks ? toIsoDate(minMs) : '',
    anchorEndDate: hasBooks ? toIsoDate(anchorEndMs) : '',
    elapsedDays,
    elapsedYears,
    booksPerYear: elapsedYears > 0 ? round1(books.length / elapsedYears) : 0,
    printBooksPerYear: printElapsedYears > 0 ? round1(printCount / printElapsedYears) : 0,
    pagesPerYear: printElapsedYears > 0 ? Math.round(totalPages / printElapsedYears) : 0,
    pagesPerDay: printElapsedDays > 0 ? round1(totalPages / printElapsedDays) : 0,
    wordsPerYear: wordsElapsedYears > 0 ? Math.round(totalWords / wordsElapsedYears) : 0,
    wordsPerDay: wordsElapsedDays > 0 ? Math.round(totalWords / wordsElapsedDays) : 0,
    audioHoursPerYear: audioElapsedYears > 0 ? Math.round((totalAudioMin / 60) / audioElapsedYears) : 0,
    audioHoursPerDay: audioElapsedDays > 0 ? round1((totalAudioMin / 60) / audioElapsedDays) : 0,
    audioMinPerDay: audioElapsedDays > 0 ? Math.round(totalAudioMin / audioElapsedDays) : 0
  };

  // Author discovery tracking chronologically by year
  const seenAuthors = new Set();
  const discoveryByYear = new Map();
  const ascYears = Array.from(booksByYear.keys()).sort((a, b) => a - b);
  for (const yr of ascYears) {
    const yrAuthors = new Set(booksByYear.get(yr).map((b) => b.author.trim()));
    let newCount = 0;
    for (const a of yrAuthors) {
      if (!seenAuthors.has(a)) {
        newCount += 1;
        seenAuthors.add(a);
      }
    }
    discoveryByYear.set(yr, { uniqueAuthors: yrAuthors.size, newAuthors: newCount });
  }
  const latestYear = ascYears.length ? ascYears[ascYears.length - 1] : null;
  const latestDiscovery = latestYear ? discoveryByYear.get(latestYear) : null;

  // Build continuous daily cumulative timeline, monthly buckets & yearly volume buckets
  const timeline = [];
  const monthlyPages = new Map();
  const monthlyAudioMin = new Map();
  const yearlyDailyPages = new Map();
  const yearlyDailyAudioMin = new Map();
  let cumPages = 0;
  let cumAudioMin = 0;

  if (hasBooks) {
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

      const yrKey = Number(d.slice(0, 4));
      yearlyDailyPages.set(yrKey, (yearlyDailyPages.get(yrKey) || 0) + p);
      yearlyDailyAudioMin.set(yrKey, (yearlyDailyAudioMin.get(yrKey) || 0) + m);
    }
  }

  const monthlyStats = buildContinuousMonths(monthlyPages, monthlyAudioMin);
  const yearlyVolumeStats = buildContinuousYears(hasBooks, minMs, maxMs, yearlyDailyPages, yearlyDailyAudioMin, booksByYear);

  const authors = Array.from(authorMap.values()).map((a) => ({
    ...a,
    audioHours: round1(a.audioMin / 60)
  }));

  const sumPrintDurationDays = printDurations.reduce((acc, d) => acc + d, 0);
  const dna = {
    avgPagesPerBook: printPagesBookCount > 0 ? Math.round(totalPages / printPagesBookCount) : 0,
    avgWordsPerBook: printWordsBookCount > 0 ? Math.round(totalPrintWords / printWordsBookCount) : 0,
    avgWordsPerPage: totalPages > 0 && totalPrintWords > 0 ? Math.round(totalPrintWords / totalPages) : 0,
    meanBookPagesPerDay: printRates.length > 0 ? round1(printRates.reduce((a, c) => a + c, 0) / printRates.length) : 0,
    medianBookPagesPerDay: printRates.length > 0 ? round1(median(printRates)) : 0,
    weightedActivePagesPerDay: sumPrintDurationDays > 0 ? round1(totalPages / sumPrintDurationDays) : 0,
    meanPrintDays: printDurations.length > 0 ? round1(sumPrintDurationDays / printDurations.length) : 0,
    medianPrintDays: printDurations.length > 0 ? round1(median(printDurations)) : 0,
    meanFinishDays: allDurations.length > 0 ? round1(allDurations.reduce((a, c) => a + c, 0) / allDurations.length) : 0,
    medianFinishDays: allDurations.length > 0 ? round1(median(allDurations)) : 0,
    avgAudioMin: audioCount > 0 ? Math.round(totalAudioMin / audioCount) : 0,
    uniqueAuthors: authors.length,
    rereadTitleCount: rereadTitles.size,
    latestYear,
    latestDiscovery
  };

  const years = Array.from(booksByYear.keys()).sort((a, b) => b - a).map((yr) => {
    const yrBooks = booksByYear.get(yr);
    const yrPrints = yrBooks.filter((b) => b.format === 'book');
    const yrAudios = yrBooks.filter((b) => b.format === 'audiobook');
    const yrPages = yrPrints.reduce((s, b) => s + (b.pages || 0), 0);
    const yrWords = yrBooks.reduce((s, b) => s + (b.word_count || 0), 0);
    const yrAudioMin = yrAudios.reduce((s, b) => s + (b.audio_length_minutes || 0), 0);
    const activeDays = printCount > 0 ? getYearActiveDays(yr, minPrintMs, anchorEndMs) : 0;
    return {
      year: yr,
      books: yrBooks,
      printCount: yrPrints.length,
      audioCount: yrAudios.length,
      pages: yrPages,
      words: yrWords,
      audioMin: yrAudioMin,
      activeDays,
      pagesPerDay: activeDays > 0 ? round1(yrPages / activeDays) : 0
    };
  });

  const records = computePersonalRecords(books, authors, monthlyStats, years);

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
    averages,
    dna,
    records,
    authors,
    years,
    minStartMs: hasBooks ? minMs : null,
    anchorEndMs: hasBooks ? anchorEndMs : null,
    genres: Array.from(genreCounts.entries()).sort((a, b) => b[1] - a[1]),
    languages: Array.from(languageCounts.entries()).sort((a, b) => b[1] - a[1]),
    timeline,
    monthlyStats,
    yearlyVolumeStats
  };
}

function computePersonalRecords(books, authors, monthlyStats, years) {
  const printBooks = books.filter((b) => b.format === 'book' && b.pages);
  const audioBooks = books.filter((b) => b.format === 'audiobook' && b.audio_length_minutes);

  const thickestBook = printBooks.reduce((best, b) => (
    !best || b.pages > best.pages || (b.pages === best.pages && (b.word_count || 0) > (best.word_count || 0)) ? b : best
  ), null);

  const longestAudio = audioBooks.reduce((best, b) => (
    !best || b.audio_length_minutes > best.audio_length_minutes ? b : best
  ), null);

  const fastestSprint = printBooks.reduce((best, b) => {
    const rate = b.pages / b.durationDays;
    const bestRate = best ? best.pages / best.durationDays : -1;
    return !best || rate > bestRate || (rate === bestRate && b.pages > best.pages) ? b : best;
  }, null);

  const longestSlowBurn = books.reduce((best, b) => (
    !best || b.durationDays > best.durationDays ? b : best
  ), null);

  const topAuthor = authors.reduce((best, a) => (
    !best || a.titles > best.titles || (a.titles === best.titles && a.words > best.words) ? a : best
  ), null);

  const peakPageMonth = monthlyStats.reduce((best, m) => (
    !best || m.pages > best.pages ? m : best
  ), null);

  const peakAudioMonth = monthlyStats.reduce((best, m) => (
    !best || m.audioHours > best.audioHours ? m : best
  ), null);

  const recordYear = years.reduce((best, y) => {
    if (!best) return y;
    if (y.pages !== best.pages) return y.pages > best.pages ? y : best;
    return y.books.length > best.books.length ? y : best;
  }, null);

  return {
    thickestBook,
    longestAudio,
    fastestSprint,
    longestSlowBurn,
    topAuthor,
    peakPageMonth: peakPageMonth && peakPageMonth.pages > 0 ? peakPageMonth : null,
    peakAudioMonth: peakAudioMonth && peakAudioMonth.audioHours > 0 ? peakAudioMonth : null,
    recordYear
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

function buildContinuousYears(hasBooks, minMs, maxMs, yearlyDailyPages, yearlyDailyAudioMin, booksByYear) {
  if (!hasBooks) return [];
  const startY = new Date(minMs).getUTCFullYear();
  const endY = new Date(maxMs).getUTCFullYear();
  const result = [];
  for (let yr = startY; yr <= endY; yr += 1) {
    const completed = booksByYear.get(yr) || [];
    result.push({
      year: yr,
      label: String(yr),
      pages: Math.round(yearlyDailyPages.get(yr) || 0),
      audioHours: round1((yearlyDailyAudioMin.get(yr) || 0) / 60),
      completedCount: completed.length
    });
  }
  return result;
}

function normalizeIsbn(isbn) {
  return isbn ? isbn.replace(/[\s-]+/g, '').toUpperCase() : '';
}

function normalizeTitleAuthorKey(book) {
  return `${book.title.trim().toLowerCase()}||${book.author.trim().toLowerCase()}`;
}

function computeComparison(arturBooks, kasiaBooks, todayMs = getTodayUtcMs()) {
  const artur = computeAnalytics(arturBooks, todayMs);
  const kasia = computeAnalytics(kasiaBooks, todayMs);

  const arturPrints = arturBooks.filter((b) => b.format === 'book' && b.pages);
  const kasiaPrints = kasiaBooks.filter((b) => b.format === 'book' && b.pages);

  const arturByIsbn = new Map();
  const arturByTitleAuthor = new Map();
  for (const ab of arturPrints) {
    const isbnKey = normalizeIsbn(ab.isbn);
    if (isbnKey && !arturByIsbn.has(isbnKey)) arturByIsbn.set(isbnKey, ab);
    const taKey = normalizeTitleAuthorKey(ab);
    if (!arturByTitleAuthor.has(taKey)) arturByTitleAuthor.set(taKey, ab);
  }

  const usedArturIds = new Set();
  const sharedBooks = [];
  for (const kb of kasiaPrints) {
    const isbnKey = normalizeIsbn(kb.isbn);
    const taKey = normalizeTitleAuthorKey(kb);
    const candidate = (isbnKey && arturByIsbn.get(isbnKey)) || arturByTitleAuthor.get(taKey);
    if (!candidate || usedArturIds.has(candidate.id)) continue;
    usedArturIds.add(candidate.id);

    const arturRate = candidate.pages / candidate.durationDays;
    const kasiaRate = kb.pages / kb.durationDays;
    let winner = 'tie';
    if (arturRate > kasiaRate + 0.05) winner = 'artur';
    else if (kasiaRate > arturRate + 0.05) winner = 'kasia';

    sharedBooks.push({
      title: candidate.title,
      author: candidate.author,
      arturPages: candidate.pages,
      kasiaPages: kb.pages,
      coverUrl: candidate.cover_url || kb.cover_url,
      arturDays: candidate.durationDays,
      kasiaDays: kb.durationDays,
      arturRate: round1(arturRate),
      kasiaRate: round1(kasiaRate),
      latestEndMs: Math.max(candidate.endMs, kb.endMs),
      winner
    });
  }

  sharedBooks.sort((a, b) => b.latestEndMs - a.latestEndMs);

  let arturWins = 0;
  let kasiaWins = 0;
  let ties = 0;
  let arturSharedPages = 0;
  let kasiaSharedPages = 0;
  let arturSharedDays = 0;
  let kasiaSharedDays = 0;

  for (const sb of sharedBooks) {
    if (sb.winner === 'artur') arturWins += 1;
    else if (sb.winner === 'kasia') kasiaWins += 1;
    else ties += 1;
    arturSharedPages += sb.arturPages;
    kasiaSharedPages += sb.kasiaPages;
    arturSharedDays += sb.arturDays;
    kasiaSharedDays += sb.kasiaDays;
  }

  const arturYearMap = new Map(artur.years.map((y) => [y.year, y]));
  const kasiaYearMap = new Map(kasia.years.map((y) => [y.year, y]));
  const allYears = Array.from(new Set([...arturYearMap.keys(), ...kasiaYearMap.keys()])).sort((a, b) => a - b);

  const yearlyComparison = allYears.map((yr) => {
    const ay = arturYearMap.get(yr);
    const ky = kasiaYearMap.get(yr);
    return {
      year: yr,
      label: String(yr),
      artur: {
        pages: ay ? ay.pages : 0,
        words: ay ? ay.words : 0,
        books: ay ? ay.printCount : 0,
        ppDay: ay ? ay.pagesPerDay : 0
      },
      kasia: {
        pages: ky ? ky.pages : 0,
        words: ky ? ky.words : 0,
        books: ky ? ky.printCount : 0,
        ppDay: ky ? ky.pagesPerDay : 0
      }
    };
  });

  const latestEntry = [artur.kpis.latestEntry, kasia.kpis.latestEntry].filter(Boolean).sort().pop() || '';

  return {
    artur,
    kasia,
    latestEntry,
    shared: {
      count: sharedBooks.length,
      books: sharedBooks,
      arturWins,
      kasiaWins,
      ties,
      arturWeightedSpeed: arturSharedDays > 0 ? round1(arturSharedPages / arturSharedDays) : 0,
      kasiaWeightedSpeed: kasiaSharedDays > 0 ? round1(kasiaSharedPages / kasiaSharedDays) : 0,
      arturMeanSpeed: sharedBooks.length > 0
        ? round1(sharedBooks.reduce((s, b) => s + b.arturRate, 0) / sharedBooks.length)
        : 0,
      kasiaMeanSpeed: sharedBooks.length > 0
        ? round1(sharedBooks.reduce((s, b) => s + b.kasiaRate, 0) / sharedBooks.length)
        : 0,
      arturTotalDays: arturSharedDays,
      kasiaTotalDays: kasiaSharedDays
    },
    yearlyComparison
  };
}

// Theme & Event Wiring
function applyTheme() {
  document.documentElement.setAttribute('data-theme', appState.theme);
  const icon = document.querySelector('.theme-icon');
  if (icon) icon.textContent = appState.theme === 'dark' ? '🌙' : '☀️';
  if (appState.activeReader === COMPARE_MODE) {
    if (appState.comparison) renderCompareChart();
  } else if (appState.analytics) {
    renderCharts();
  }
}

function syncReaderUi() {
  const isCompare = appState.activeReader === COMPARE_MODE;
  document.querySelectorAll('.reader-btn').forEach((btn) => {
    const isActive = btn.dataset.reader === appState.activeReader;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });

  const readerView = document.getElementById('reader-dashboard-view');
  const compareView = document.getElementById('compare-view');
  if (readerView) readerView.classList.toggle('view-hidden', isCompare);
  if (compareView) compareView.classList.toggle('view-hidden', !isCompare);

  const subtitle = document.getElementById('logo-subtitle');
  const footerCode = document.getElementById('active-data-file');
  if (isCompare) {
    if (subtitle) subtitle.textContent = 'Artur vs. Kasia • Speed & Numbers Comparison';
    if (footerCode) footerCode.textContent = 'docs/books.json + docs/books-kasia.json';
  } else {
    const reader = READERS[appState.activeReader] || READERS[DEFAULT_READER];
    if (subtitle) subtitle.textContent = `${reader.label} • Completed Books & Audiobooks`;
    if (footerCode) footerCode.textContent = `docs/${reader.file}`;
  }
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
      const isValid = nextReader === COMPARE_MODE || Object.prototype.hasOwnProperty.call(READERS, nextReader);
      if (!isValid || nextReader === appState.activeReader) return;
      appState.activeReader = nextReader;
      syncReaderUi();
      syncReaderUrl(nextReader);
      loadActiveView();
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

  document.querySelectorAll('[data-volume-mode]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const mode = e.currentTarget.dataset.volumeMode;
      if (!mode || mode === appState.volumeMode) return;
      appState.volumeMode = mode;
      document.querySelectorAll('[data-volume-mode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.volumeMode === mode);
      });
      renderVolumeChart();
    });
  });

  document.querySelectorAll('[data-author-metric]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const metric = e.currentTarget.dataset.authorMetric;
      if (!metric || metric === appState.authorMetric) return;
      appState.authorMetric = metric;
      syncAuthorMetricButtons();
      renderAuthorChart();
    });
  });

  document.querySelectorAll('[data-compare-metric]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const metric = e.currentTarget.dataset.compareMetric;
      if (!metric || metric === appState.compareMetric) return;
      appState.compareMetric = metric;
      document.querySelectorAll('[data-compare-metric]').forEach((b) => {
        b.classList.toggle('active', b.dataset.compareMetric === metric);
      });
      renderCompareChart();
    });
  });

  // Single event delegation for all accordions and expandable book cards
  document.querySelector('.app-container').addEventListener('click', (e) => {
    const header = e.target.closest('.accordion-header');
    if (header) {
      const section = header.closest('.accordion-section');
      if (section) {
        section.classList.toggle('collapsed');
        if (!section.classList.contains('collapsed')) {
          Object.values(appState.charts).forEach((ch) => ch?.resize());
        }
      }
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
  appState.comparison = null;

  document.getElementById('kpi-books').textContent = '-';
  document.getElementById('kpi-books-sub').textContent = 'Print & Audio';
  document.getElementById('kpi-pages').textContent = '-';
  document.getElementById('kpi-pages-sub').textContent = 'Print & E-Books';
  document.getElementById('kpi-audio').textContent = '-';
  document.getElementById('kpi-audio-sub').textContent = 'Audiobooks';
  document.getElementById('kpi-words').textContent = '-';
  document.getElementById('kpi-words-sub').textContent = 'Print & E-Books';
  document.getElementById('last-updated').textContent = 'Failed to load';

  document.getElementById('count-all').textContent = '0';
  document.getElementById('count-books').textContent = '0';
  document.getElementById('count-audio').textContent = '0';

  document.getElementById('book-dna-grid').innerHTML = '';
  document.getElementById('hall-of-fame-grid').innerHTML = '';

  Object.keys(appState.charts).forEach(destroyChart);
  document.getElementById('yearly-sections-container').innerHTML =
    '<div class="empty-state">Failed to load reading history.</div>';
  document.getElementById('compare-kpis-grid').innerHTML =
    '<div class="empty-state">Failed to load comparison data.</div>';
  document.getElementById('compare-breakdown-body').innerHTML = '';
  document.getElementById('compare-shared-grid').innerHTML = '';
}

async function fetchReaderBooks(reader) {
  const res = await fetch(reader.file, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.json();
  return enrichBooks(raw);
}

async function loadActiveView() {
  if (appState.activeReader === COMPARE_MODE) {
    await loadComparison();
  } else {
    await loadBooks();
  }
}

async function loadBooks() {
  const reader = READERS[appState.activeReader] || READERS[DEFAULT_READER];
  const seq = ++appState.loadSeq;
  try {
    const enriched = await fetchReaderBooks(reader);
    if (seq !== appState.loadSeq) return;
    destroyChart('compareYearly');
    appState.books = enriched;
    appState.analytics = computeAnalytics(appState.books);
    renderDashboard();
  } catch (err) {
    if (seq !== appState.loadSeq) return;
    console.error(`Failed to load ${reader.file}:`, err);
    resetDashboardOnError();
  }
}

async function loadComparison() {
  const seq = ++appState.loadSeq;
  try {
    const [arturBooks, kasiaBooks] = await Promise.all([
      fetchReaderBooks(READERS.artur),
      fetchReaderBooks(READERS.kasia)
    ]);
    if (seq !== appState.loadSeq) return;
    ['cumulative', 'monthly', 'author', 'genre', 'format', 'language'].forEach(destroyChart);
    appState.comparison = computeComparison(arturBooks, kasiaBooks);
    renderComparisonDashboard();
  } catch (err) {
    if (seq !== appState.loadSeq) return;
    console.error('Failed to load comparison data:', err);
    resetDashboardOnError();
  }
}

// Single-Reader DOM Rendering
function renderDashboard() {
  const { kpis, averages } = appState.analytics;
  document.getElementById('kpi-books').textContent = kpis.totalBooks.toLocaleString();
  const formatParts = [`${kpis.printCount} print`];
  if (kpis.audioCount > 0) formatParts.push(`${kpis.audioCount} audio`);
  if (averages.booksPerYear > 0) formatParts.push(`${averages.booksPerYear}/yr`);
  document.getElementById('kpi-books-sub').textContent = formatParts.join(' • ');

  document.getElementById('kpi-pages').textContent = kpis.totalPages.toLocaleString();
  document.getElementById('kpi-pages-sub').textContent = kpis.printCount > 0
    ? `${averages.pagesPerYear.toLocaleString()}/yr • ${averages.pagesPerDay} pp/day`
    : 'No print books yet';

  document.getElementById('kpi-audio').textContent = formatDuration(kpis.totalAudioMin);
  document.getElementById('kpi-audio-sub').textContent = kpis.audioCount > 0
    ? `${averages.audioHoursPerYear.toLocaleString()}h/yr • ${averages.audioHoursPerDay}h/day`
    : 'No audiobooks logged';

  document.getElementById('kpi-words').textContent = kpis.totalWords > 0
    ? formatCompactWords(kpis.totalWords)
    : '—';
  document.getElementById('kpi-words-sub').textContent = kpis.totalWords > 0
    ? `${formatCompactWords(averages.wordsPerYear)}/yr • ${averages.wordsPerDay.toLocaleString()} words/day`
    : 'Print & E-Books';

  document.getElementById('last-updated').textContent = kpis.latestEntry
    ? `Last entry: ${kpis.latestEntry}`
    : 'No entries yet';

  document.getElementById('count-all').textContent = kpis.totalBooks;
  document.getElementById('count-books').textContent = kpis.printCount;
  document.getElementById('count-audio').textContent = kpis.audioCount;

  syncAuthorMetricButtons();
  renderBookDnaAndRecords();
  renderCharts();
  renderYearlySections();
}

function syncAuthorMetricButtons() {
  if (!appState.analytics) return;
  const hasAudio = appState.analytics.kpis.audioCount > 0;
  const hoursBtn = document.getElementById('author-hours-tab');
  if (hoursBtn) hoursBtn.classList.toggle('view-hidden', !hasAudio);
  if (!hasAudio && appState.authorMetric === 'hours') {
    appState.authorMetric = 'titles';
  }
  document.querySelectorAll('[data-author-metric]').forEach((b) => {
    b.classList.toggle('active', b.dataset.authorMetric === appState.authorMetric);
  });
}

function renderBookDnaAndRecords() {
  const { dna, records, kpis } = appState.analytics;
  const dnaGrid = document.getElementById('book-dna-grid');
  const recordsGrid = document.getElementById('hall-of-fame-grid');
  if (!dnaGrid || !recordsGrid) return;

  const finishExtra = kpis.audioCount > 0
    ? ` • ${formatDuration(dna.avgAudioMin)} avg audio`
    : (dna.avgWordsPerPage > 0 ? ` • ~${dna.avgWordsPerPage} w/page` : '');

  const dnaTiles = [
    {
      label: '📏 Avg Print Tome',
      value: dna.avgPagesPerBook > 0 ? `${dna.avgPagesPerBook.toLocaleString()} pages` : '—',
      sub: dna.avgWordsPerBook > 0 ? `~${formatCompactWords(dna.avgWordsPerBook)} words/book` : 'Print & E-Books'
    },
    {
      label: '⚡ Per-Book Print Speed',
      value: dna.meanBookPagesPerDay > 0 ? `${dna.meanBookPagesPerDay} pp/day` : '—',
      sub: dna.medianBookPagesPerDay > 0 ? `${dna.medianBookPagesPerDay} pp/day median` : 'While reading print'
    },
    {
      label: '⏱️ Typical Finish Time',
      value: dna.medianFinishDays > 0 ? `${dna.medianFinishDays}d median` : '—',
      sub: dna.meanFinishDays > 0
        ? `${dna.meanFinishDays}d avg${finishExtra}`
        : 'Days per completed title'
    },
    {
      label: '🧭 Author Variety',
      value: `${dna.uniqueAuthors} authors`,
      sub: dna.latestDiscovery
        ? `${dna.latestDiscovery.newAuthors} new in ${dna.latestYear} • ${dna.rereadTitleCount} re-read${dna.rereadTitleCount === 1 ? '' : 's'}`
        : `${dna.rereadTitleCount} re-read titles`
    }
  ];

  dnaGrid.innerHTML = dnaTiles.map((t) => `
    <div class="dna-tile">
      <div class="dna-label">${escapeHtml(t.label)}</div>
      <div class="dna-value">${escapeHtml(t.value)}</div>
      <div class="dna-sub">${escapeHtml(t.sub)}</div>
    </div>
  `).join('');

  const recordCards = [];
  if (records.thickestBook) {
    const b = records.thickestBook;
    recordCards.push({
      label: '🏔️ Thickest Tome',
      value: `${b.pages.toLocaleString()} pages`,
      title: b.title,
      sub: `${b.word_count ? `${formatCompactWords(b.word_count)} words • ` : ''}${b.author}`
    });
  }

  if (records.longestAudio) {
    const b = records.longestAudio;
    recordCards.push({
      label: '🎧 Longest Audiobook',
      value: formatDuration(b.audio_length_minutes),
      title: b.title,
      sub: `${b.author} • ${b.durationDays}d`
    });
  } else if (records.topAuthor) {
    const a = records.topAuthor;
    recordCards.push({
      label: '✍️ Most-Read Author',
      value: `${a.titles} book${a.titles === 1 ? '' : 's'}`,
      title: a.author,
      sub: `${a.pages.toLocaleString()} pages • ${formatCompactWords(a.words)} words`
    });
  }

  if (records.fastestSprint) {
    const b = records.fastestSprint;
    const rate = round1(b.pages / b.durationDays);
    recordCards.push({
      label: '⚡ Fastest Print Sprint',
      value: `${rate} pp/day`,
      title: b.title,
      sub: `${b.pages.toLocaleString()} pages in ${b.durationDays}d`
    });
  }

  if (records.longestSlowBurn) {
    const b = records.longestSlowBurn;
    recordCards.push({
      label: '🐢 Longest Slow-Burn',
      value: `${b.durationDays} days`,
      title: b.title,
      sub: `${b.author} (${b.start_date} → ${b.end_date})`
    });
  }

  if (records.peakPageMonth) {
    const m = records.peakPageMonth;
    const audioNote = records.peakAudioMonth
      ? `Peak audio: ${records.peakAudioMonth.label} (${records.peakAudioMonth.audioHours}h)`
      : 'Uniform daily page distribution';
    recordCards.push({
      label: '🔥 Peak Reading Month',
      value: `${m.pages.toLocaleString()} pages`,
      title: m.label,
      sub: audioNote
    });
  }

  if (records.recordYear) {
    const y = records.recordYear;
    const hasPages = y.pages > 0;
    recordCards.push({
      label: '📅 Record Year',
      value: hasPages ? `${y.pages.toLocaleString()} pages` : formatDuration(y.audioMin),
      title: String(y.year),
      sub: hasPages ? `${y.books.length} titles • ${y.pagesPerDay} pp/day` : `${y.books.length} audiobooks`
    });
  }

  recordsGrid.innerHTML = recordCards.map((c) => `
    <div class="record-card">
      <div class="record-top">
        <span class="record-label">${escapeHtml(c.label)}</span>
      </div>
      <div class="record-value">${escapeHtml(c.value)}</div>
      <div class="record-title" title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</div>
      <div class="record-sub">${escapeHtml(c.sub)}</div>
    </div>
  `).join('');
}

function matchesFilter(book) {
  if (appState.activeFilter !== 'all' && book.format !== appState.activeFilter) return false;
  if (!appState.searchQuery) return true;
  const q = appState.searchQuery;
  return [book.title, book.author, book.language, book.isbn, ...(book.genres || [])]
    .some((field) => field && field.toLowerCase().includes(q));
}

function summarizeBooks(books, activeDays = 0, includeCalendarPace = true) {
  const parts = [`${books.length} title${books.length === 1 ? '' : 's'}`];
  const printBooks = books.filter((b) => b.format === 'book');
  const pagedPrintBooks = printBooks.filter((b) => b.pages);
  const audioBooks = books.filter((b) => b.format === 'audiobook');
  const pages = pagedPrintBooks.reduce((sum, b) => sum + (b.pages || 0), 0);
  const words = books.reduce((sum, b) => sum + (b.word_count || 0), 0);
  const audioMin = audioBooks.reduce((sum, b) => sum + (b.audio_length_minutes || 0), 0);

  if (pages > 0 && pagedPrintBooks.length > 0) {
    const avgBookPages = Math.round(pages / pagedPrintBooks.length);
    const paceSuffix = includeCalendarPace && activeDays > 0
      ? ` • ${round1(pages / activeDays)}/day`
      : '';
    parts.push(`${pages.toLocaleString()} pages (avg ${avgBookPages}/book${paceSuffix})`);
  }
  if (words > 0) parts.push(`${formatCompactWords(words)} words`);
  if (audioMin > 0) {
    const avgAudio = audioBooks.length > 0 ? Math.round(audioMin / audioBooks.length) : 0;
    parts.push(`${formatDuration(audioMin)} audio${avgAudio > 0 ? ` (avg ${formatDuration(avgAudio)})` : ''}`);
  }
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

    const showCalendarPace = !appState.searchQuery;
    const summaryText = summarizeBooks(matching, yearGroup.activeDays, showCalendarPace);

    const section = document.createElement('section');
    section.className = 'accordion-section';
    section.innerHTML = `
      <div class="accordion-header">
        <div class="accordion-title-wrap">
          <h2 class="accordion-title">${yearGroup.year}</h2>
          <span class="accordion-subtitle">${escapeHtml(summaryText)}</span>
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

// Comparison View Rendering
function renderComparisonDashboard() {
  if (!appState.comparison) return;
  const { artur, kasia, shared, latestEntry } = appState.comparison;

  document.getElementById('last-updated').textContent = latestEntry
    ? `Last entry: ${latestEntry}`
    : 'No entries yet';

  const compareKpis = [
    {
      label: 'Daily Page Speed (Till Today)',
      arturVal: `${artur.averages.pagesPerDay} pp/d`,
      kasiaVal: `${kasia.averages.pagesPerDay} pp/d`,
      sub: `${artur.averages.wordsPerDay.toLocaleString()} vs ${kasia.averages.wordsPerDay.toLocaleString()} words/day`
    },
    {
      label: 'Avg Per-Book Speed (Print)',
      arturVal: `${artur.dna.meanBookPagesPerDay} pp/d`,
      kasiaVal: `${kasia.dna.meanBookPagesPerDay} pp/d`,
      sub: `Median: ${artur.dna.medianBookPagesPerDay} vs ${kasia.dna.medianBookPagesPerDay} pp/day`
    },
    {
      label: 'Yearly Page Average',
      arturVal: `${artur.averages.pagesPerYear.toLocaleString()}/yr`,
      kasiaVal: `${kasia.averages.pagesPerYear.toLocaleString()}/yr`,
      sub: `${formatCompactWords(artur.averages.wordsPerYear)}/yr vs ${formatCompactWords(kasia.averages.wordsPerYear)}/yr words`
    },
    {
      label: `Shared Books Pace (${shared.count})`,
      arturVal: `${shared.arturWeightedSpeed} pp/d`,
      kasiaVal: `${shared.kasiaWeightedSpeed} pp/d`,
      sub: `Faster wins: Artur ${shared.arturWins} • Kasia ${shared.kasiaWins}${shared.ties ? ` • ${shared.ties} tie` : ''}`
    }
  ];

  document.getElementById('compare-kpis-grid').innerHTML = compareKpis.map((c) => `
    <div class="kpi-card">
      <div class="kpi-label">${escapeHtml(c.label)}</div>
      <div class="compare-kpi-versus">
        <span class="compare-val-artur" title="Artur">${escapeHtml(c.arturVal)}</span>
        <span class="compare-vs-divider">vs</span>
        <span class="compare-val-kasia" title="Kasia">${escapeHtml(c.kasiaVal)}</span>
      </div>
      <div class="kpi-sub">${escapeHtml(c.sub)}</div>
    </div>
  `).join('');

  renderComparisonBreakdown(artur, kasia, shared);
  renderCompareChart();
  renderSharedBooks(shared);
}

function buildCompareRowHtml(metricName, arturPrimary, arturSecondary, arturNum, kasiaPrimary, kasiaSecondary, kasiaNum, higherWins = true) {
  let leader = 'none';
  if (arturNum > 0 || kasiaNum > 0) {
    if (Math.abs(arturNum - kasiaNum) > 1e-6) {
      if (higherWins) leader = arturNum > kasiaNum ? 'artur' : 'kasia';
      else leader = (arturNum > 0 && (kasiaNum <= 0 || arturNum < kasiaNum)) ? 'artur' : 'kasia';
    }
  }
  const sum = Math.max(0, arturNum) + Math.max(0, kasiaNum);
  const arturPct = sum > 0 ? Math.round((Math.max(0, arturNum) / sum) * 100) : 50;
  const kasiaPct = sum > 0 ? 100 - arturPct : 50;

  return `
    <div class="compare-row">
      <div class="compare-row-line">
        <div class="compare-side-left">
          <span class="compare-primary ${leader === 'artur' ? 'is-leader-artur' : ''}">${escapeHtml(arturPrimary)}</span>
          ${arturSecondary ? `<span class="compare-secondary">${escapeHtml(arturSecondary)}</span>` : ''}
        </div>
        <div class="compare-metric-name">${escapeHtml(metricName)}</div>
        <div class="compare-side-right">
          <span class="compare-primary ${leader === 'kasia' ? 'is-leader-kasia' : ''}">${escapeHtml(kasiaPrimary)}</span>
          ${kasiaSecondary ? `<span class="compare-secondary">${escapeHtml(kasiaSecondary)}</span>` : ''}
        </div>
      </div>
      ${sum > 0 ? `
        <div class="compare-bar-track" aria-hidden="true">
          <div class="compare-bar-artur" style="width: ${arturPct}%"></div>
          <div class="compare-bar-kasia" style="width: ${kasiaPct}%"></div>
        </div>` : ''}
    </div>
  `;
}

function renderComparisonBreakdown(artur, kasia, shared) {
  const arturSprint = artur.records.fastestSprint
    ? round1(artur.records.fastestSprint.pages / artur.records.fastestSprint.durationDays)
    : 0;
  const kasiaSprint = kasia.records.fastestSprint
    ? round1(kasia.records.fastestSprint.pages / kasia.records.fastestSprint.durationDays)
    : 0;

  const speedRows = [
    buildCompareRowHtml(
      'Daily Page Speed (Till Today)',
      `${artur.averages.pagesPerDay} pp/day`,
      `Since ${artur.averages.sinceDate}`,
      artur.averages.pagesPerDay,
      `${kasia.averages.pagesPerDay} pp/day`,
      `Since ${kasia.averages.sinceDate}`,
      kasia.averages.pagesPerDay
    ),
    buildCompareRowHtml(
      'Daily Word Speed (Till Today)',
      `${artur.averages.wordsPerDay.toLocaleString()} w/day`,
      `${formatCompactWords(artur.averages.wordsPerYear)}/yr`,
      artur.averages.wordsPerDay,
      `${kasia.averages.wordsPerDay.toLocaleString()} w/day`,
      `${formatCompactWords(kasia.averages.wordsPerYear)}/yr`,
      kasia.averages.wordsPerDay
    ),
    buildCompareRowHtml(
      'Per-Book Average Speed (Print)',
      `${artur.dna.meanBookPagesPerDay} pp/day`,
      `Median ${artur.dna.medianBookPagesPerDay} pp/day`,
      artur.dna.meanBookPagesPerDay,
      `${kasia.dna.meanBookPagesPerDay} pp/day`,
      `Median ${kasia.dna.medianBookPagesPerDay} pp/day`,
      kasia.dna.meanBookPagesPerDay
    ),
    buildCompareRowHtml(
      'Typical Print Finish Time',
      `${artur.dna.medianPrintDays}d median`,
      `${artur.dna.meanPrintDays}d avg per book`,
      artur.dna.medianPrintDays,
      `${kasia.dna.medianPrintDays}d median`,
      `${kasia.dna.meanPrintDays}d avg per book`,
      kasia.dna.medianPrintDays,
      false
    ),
    buildCompareRowHtml(
      'Fastest Single-Book Sprint',
      `${arturSprint} pp/day`,
      artur.records.fastestSprint ? artur.records.fastestSprint.title : '',
      arturSprint,
      `${kasiaSprint} pp/day`,
      kasia.records.fastestSprint ? kasia.records.fastestSprint.title : '',
      kasiaSprint
    ),
    buildCompareRowHtml(
      `Shared Print Books Speed (${shared.count})`,
      `${shared.arturWeightedSpeed} pp/day`,
      `${shared.arturTotalDays}d total • mean ${shared.arturMeanSpeed} pp/d`,
      shared.arturWeightedSpeed,
      `${shared.kasiaWeightedSpeed} pp/day`,
      `${shared.kasiaTotalDays}d total • mean ${shared.kasiaMeanSpeed} pp/d`,
      shared.kasiaWeightedSpeed
    )
  ].join('');

  const numberRows = [
    buildCompareRowHtml(
      'Print Books Completed',
      `${artur.kpis.printCount} books`,
      `${artur.averages.printBooksPerYear}/yr avg`,
      artur.kpis.printCount,
      `${kasia.kpis.printCount} books`,
      `${kasia.averages.printBooksPerYear}/yr avg`,
      kasia.kpis.printCount
    ),
    buildCompareRowHtml(
      'Total Pages Read',
      `${artur.kpis.totalPages.toLocaleString()} pp`,
      `${artur.averages.pagesPerYear.toLocaleString()}/yr avg`,
      artur.kpis.totalPages,
      `${kasia.kpis.totalPages.toLocaleString()} pp`,
      `${kasia.averages.pagesPerYear.toLocaleString()}/yr avg`,
      kasia.kpis.totalPages
    ),
    buildCompareRowHtml(
      'Total Words Read',
      formatCompactWords(artur.kpis.totalWords),
      `${formatCompactWords(artur.averages.wordsPerYear)}/yr avg`,
      artur.kpis.totalWords,
      formatCompactWords(kasia.kpis.totalWords),
      `${formatCompactWords(kasia.averages.wordsPerYear)}/yr avg`,
      kasia.kpis.totalWords
    ),
    buildCompareRowHtml(
      'Average Print Book Size',
      `${artur.dna.avgPagesPerBook} pages`,
      `~${formatCompactWords(artur.dna.avgWordsPerBook)} words`,
      artur.dna.avgPagesPerBook,
      `${kasia.dna.avgPagesPerBook} pages`,
      `~${formatCompactWords(kasia.dna.avgWordsPerBook)} words`,
      kasia.dna.avgPagesPerBook
    ),
    buildCompareRowHtml(
      'Audiobooks Completed',
      artur.kpis.audioCount > 0 ? `${artur.kpis.audioCount} (${formatDuration(artur.kpis.totalAudioMin)})` : '—',
      artur.kpis.audioCount > 0 ? `${artur.averages.audioHoursPerYear}h/yr • ${artur.averages.audioHoursPerDay}h/day` : 'No audiobooks',
      artur.kpis.totalAudioMin,
      kasia.kpis.audioCount > 0 ? `${kasia.kpis.audioCount} (${formatDuration(kasia.kpis.totalAudioMin)})` : '—',
      kasia.kpis.audioCount > 0 ? `${kasia.averages.audioHoursPerYear}h/yr` : 'Print-only reader',
      kasia.kpis.totalAudioMin
    ),
    buildCompareRowHtml(
      'Unique Authors Read',
      `${artur.dna.uniqueAuthors} authors`,
      `${artur.kpis.totalBooks} total completed`,
      artur.dna.uniqueAuthors,
      `${kasia.dna.uniqueAuthors} authors`,
      `${kasia.kpis.totalBooks} total completed`,
      kasia.dna.uniqueAuthors
    )
  ].join('');

  document.getElementById('compare-breakdown-body').innerHTML = `
    <div class="compare-group">
      <div class="compare-group-header">
        <span class="compare-col-artur">Artur</span>
        <span>⚡ Reading Speed &amp; Average Pace</span>
        <span class="compare-col-kasia">Kasia</span>
      </div>
      ${speedRows}
    </div>
    <div class="compare-group">
      <div class="compare-group-header">
        <span class="compare-col-artur">Artur</span>
        <span>📚 Volume, Totals &amp; Yearly Output</span>
        <span class="compare-col-kasia">Kasia</span>
      </div>
      ${numberRows}
    </div>
  `;
}

function renderSharedBooks(shared) {
  const subtitle = document.getElementById('compare-shared-subtitle');
  const grid = document.getElementById('compare-shared-grid');
  if (subtitle) {
    subtitle.textContent = shared.count > 0
      ? `${shared.count} shared print books • Artur faster ${shared.arturWins} • Kasia faster ${shared.kasiaWins}${shared.ties ? ` • ${shared.ties} tie` : ''}`
      : 'No shared print books yet';
  }
  if (!grid) return;
  grid.innerHTML = '';

  if (shared.count === 0) {
    grid.innerHTML = '<div class="empty-state">No shared print books recorded yet.</div>';
    return;
  }

  for (const sb of shared.books) {
    const pageLabel = sb.arturPages === sb.kasiaPages
      ? `${sb.arturPages.toLocaleString()} pages`
      : `${sb.arturPages.toLocaleString()} / ${sb.kasiaPages.toLocaleString()} pages`;
    const card = document.createElement('div');
    card.className = 'shared-book-card';
    card.innerHTML = `
      <div class="shared-cover-wrap">
        <img loading="lazy">
      </div>
      <div class="shared-book-body">
        <div class="shared-book-title" title="${escapeHtml(sb.title)}">${escapeHtml(sb.title)}</div>
        <div class="shared-book-meta">${escapeHtml(sb.author)} • ${pageLabel}</div>
        <div class="shared-paces">
          <span class="pace-chip-artur ${sb.winner === 'artur' ? 'pace-chip-winner' : ''}">
            A: ${sb.arturRate} pp/d (${sb.arturDays}d)${sb.winner === 'artur' ? ' ⚡' : ''}
          </span>
          <span class="pace-chip-kasia ${sb.winner === 'kasia' ? 'pace-chip-winner' : ''}">
            K: ${sb.kasiaRate} pp/d (${sb.kasiaDays}d)${sb.winner === 'kasia' ? ' ⚡' : ''}
          </span>
        </div>
      </div>
    `;
    const img = card.querySelector('img');
    img.alt = sb.title;
    img.src = sb.coverUrl || FALLBACK_COVER;
    img.addEventListener('error', (e) => {
      e.currentTarget.src = FALLBACK_COVER;
    }, { once: true });
    grid.appendChild(card);
  }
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

function renderVolumeChart() {
  if (typeof Chart === 'undefined' || !appState.analytics) return;
  const { monthlyStats, yearlyVolumeStats } = appState.analytics;
  const isYearly = appState.volumeMode === 'yearly';
  const buckets = isYearly ? yearlyVolumeStats : monthlyStats;

  const titleEl = document.getElementById('volume-chart-title');
  const subEl = document.getElementById('volume-chart-subtitle');
  if (titleEl) titleEl.textContent = isYearly ? '📊 Yearly Reading Volume' : '📊 Monthly Reading Volume';
  if (subEl) {
    subEl.textContent = isYearly
      ? 'Year-over-year pages & audio hours (uniform daily distribution)'
      : 'Uniform daily distribution across reading dates';
  }

  if (buckets.length > 0) {
    renderDualAxisChart(
      'monthly',
      'monthlyChart',
      'bar',
      buckets.map((b) => b.label),
      { label: 'Pages Read', data: buckets.map((b) => b.pages), backgroundColor: 'rgba(56, 189, 248, 0.85)', borderRadius: 4, yAxisID: 'y' },
      { label: 'Audio Hours', data: buckets.map((b) => b.audioHours), backgroundColor: 'rgba(168, 85, 247, 0.85)', borderRadius: 4, yAxisID: 'y1' }
    );
  } else {
    destroyChart('monthly');
  }
}

function renderAuthorChart() {
  if (typeof Chart === 'undefined' || !appState.analytics) return;
  const { authors, dna } = appState.analytics;
  const metric = appState.authorMetric;

  const subtitleEl = document.getElementById('author-chart-subtitle');
  if (subtitleEl) {
    subtitleEl.textContent = dna.latestDiscovery
      ? `${dna.uniqueAuthors} unique authors • ${dna.latestDiscovery.newAuthors} new discoveries in ${dna.latestYear}`
      : `${dna.uniqueAuthors} unique authors`;
  }

  const metricCfg = {
    titles: { key: 'titles', label: 'Completed Titles', color: 'rgba(56, 189, 248, 0.85)' },
    words: { key: 'words', label: 'Words Read', color: 'rgba(16, 185, 129, 0.85)' },
    pages: { key: 'pages', label: 'Pages Read', color: 'rgba(245, 158, 11, 0.85)' },
    hours: { key: 'audioHours', label: 'Audio Hours', color: 'rgba(168, 85, 247, 0.85)' }
  }[metric] || { key: 'titles', label: 'Completed Titles', color: 'rgba(56, 189, 248, 0.85)' };

  const ranked = [...authors]
    .filter((a) => a[metricCfg.key] > 0)
    .sort((a, b) => b[metricCfg.key] - a[metricCfg.key] || b.titles - a.titles)
    .slice(0, 8);

  if (ranked.length === 0) {
    destroyChart('author');
    return;
  }

  const theme = getChartTheme();
  mountChart('author', 'authorChart', {
    type: 'bar',
    data: {
      labels: ranked.map((a) => a.author),
      datasets: [{
        label: metricCfg.label,
        data: ranked.map((a) => a[metricCfg.key]),
        backgroundColor: metricCfg.color,
        borderRadius: 4,
        maxBarThickness: 20
      }]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          ...baseTooltip(theme),
          callbacks: {
            label: (item) => {
              const a = ranked[item.dataIndex];
              const extras = [`${a.titles} title${a.titles === 1 ? '' : 's'}`];
              if (a.pages > 0) extras.push(`${a.pages.toLocaleString()} pp`);
              if (a.words > 0) extras.push(`${formatCompactWords(a.words)} words`);
              if (a.audioHours > 0) extras.push(`${a.audioHours}h audio`);
              return extras.join(' • ');
            }
          }
        }
      },
      scales: {
        x: {
          beginAtZero: true,
          grid: { color: theme.gridColor },
          ticks: {
            color: theme.textColor,
            font: { size: 10 },
            precision: metric === 'titles' ? 0 : undefined,
            callback: (val) => (metric === 'words' ? formatCompactWords(Number(val)) : Number(val).toLocaleString())
          }
        },
        y: {
          grid: { display: false },
          ticks: { color: theme.textColor, font: { size: 11, weight: '600' } }
        }
      }
    }
  });
}

function renderCompareChart() {
  if (typeof Chart === 'undefined' || !appState.comparison) return;
  const { yearlyComparison } = appState.comparison;
  if (!yearlyComparison || yearlyComparison.length === 0) {
    destroyChart('compareYearly');
    return;
  }

  const metricSpecs = {
    pp_day: {
      field: 'ppDay',
      axisTitle: 'Pages / Day',
      subtitle: 'Daily pages/day pace per calendar year (till today)',
      fmtTick: (v) => Number(v).toLocaleString(),
      fmtVal: (v) => `${v} pp/day`
    },
    pages: {
      field: 'pages',
      axisTitle: 'Pages Read',
      subtitle: 'Completed print pages per calendar year',
      fmtTick: (v) => Number(v).toLocaleString(),
      fmtVal: (v) => `${Number(v).toLocaleString()} pages`
    },
    words: {
      field: 'words',
      axisTitle: 'Words Read',
      subtitle: 'Completed print words per calendar year',
      fmtTick: (v) => formatCompactWords(Number(v)),
      fmtVal: (v) => `${formatCompactWords(Number(v))} words`
    },
    books: {
      field: 'books',
      axisTitle: 'Print Books',
      subtitle: 'Completed print books per calendar year',
      fmtTick: (v) => Number(v).toLocaleString(),
      fmtVal: (v) => `${v} books`
    }
  };
  const spec = metricSpecs[appState.compareMetric] || metricSpecs.pp_day;
  const subEl = document.getElementById('compare-chart-subtitle');
  if (subEl) subEl.textContent = spec.subtitle;

  const arturStartYr = appState.comparison.artur.minStartMs
    ? new Date(appState.comparison.artur.minStartMs).getUTCFullYear()
    : 0;
  const kasiaStartYr = appState.comparison.kasia.minStartMs
    ? new Date(appState.comparison.kasia.minStartMs).getUTCFullYear()
    : 0;

  const theme = getChartTheme();
  mountChart('compareYearly', 'compareYearlyChart', {
    type: 'bar',
    data: {
      labels: yearlyComparison.map((y) => y.label),
      datasets: [
        {
          label: 'Artur',
          data: yearlyComparison.map((y) => y.artur[spec.field]),
          backgroundColor: 'rgba(56, 189, 248, 0.85)',
          borderRadius: 4
        },
        {
          label: 'Kasia',
          data: yearlyComparison.map((y) => y.kasia[spec.field]),
          backgroundColor: 'rgba(168, 85, 247, 0.85)',
          borderRadius: 4
        }
      ]
    },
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
        tooltip: {
          ...baseTooltip(theme),
          callbacks: {
            labelColor: (item) => {
              const color = item.dataset.backgroundColor;
              return { borderColor: color, backgroundColor: color, borderWidth: 0, borderRadius: 2 };
            },
            label: (item) => {
              const yr = yearlyComparison[item.dataIndex]?.year || 0;
              const startYr = item.datasetIndex === 0 ? arturStartYr : kasiaStartYr;
              if (item.parsed.y === 0 && startYr > yr) {
                return `${item.dataset.label}: Not tracked yet`;
              }
              return `${item.dataset.label}: ${spec.fmtVal(item.parsed.y)}`;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { color: theme.gridColor },
          ticks: { color: theme.textColor, font: { size: 11, weight: '600' } }
        },
        y: {
          beginAtZero: true,
          grid: { color: theme.gridColor },
          ticks: {
            color: theme.textColor,
            font: { size: 10 },
            precision: appState.compareMetric === 'books' ? 0 : undefined,
            callback: (val) => spec.fmtTick(val)
          },
          title: { display: true, text: spec.axisTitle, color: theme.textColor, font: { size: 11 } }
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
  const { timeline, genres, languages, kpis } = appState.analytics;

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

  renderVolumeChart();
  renderAuthorChart();

  const topGenres = genres.slice(0, 6);
  renderDonutChart('genre', 'genreChart', topGenres.map(([g]) => g), topGenres.map(([, c]) => c));
  renderDonutChart('format', 'formatChart', ['Print / E-Books', 'Audiobooks'], [kpis.printCount, kpis.audioCount], ['#10b981', '#a855f7']);
  renderDonutChart('language', 'languageChart', languages.map(([l]) => l), languages.map(([, c]) => c), ['#06b6d4', '#f59e0b', '#3b82f6', '#ec4899', '#10b981', '#8b5cf6']);
}
