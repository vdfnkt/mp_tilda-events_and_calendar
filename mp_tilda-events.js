(function () {
  const CONFIG = {
    endpoint: 'https://store.tildaapi.com/api/getproductslist/',
    rootPartUid: '990975424962',
    eventsRootTitle: 'Мероприятия',
    pageSize: 100,
    initialVisibleCount: 3,
    visibleStep: 2,
    requestTimeoutMs: 8000,
    requestDelayMs: 80,
    retryCount: 4,
    retryDelayMs: 300,
    maxSlices: 20,
    treeCacheKey: 'mp_events_tree_v1',
    listCacheKey: 'mp_events_list_v1',
    treeCacheTtlMs: 60 * 60 * 1000,
    listCacheTtlMs: 10 * 60 * 1000,
    debug: false
  };

  const UI_TEXT = {
    loading: 'Ищем актуальные мероприятия...',
    loadError: 'Не удалось загрузить мероприятия. Попробуйте обновить страницу.',
    empty: 'Актуальные мероприятия не найдены.',
    more: 'Показать еще',
    placeholder: 'Мероприятие',
    details: 'Подробнее...'
  };

  const FIELD_ALIASES = {
    date: ['date', 'date_start'],
    desc: ['desc'],
    link: ['link', 'page_url']
  };

  const root = document.querySelector('[data-mp-events]');
  if (!root) return;

  const state = {
    items: [],
    visibleCount: CONFIG.initialVisibleCount
  };

  const $ = (selector, scope = root) => scope.querySelector(selector);

  function debug() {
    if (CONFIG.debug && typeof console !== 'undefined') {
      console.log.apply(console, ['[MP Events]'].concat(Array.from(arguments)));
    }
  }

  function warn() {
    if (CONFIG.debug && typeof console !== 'undefined') {
      console.warn.apply(console, ['[MP Events]'].concat(Array.from(arguments)));
    }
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
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function setLoading(isLoading) {
    const loader = $('.mp-events__loading');
    if (!loader) return;
    loader.classList.toggle('is-active', Boolean(isLoading));
    root.classList.toggle('is-loading', Boolean(isLoading));
  }

  function setLoadingText(text) {
    const node = $('.mp-events__loading-text');
    if (node) node.textContent = text;
  }

  function showError(message) {
    const list = $('.mp-events__list');
    if (!list) return;
    list.innerHTML = '<div class="mp-events__error">' + escapeHtml(message || UI_TEXT.loadError) + '</div>';
    toggleMoreButton();
  }

  function readCache(key, ttlMs, allowExpired) {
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
      sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data: data }));
    } catch (error) {
      warn('Cache write failed', key, error);
    }
  }

  async function fetchJson(extraParams) {
    const params = new URLSearchParams({
      storepartuid: String(CONFIG.rootPartUid),
      getparts: 'true',
      getoptions: 'true',
      flag_root: 'withroot',
      c: String(Date.now())
    });

    Object.entries(extraParams || {}).forEach(function (entry) {
      const key = entry[0];
      const value = entry[1];
      if (value === undefined || value === null || value === '') return;
      params.set(key, String(value));
    });

    const controller = new AbortController();
    const timeoutId = setTimeout(function () {
      controller.abort();
    }, CONFIG.requestTimeoutMs);

    try {
      const response = await fetch(CONFIG.endpoint + '?' + params.toString(), {
        mode: 'cors',
        signal: controller.signal
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    } catch (error) {
      if (error && error.name === 'AbortError') throw new Error('Request timeout');
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  function normalizeKey(key) {
    let normalized = String(key || '').trim().toLowerCase();
    while (normalized.endsWith(':')) normalized = normalized.slice(0, -1).trim();
    return normalized;
  }

  function characteristicMap(product) {
    const map = {};
    (Array.isArray(product && product.characteristics) ? product.characteristics : []).forEach(function (item) {
      const key = normalizeKey(item && item.title);
      if (!key) return;
      map[key] = String((item && item.value) || '').trim();
    });
    return map;
  }

  function characteristicValue(map, aliases) {
    for (let index = 0; index < aliases.length; index += 1) {
      const value = map[aliases[index]];
      if (value) return value;
    }
    return '';
  }

  function parseDate(value) {
    const normalized = String(value || '').trim();
    let match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      const date = new Date(year, month - 1, day);
      if (
        date.getFullYear() === year &&
        date.getMonth() === month - 1 &&
        date.getDate() === day
      ) {
        return date;
      }
      return null;
    }

    match = normalized.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    if (match) {
      const day = Number(match[1]);
      const month = Number(match[2]);
      const year = Number(match[3]);
      const date = new Date(year, month - 1, day);
      if (
        date.getFullYear() === year &&
        date.getMonth() === month - 1 &&
        date.getDate() === day
      ) {
        return date;
      }
      return null;
    }

    return null;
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

  function startOfToday() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return today;
  }

  function cleanTitle(rawTitle) {
    const title = String(rawTitle || '').trim();
    const parts = title.split('|');
    if (parts.length < 2) return title;

    const prefix = parts[0].trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.test(prefix);
    return match ? parts.slice(1).join('|').trim() : title;
  }

  function eventRoot(parts) {
    return (Array.isArray(parts) ? parts : []).find(function (part) {
      return String((part && part.title) || '').trim() === CONFIG.eventsRootTitle;
    }) || null;
  }

  function buildDirections(parts) {
    const rootPart = eventRoot(parts);
    if (!rootPart) return [];

    return (Array.isArray(rootPart.subparts) ? rootPart.subparts : [])
      .map(function (part) {
        return {
          title: String((part && part.title) || '').trim()
        };
      })
      .filter(function (part) {
        return Boolean(part.title);
      });
  }

  async function loadDirections() {
    const cached = readCache(CONFIG.treeCacheKey, CONFIG.treeCacheTtlMs, false);
    if (cached && cached.length) return cached;

    try {
      const data = await fetchJson({ size: '1', slice: '1' });
      const directions = buildDirections(data && data.parts);
      if (!directions.length) throw new Error('Events tree not found');
      writeCache(CONFIG.treeCacheKey, directions);
      return directions;
    } catch (error) {
      const stale = readCache(CONFIG.treeCacheKey, CONFIG.treeCacheTtlMs, true);
      if (stale && stale.length) return stale;
      throw error;
    }
  }

  function directionFilterPath(directionTitle) {
    return CONFIG.eventsRootTitle + '/@/' + directionTitle;
  }

  async function loadDirectionProducts(directionTitle) {
    const results = [];
    const seen = new Set();
    let slice = 1;

    for (let step = 0; step < CONFIG.maxSlices; step += 1) {
      const data = await fetchJson({
        slice: String(slice),
        size: String(CONFIG.pageSize),
        'filters[storepartuid][0]': directionFilterPath(directionTitle)
      });

      if (!data || !Array.isArray(data.products)) {
        throw new Error('Invalid direction response for ' + directionTitle);
      }

      data.products.forEach(function (product) {
        if (!product || !product.uid || seen.has(product.uid)) return;
        seen.add(product.uid);
        results.push(product);
      });

      if (!data.nextslice || !data.products.length) break;
      const nextSlice = Number(data.nextslice);
      if (!Number.isFinite(nextSlice) || nextSlice <= slice) break;
      slice = nextSlice;
      await sleep(CONFIG.requestDelayMs);
    }

    return results;
  }

  function productData(product) {
    const map = characteristicMap(product);
    return {
      date: characteristicValue(map, FIELD_ALIASES.date),
      desc: characteristicValue(map, FIELD_ALIASES.desc),
      link: characteristicValue(map, FIELD_ALIASES.link)
    };
  }

  function productImage(product) {
    const directCandidates = [
      product && product.photo,
      product && product.image,
      product && product.img,
      product && product.picture
    ];

    for (let index = 0; index < directCandidates.length; index += 1) {
      if (directCandidates[index]) return String(directCandidates[index]);
    }

    const arrayCandidates = [
      product && product.images,
      product && product.pictures,
      product && product.gallery
    ];

    for (let arrayIndex = 0; arrayIndex < arrayCandidates.length; arrayIndex += 1) {
      const candidate = arrayCandidates[arrayIndex];
      if (!Array.isArray(candidate) || !candidate.length) continue;

      const first = candidate[0];
      if (typeof first === 'string' && first) return first;
      if (first && typeof first === 'object') {
        const nested = first.img || first.image || first.photo || first.src || first.url;
        if (nested) return String(nested);
      }
    }

    return '';
  }

  function normalizeProduct(product, directionTitle) {
    const data = productData(product);
    const dateObj = parseDate(data.date);
    if (!dateObj) return null;

    if (dateObj.getTime() < startOfToday().getTime()) return null;

    return {
      uid: String(product.uid),
      title: cleanTitle(product.title),
      direction: directionTitle,
      image: productImage(product),
      data: data,
      sortTime: dateObj.getTime()
    };
  }

  async function loadEvents() {
    const cached = readCache(CONFIG.listCacheKey, CONFIG.listCacheTtlMs, false);
    if (cached && cached.length) return cached;

    const directions = await loadDirections();
    const merged = [];
    const seen = new Set();

    for (let index = 0; index < directions.length; index += 1) {
      const direction = directions[index];
      setLoadingText('Ищем актуальные мероприятия: ' + direction.title + '...');
      const products = await loadDirectionProducts(direction.title);
      products.forEach(function (product) {
        const normalized = normalizeProduct(product, direction.title);
        if (!normalized || seen.has(normalized.uid)) return;
        seen.add(normalized.uid);
        merged.push(normalized);
      });
    }

    merged.sort(function (a, b) {
      return a.sortTime - b.sortTime;
    });

    writeCache(CONFIG.listCacheKey, merged);
    return merged;
  }

  function cardImageHtml(item) {
    if (!item.image) {
      return '<div class="mp-events__placeholder">' + escapeHtml(UI_TEXT.placeholder) + '</div>';
    }

    return '<img class="mp-events__image" src="' + escapeHtml(item.image) + '" alt="' + escapeHtml(item.title) + '" loading="lazy">';
  }

  function cardLinkHtml(link) {
    if (!link) return '';
    return '<div class="mp-events__link-wrap"><a class="mp-events__link" href="' + escapeHtml(link) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(UI_TEXT.details) + '</a></div>';
  }

  function cardHtml(item) {
    return '<article class="mp-events__card">' +
      '<div class="mp-events__media">' + cardImageHtml(item) + '</div>' +
      '<div class="mp-events__content">' +
        '<div class="mp-events__top">' +
          '<span class="mp-events__tag">' + escapeHtml(item.direction) + '</span>' +
          '<span class="mp-events__date">' + escapeHtml(formatDate(item.data.date)) + '</span>' +
        '</div>' +
        '<h3 class="mp-events__title">' + escapeHtml(item.title) + '</h3>' +
        (item.data.desc ? '<p class="mp-events__desc">' + escapeHtml(item.data.desc) + '</p>' : '') +
        cardLinkHtml(item.data.link) +
      '</div>' +
    '</article>';
  }

  function toggleMoreButton() {
    const actions = $('.mp-events__actions');
    const button = $('.mp-events__more');
    if (!actions || !button) return;

    const hasMore = state.visibleCount < state.items.length;
    actions.hidden = !hasMore;
    button.textContent = UI_TEXT.more;
  }

  function renderList() {
    const list = $('.mp-events__list');
    if (!list) return;

    if (!state.items.length) {
      list.innerHTML = '<div class="mp-events__empty">' + escapeHtml(UI_TEXT.empty) + '</div>';
      toggleMoreButton();
      return;
    }

    const visibleItems = state.items.slice(0, state.visibleCount);
    list.innerHTML = '<div class="mp-events__grid">' + visibleItems.map(cardHtml).join('') + '</div>';
    toggleMoreButton();
  }

  function bindActions() {
    const button = $('.mp-events__more');
    if (!button || button.dataset.bound === '1') return;

    button.addEventListener('click', function () {
      state.visibleCount += CONFIG.visibleStep;
      renderList();
    });

    button.dataset.bound = '1';
  }

  async function init() {
    setLoading(true);
    setLoadingText(UI_TEXT.loading);
    bindActions();

    for (let attempt = 0; attempt < CONFIG.retryCount; attempt += 1) {
      try {
        state.items = await loadEvents();
        state.visibleCount = CONFIG.initialVisibleCount;
        renderList();
        setLoading(false);
        debug('Events loaded', state.items.length);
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
