<script>
(function () {
  const CONFIG = {
    endpoint: 'https://store.tildaapi.com/api/getproductslist/',
    rootPartUid: '990975424962',
    calendarRootTitle: 'Календарь',
    pageSize: 100,
    requestTimeoutMs: 8000,
    requestDelayMs: 80,
    retryCount: 4,
    retryDelayMs: 300,
    maxSlices: 20,
    partsCacheKey: 'mp_calendar_parts_v2',
    monthCachePrefix: 'mp_calendar_month_v2_',
    partsCacheTtlMs: 60 * 60 * 1000,
    monthCacheTtlMs: 10 * 60 * 1000,
    debug: false
  };

  const UI_TEXT = {
    loading: 'Загружаем мероприятия...',
    loadError: 'Не удалось загрузить мероприятия. Попробуйте обновить страницу.',
    empty: 'Мероприятия за выбранный период не найдены.'
  };

  const MONTHS_RU = [
    'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
    'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'
  ];

  const FIELD_ALIASES = {
    date: ['date', 'date_start'],
    specialty: ['specialty'],
    format: ['format', 'farmat'],
    location: ['location'],
    participants: ['count', 'participants'],
    link: ['link', 'page_url'],
    speakers: ['speakers'],
    desc: ['desc'],
    sponsors: ['sponsors']
  };

  const root = document.querySelector('[data-mp-calendar]');
  if (!root) return;

  const state = {
    tree: {},
    items: [],
    selectedYear: '',
    selectedMonth: '',
    requestId: 0
  };

  const $ = (selector, scope = root) => scope.querySelector(selector);
  const $$ = (selector, scope = root) => Array.from(scope.querySelectorAll(selector));

  function debug(...args) {
    if (CONFIG.debug) console.log('[MP Calendar]', ...args);
  }

  function warn(...args) {
    if (CONFIG.debug) console.warn('[MP Calendar]', ...args);
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function setLoading(isLoading) {
    const loader = $('.mp-calendar__loading');
    if (!loader) return;
    loader.classList.toggle('is-active', Boolean(isLoading));
    root.classList.toggle('is-loading', Boolean(isLoading));
  }

  function setLoadingText(text) {
    const node = $('.mp-calendar__loading-text');
    if (node) node.textContent = text;
  }

  function showError(message) {
    const list = $('.mp-calendar__list');
    if (!list) return;
    list.innerHTML = `<div class="mp-calendar__error">${escapeHtml(message || UI_TEXT.loadError)}</div>`;
  }

  function readCache(key, ttlMs, allowExpired = false) {
    try {
      const raw = sessionStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !('savedAt' in parsed) || !('data' in parsed)) return null;
      if (!allowExpired && Date.now() - Number(parsed.savedAt) > ttlMs) return null;
      return parsed.data;
    } catch (error) {
      warn('Cache read failed', key, error);
      return null;
    }
  }

  function writeCache(key, data) {
    try {
      sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data }));
    } catch (error) {
      warn('Cache write failed', key, error);
    }
  }

  function monthCacheKey(year, monthKey) {
    return `${CONFIG.monthCachePrefix}${year}_${monthKey}`;
  }

  async function fetchJson(extraParams = {}) {
    const params = new URLSearchParams({
      storepartuid: String(CONFIG.rootPartUid),
      getparts: 'true',
      getoptions: 'true',
      flag_root: 'withroot',
      c: String(Date.now())
    });

    Object.entries(extraParams).forEach(([key, value]) => {
      if (value === undefined || value === null || value === '') return;
      params.set(key, String(value));
    });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);

    try {
      const response = await fetch(`${CONFIG.endpoint}?${params.toString()}`, {
        mode: 'cors',
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      if (error && error.name === 'AbortError') throw new Error('Request timeout');
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  function monthKeyFromTitle(title) {
    const index = MONTHS_RU.indexOf(String(title || '').trim());
    return index >= 0 ? String(index + 1).padStart(2, '0') : '';
  }

  function monthTitleFromKey(monthKey) {
    return MONTHS_RU[Number(monthKey) - 1] || '';
  }

  function buildTree(parts) {
    const calendarPart = (Array.isArray(parts) ? parts : []).find(
      (part) => String(part.title || '').trim() === CONFIG.calendarRootTitle
    );
    if (!calendarPart) return {};

    const tree = {};

    (Array.isArray(calendarPart.subparts) ? calendarPart.subparts : []).forEach((yearPart) => {
      const year = String(yearPart.title || '').trim();
      const months = (Array.isArray(yearPart.subparts) ? yearPart.subparts : [])
        .map((monthPart) => ({
          key: monthKeyFromTitle(monthPart.title),
          title: String(monthPart.title || '').trim()
        }))
        .filter((month) => month.key)
        .sort((a, b) => Number(a.key) - Number(b.key));

      if (year && months.length) tree[year] = months;
    });

    return tree;
  }

  async function loadTree() {
    const cached = readCache(CONFIG.partsCacheKey, CONFIG.partsCacheTtlMs);
    if (cached && Object.keys(cached).length) return cached;

    try {
      const data = await fetchJson({ size: '1', slice: '1' });
      const tree = buildTree(data.parts);
      if (!Object.keys(tree).length) throw new Error('Calendar tree not found');
      writeCache(CONFIG.partsCacheKey, tree);
      return tree;
    } catch (error) {
      const stale = readCache(CONFIG.partsCacheKey, CONFIG.partsCacheTtlMs, true);
      if (stale && Object.keys(stale).length) return stale;
      throw error;
    }
  }

  function getYears() {
    return Object.keys(state.tree).sort((a, b) => Number(a) - Number(b));
  }

  function getMonths(year) {
    return Array.isArray(state.tree[year]) ? state.tree[year] : [];
  }

  function getMonthMeta(year, monthKey) {
    return getMonths(year).find((month) => month.key === monthKey) || null;
  }

  function chooseNearestMonth(monthKeys, preferredKey) {
    if (!monthKeys.length) return '';
    if (!preferredKey) return monthKeys[0];
    if (monthKeys.includes(preferredKey)) return preferredKey;

    return monthKeys
      .slice()
      .sort((a, b) => Math.abs(Number(a) - Number(preferredKey)) - Math.abs(Number(b) - Number(preferredKey)))[0];
  }

  function getDefaultPeriod() {
    const periods = [];

    getYears().forEach((year) => {
      getMonths(year).forEach((month) => {
        periods.push({
          year,
          monthKey: month.key,
          monthTitle: month.title,
          totalMonths: Number(year) * 12 + Number(month.key) - 1
        });
      });
    });

    if (!periods.length) return { year: '', monthKey: '' };

    const now = new Date();
    const currentTotalMonths = now.getFullYear() * 12 + now.getMonth();

    periods.sort((a, b) => {
      const diffA = a.totalMonths - currentTotalMonths;
      const diffB = b.totalMonths - currentTotalMonths;
      const absA = Math.abs(diffA);
      const absB = Math.abs(diffB);
      if (absA !== absB) return absA - absB;
      if ((diffA >= 0) !== (diffB >= 0)) return diffA >= 0 ? -1 : 1;
      return a.totalMonths - b.totalMonths;
    });

    return { year: periods[0].year, monthKey: periods[0].monthKey };
  }

  function normalizeKey(key) {
    let normalized = String(key || '').trim().toLowerCase();
    while (normalized.endsWith(':')) normalized = normalized.slice(0, -1).trim();
    return normalized;
  }

  function characteristicMap(product) {
    const map = {};
    (Array.isArray(product.characteristics) ? product.characteristics : []).forEach((item) => {
      const key = normalizeKey(item.title);
      if (!key) return;
      map[key] = String(item.value || '').trim();
    });
    return map;
  }

  function characteristicValue(map, aliases) {
    for (const alias of aliases) {
      const value = map[alias];
      if (value) return value;
    }
    return '';
  }

  function parseDate(value) {
    const normalized = String(value || '').trim();
    const isoMatch = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) {
      const date = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
      return Number.isNaN(date.getTime()) ? null : date;
    }

    const ruMatch = normalized.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    if (ruMatch) {
      const date = new Date(Number(ruMatch[3]), Number(ruMatch[2]) - 1, Number(ruMatch[1]));
      return Number.isNaN(date.getTime()) ? null : date;
    }

    const date = new Date(normalized);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function formatDate(value) {
    const date = parseDate(value);
    if (!date) return value || '';
    return date.toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
  }

  function cleanTitle(rawTitle) {
    const title = String(rawTitle || '').trim();
    const parts = title.split('|');
    if (parts.length < 2) return title;

    const prefix = parts[0].trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.test(prefix);
    return match ? parts.slice(1).join('|').trim() : title;
  }

  function productData(product) {
    const map = characteristicMap(product);
    return {
      date: characteristicValue(map, FIELD_ALIASES.date),
      specialty: characteristicValue(map, FIELD_ALIASES.specialty),
      format: characteristicValue(map, FIELD_ALIASES.format),
      location: characteristicValue(map, FIELD_ALIASES.location),
      participants: characteristicValue(map, FIELD_ALIASES.participants),
      link: characteristicValue(map, FIELD_ALIASES.link),
      speakers: characteristicValue(map, FIELD_ALIASES.speakers),
      desc: characteristicValue(map, FIELD_ALIASES.desc),
      sponsors: characteristicValue(map, FIELD_ALIASES.sponsors),
    };
  }

  function normalizeProduct(product) {
    const data = productData(product);
    const dateObj = parseDate(data.date);
    if (!dateObj) return null;

    return {
      title: cleanTitle(product.title),
      data,
      sortTime: dateObj.getTime()
    };
  }

  function normalizeProducts(products) {
    return (Array.isArray(products) ? products : [])
      .map(normalizeProduct)
      .filter(Boolean)
      .sort((a, b) => a.sortTime - b.sortTime);
  }

  function monthFilterPath(year, monthTitle) {
    return `${CONFIG.calendarRootTitle}/@/${year}/@/${monthTitle}`;
  }

  async function loadMonth(year, monthKey) {
    const cacheKey = monthCacheKey(year, monthKey);
    const cached = readCache(cacheKey, CONFIG.monthCacheTtlMs);
    if (cached) return cached;

    const meta = getMonthMeta(year, monthKey);
    if (!meta) return [];

    const filterPath = monthFilterPath(year, meta.title);
    const results = [];
    const seen = new Set();
    let slice = 1;
    let total = 0;

    for (let step = 0; step < CONFIG.maxSlices; step += 1) {
      const data = await fetchJson({
        slice: String(slice),
        size: String(CONFIG.pageSize),
        'filters[storepartuid][0]': filterPath
      });

      if (!data || !Array.isArray(data.products)) {
        throw new Error(`Invalid month response for ${year}-${monthKey}`);
      }

      total = Number(data.total || total || 0);

      data.products.forEach((product) => {
        if (!product || !product.uid || seen.has(product.uid)) return;
        seen.add(product.uid);
        results.push(product);
      });

      setLoadingText(total ? `Загружено ${results.length} из ${total} мероприятий...` : UI_TEXT.loading);
      debug('Month slice loaded', year, monthKey, slice, results.length, total);

      if (!data.nextslice || !data.products.length) break;
      const nextSlice = Number(data.nextslice);
      if (!Number.isFinite(nextSlice) || nextSlice <= slice) break;
      slice = nextSlice;
      await sleep(CONFIG.requestDelayMs);
    }

    writeCache(cacheKey, results);
    return results;
  }

  function toolbarTitle() {
    const year = state.selectedYear;
    const month = monthTitleFromKey(state.selectedMonth);
    return year && month ? `${month.toUpperCase()} ${year}` : '—';
  }

  function updateToolbar() {
    const title = $('.mp-calendar__current-period');
    const yearLabel = $('.mp-calendar__year-label');
    const monthLabel = $('.mp-calendar__month-label');
    const monthText = monthTitleFromKey(state.selectedMonth);

    if (title) title.textContent = toolbarTitle();
    if (yearLabel) yearLabel.textContent = state.selectedYear || 'ГОД';
    if (monthLabel) monthLabel.textContent = monthText ? monthText.toUpperCase() : 'МЕСЯЦ';
  }

  function specialtyTags(value) {
    return String(value || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => `<span class="mp-calendar__tag">${escapeHtml(item)}</span>`)
      .join('');
  }

  function sponsorsHtml(value) {
    const parts = String(value || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    if (!parts.length) return '';

    const html = parts.map((item) => {
      const isUrl = /^https?:\/\//i.test(item);
      if (isUrl) return `<img src="${escapeHtml(item)}" alt="" loading="lazy">`;
      return `<span class="mp-calendar__sponsor-text">${escapeHtml(item)}</span>`;
    }).join('');

    return `<div class="mp-calendar__sponsors">${html}</div>`;
  }

  function linkHtml(link) {
    if (!link) return '';
    return `<div class="mp-calendar__link-wrap"><a class="mp-calendar__link" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Подробнее...</a></div>`;
  }

  function cardHtml(item) {
    const data = item.data;
    return `<article class="mp-calendar__card" data-event-date="${escapeHtml(data.date)}">
      <div class="mp-calendar__top">
        <div class="mp-calendar__tags">
          ${specialtyTags(data.specialty)}
          ${data.format ? `<span class="mp-calendar__tag">${escapeHtml(data.format)}</span>` : ''}
        </div>
        ${data.date ? `<div class="mp-calendar__date">${escapeHtml(formatDate(data.date))}</div>` : ''}
      </div>
      <div class="mp-calendar__content">
        <h3 class="mp-calendar__title">${escapeHtml(item.title)}</h3>
        ${data.desc ? `<p class="mp-calendar__desc">${escapeHtml(data.desc)}</p>` : ''}
        ${data.speakers ? `<p class="mp-calendar__speakers">${escapeHtml(data.speakers)}</p>` : ''}
      </div>
      <div class="mp-calendar__meta">
        ${data.participants ? `<p class="mp-calendar__count"><span class="mp-calendar__meta-label">Кол-во участников:</span> ${escapeHtml(data.participants)}</p>` : ''}
        ${data.location ? `<p class="mp-calendar__location"><span class="mp-calendar__meta-label">Место проведения:</span> ${escapeHtml(data.location)}</p>` : ''}
      </div>
      <div class="mp-calendar__bottom">
        ${sponsorsHtml(data.sponsors)}
        ${linkHtml(data.link)}
      </div>
    </article>`;
  }

  function renderList() {
    const list = $('.mp-calendar__list');
    if (!list) return;
    updateToolbar();

    if (!state.items.length) {
      list.innerHTML = `<div class="mp-calendar__empty">${escapeHtml(UI_TEXT.empty)}</div>`;
      return;
    }

    list.innerHTML = `<div class="mp-calendar__month-cards">${state.items.map(cardHtml).join('')}</div>`;
  }

  function getDropdown(type) {
    return $(`.mp-calendar__dropdown--${type}`);
  }

  function getDropdownOptions(dropdown) {
    return Array.from(dropdown.querySelectorAll('.mp-calendar__dropdown-option'));
  }

  function setDropdownValue(type, value, label) {
    const dropdown = getDropdown(type);
    if (!dropdown) return;

    dropdown.dataset.value = value || '';
    const valueNode = $('.mp-calendar__dropdown-value', dropdown);
    if (valueNode) valueNode.textContent = label || '—';

    getDropdownOptions(dropdown).forEach((option) => {
      const selected = option.dataset.value === String(value || '');
      option.classList.toggle('is-selected', selected);
      option.setAttribute('aria-selected', selected ? 'true' : 'false');
      option.setAttribute('tabindex', selected ? '0' : '-1');
    });
  }

  function renderDropdown(type, values, selectedValue, labeler) {
    const dropdown = getDropdown(type);
    if (!dropdown) return;

    const menu = $('.mp-calendar__dropdown-menu', dropdown);
    if (!menu) return;

    menu.innerHTML = values.map((value) => {
      const label = labeler(value);
      const selected = String(value) === String(selectedValue);
      return `<button class="mp-calendar__dropdown-option${selected ? ' is-selected' : ''}" type="button" role="option" data-value="${escapeHtml(value)}" aria-selected="${selected ? 'true' : 'false'}" tabindex="${selected ? '0' : '-1'}">${escapeHtml(label)}</button>`;
    }).join('');

    setDropdownValue(type, selectedValue, labeler(selectedValue));
  }

  function refreshYearDropdown() {
    const years = getYears();
    if (!years.length) return;
    if (!state.selectedYear || !years.includes(state.selectedYear)) state.selectedYear = years[0];
    renderDropdown('year', years, state.selectedYear, (value) => value);
  }

  function refreshMonthDropdown(preferredMonth) {
    const months = getMonths(state.selectedYear);
    const keys = months.map((month) => month.key);

    if (!keys.length) {
      state.selectedMonth = '';
      setDropdownValue('month', '', '—');
      const dropdown = getDropdown('month');
      const menu = dropdown ? $('.mp-calendar__dropdown-menu', dropdown) : null;
      if (menu) menu.innerHTML = '';
      return;
    }

    state.selectedMonth = chooseNearestMonth(keys, preferredMonth || state.selectedMonth);
    renderDropdown('month', keys, state.selectedMonth, (value) => monthTitleFromKey(value));
  }

  function closeDropdown(dropdown, restoreFocus = false) {
    if (!dropdown) return;
    dropdown.classList.remove('is-open');
    const trigger = $('.mp-calendar__dropdown-trigger', dropdown);
    if (trigger) {
      trigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) trigger.focus();
    }
  }

  function closeDropdowns() {
    $$('.mp-calendar__dropdown').forEach((dropdown) => closeDropdown(dropdown));
  }

  function openDropdown(dropdown) {
    if (!dropdown) return;
    closeDropdowns();
    dropdown.classList.add('is-open');

    const trigger = $('.mp-calendar__dropdown-trigger', dropdown);
    if (trigger) trigger.setAttribute('aria-expanded', 'true');

    const options = getDropdownOptions(dropdown);
    const selected = $('.mp-calendar__dropdown-option.is-selected', dropdown) || options[0];
    if (selected) selected.focus();
  }

  function moveOptionFocus(dropdown, direction) {
    const options = getDropdownOptions(dropdown);
    if (!options.length) return;

    const activeIndex = options.indexOf(document.activeElement);
    const selectedIndex = options.findIndex((option) => option.classList.contains('is-selected'));
    const currentIndex = activeIndex >= 0 ? activeIndex : Math.max(selectedIndex, 0);
    const nextIndex = Math.min(options.length - 1, Math.max(0, currentIndex + direction));
    options[nextIndex].focus();
  }

  async function loadAndRenderMonth() {
    const requestId = ++state.requestId;
    const year = state.selectedYear;
    const monthKey = state.selectedMonth;

    if (!year || !monthKey) {
      state.items = [];
      renderList();
      return;
    }

    setLoading(true);
    setLoadingText(UI_TEXT.loading);

    try {
      const products = await loadMonth(year, monthKey);
      if (requestId !== state.requestId) return;
      state.items = normalizeProducts(products);
      renderList();
      setLoading(false);
    } catch (error) {
      if (requestId !== state.requestId) return;
      warn('Month load failed', error);
      const stale = readCache(monthCacheKey(year, monthKey), CONFIG.monthCacheTtlMs, true);
      if (stale) {
        state.items = normalizeProducts(stale);
        renderList();
        setLoading(false);
        return;
      }
      setLoading(false);
      showError(UI_TEXT.loadError);
    }
  }

  async function applySelection(type, value) {
    if (type === 'year') {
      const previousMonth = state.selectedMonth || String(new Date().getMonth() + 1).padStart(2, '0');
      state.selectedYear = value;
      refreshYearDropdown();
      refreshMonthDropdown(previousMonth);
      updateToolbar();
      await loadAndRenderMonth();
      return;
    }

    if (type === 'month') {
      state.selectedMonth = value;
      refreshMonthDropdown(value);
      updateToolbar();
      await loadAndRenderMonth();
    }
  }

  function bindDropdowns() {
    $$('.mp-calendar__dropdown').forEach((dropdown) => {
      if (dropdown.dataset.bound === '1') return;

      const trigger = $('.mp-calendar__dropdown-trigger', dropdown);
      const type = dropdown.dataset.dropdown;

      if (trigger) {
        trigger.addEventListener('click', function (event) {
          event.stopPropagation();
          if (dropdown.classList.contains('is-open')) {
            closeDropdown(dropdown);
            return;
          }
          openDropdown(dropdown);
        });

        trigger.addEventListener('keydown', function (event) {
          if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
            event.preventDefault();
            openDropdown(dropdown);
          }
        });
      }

      dropdown.addEventListener('click', function (event) {
        const option = event.target.closest('.mp-calendar__dropdown-option');
        if (!option) return;
        closeDropdown(dropdown, false);
        applySelection(type, option.dataset.value || '');
      });

      dropdown.addEventListener('keydown', function (event) {
        if (!dropdown.classList.contains('is-open')) return;

        if (event.key === 'Escape') {
          event.preventDefault();
          closeDropdown(dropdown, true);
          return;
        }

        if (event.key === 'ArrowDown') {
          event.preventDefault();
          moveOptionFocus(dropdown, 1);
          return;
        }

        if (event.key === 'ArrowUp') {
          event.preventDefault();
          moveOptionFocus(dropdown, -1);
          return;
        }

        if (event.key === 'Enter' || event.key === ' ') {
          const option = event.target.closest('.mp-calendar__dropdown-option');
          if (!option) return;
          event.preventDefault();
          closeDropdown(dropdown, true);
          applySelection(type, option.dataset.value || '');
        }
      });

      dropdown.dataset.bound = '1';
    });

    if (!document.body.dataset.mpCalendarOutsideBound) {
      document.addEventListener('click', function (event) {
        if (!event.target.closest('.mp-calendar__dropdown')) closeDropdowns();
      });

      document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') closeDropdowns();
      });

      document.body.dataset.mpCalendarOutsideBound = '1';
    }
  }

  async function init() {
    setLoading(true);
    setLoadingText(UI_TEXT.loading);

    for (let attempt = 0; attempt < CONFIG.retryCount; attempt += 1) {
      try {
        state.tree = await loadTree();
        const defaultPeriod = getDefaultPeriod();
        state.selectedYear = defaultPeriod.year;
        state.selectedMonth = defaultPeriod.monthKey;

        bindDropdowns();
        refreshYearDropdown();
        refreshMonthDropdown(state.selectedMonth);
        updateToolbar();
        await loadAndRenderMonth();
        return;
      } catch (error) {
        warn('Init failed', error);
        if (attempt < CONFIG.retryCount - 1) await sleep(CONFIG.retryDelayMs);
      }
    }

    setLoading(false);
    showError(UI_TEXT.loadError);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
</script>
