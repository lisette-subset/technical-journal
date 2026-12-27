(() => {
  const HOVER_DELAY_MS = 220;
  const HIDE_DELAY_MS = 180;
  const SKIP_EXTENSIONS = /\.(pdf|png|jpe?g|gif|webp|svg|zip|tar|gz|mp4|mp3)$/i;

  const cache = new Map();
  let popover = null;
  let showTimer = null;
  let hideTimer = null;
  let activeLink = null;
  let activeRequestId = 0;

  function ensurePopover() {
    if (popover) return popover;
    popover = document.createElement('div');
    popover.className = 'link-preview-popover';
    popover.setAttribute('role', 'tooltip');
    popover.innerHTML = `
      <div class="link-preview-header">
        <div class="link-preview-title"></div>
        <span class="link-preview-badge"></span>
      </div>
      <div class="link-preview-body"></div>
    `;
    popover.addEventListener('mouseenter', () => {
      clearTimeout(hideTimer);
    });
    popover.addEventListener('mouseleave', () => {
      scheduleHide();
    });
    document.body.appendChild(popover);
    return popover;
  }

  function positionPopover(link) {
    const el = ensurePopover();
    const rect = link.getBoundingClientRect();
    const margin = 10;

    // Temporarily ensure measurable dimensions
    const popWidth = Math.min(400, window.innerWidth - 24);
    const popHeight = Math.min(el.scrollHeight || 220, 320);

    let left = rect.left;
    if (left + popWidth > window.innerWidth - 12) {
      left = window.innerWidth - popWidth - 12;
    }
    if (left < 12) left = 12;

    let top = rect.bottom + margin;
    if (top + popHeight > window.innerHeight - 12 && rect.top - popHeight - margin > 12) {
      top = rect.top - popHeight - margin;
    }

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  function renderPopover({ title, badge, html }) {
    const el = ensurePopover();
    el.querySelector('.link-preview-title').textContent = title || 'Preview';
    el.querySelector('.link-preview-badge').textContent = badge || '';
    el.querySelector('.link-preview-body').innerHTML = html || '';
    el.classList.add('is-visible');
    if (activeLink) {
      positionPopover(activeLink);
    }
  }

  function hidePopover() {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    activeLink = null;
    if (popover) {
      popover.classList.remove('is-visible');
    }
  }

  function scheduleHide() {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hidePopover, HIDE_DELAY_MS);
  }

  function parseWikipediaUrl(url) {
    const match = url.hostname.match(/^([a-z-]+)\.wikipedia\.org$/i);
    if (!match) return null;
    const pathMatch = url.pathname.match(/^\/wiki\/(.+)$/);
    if (!pathMatch) return null;
    return {
      lang: match[1],
      title: decodeURIComponent(pathMatch[1]),
    };
  }

  async function fetchWikipediaPreview(wiki) {
    const cacheKey = `wiki:${wiki.lang}:${wiki.title}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey);

    const apiUrl = `https://${wiki.lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(wiki.title)}`;
    const res = await fetch(apiUrl, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    const thumb = data.thumbnail?.source
      ? `<img class="link-preview-thumb" src="${escapeHtml(data.thumbnail.source)}" alt="">`
      : '';
    const extract = data.extract_html || `<p>${escapeHtml(data.extract || 'No summary available.')}</p>`;
    const result = {
      title: data.title || wiki.title,
      badge: 'Wikipedia',
      html: `${thumb}${extract}`,
    };
    cache.set(cacheKey, result);
    return result;
  }

  async function fetchInternalPreview(url) {
    const pageKey = `internal:${url.origin}${url.pathname}`;
    let doc = cache.get(pageKey);

    if (!doc) {
      const res = await fetch(url.origin + url.pathname);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      doc = new DOMParser().parseFromString(text, 'text/html');
      cache.set(pageKey, doc);
    }

    const article = doc.querySelector('.book-page article.markdown') || doc.querySelector('article');
    const titleEl = article?.querySelector('h1') || doc.querySelector('title');
    const title = (titleEl?.textContent || url.pathname).replace(/\s*#$/, '').trim();

    if (!article) {
      return {
        title,
        badge: url.pathname,
        html: '<p class="link-preview-loading">No preview content found.</p>',
      };
    }

    const clone = article.cloneNode(true);
    clone.querySelectorAll('script, style, .anchor').forEach((n) => n.remove());

    // If link targets a specific heading/anchor, show from that element onward
    if (url.hash) {
      const id = decodeURIComponent(url.hash.slice(1));
      const target = clone.querySelector(`[id="${CSS.escape(id)}"]`);
      if (target) {
        const frag = document.createElement('div');
        let cur = target;
        let count = 0;
        while (cur && count < 6) {
          frag.appendChild(cur.cloneNode(true));
          cur = cur.nextElementSibling;
          count++;
        }
        return {
          title: `${title} § ${target.textContent.trim()}`,
          badge: url.pathname + url.hash,
          html: frag.innerHTML,
        };
      }
    }

    // Remove the duplicate top h1 if it matches the header title
    const firstH1 = clone.querySelector('h1');
    if (firstH1 && firstH1.textContent.trim() === title) {
      firstH1.remove();
    }

    return {
      title,
      badge: url.pathname,
      html: clone.innerHTML,
    };
  }

  function buildExternalFallback(link, url) {
    const label = link.textContent.trim() || url.hostname;
    const customTitle = link.getAttribute('title');
    const note = customTitle ? `<p>${escapeHtml(customTitle)}</p>` : '';
    return {
      title: label,
      badge: url.hostname,
      html: `${note}<div class="link-preview-url">${escapeHtml(url.href)}</div>`,
    };
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function handleShow(link) {
    const href = link.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) {
      return;
    }

    let url;
    try {
      url = new URL(href, window.location.href);
    } catch {
      return;
    }

    if (SKIP_EXTENSIONS.test(url.pathname)) return;
    // Skip self-link to current page without hash
    if (url.origin === window.location.origin && url.pathname === window.location.pathname && !url.hash) {
      return;
    }

    activeLink = link;
    const requestId = ++activeRequestId;

    const customPreview = link.dataset.preview;
    if (customPreview) {
      renderPopover({
        title: link.textContent.trim() || url.hostname,
        badge: url.hostname,
        html: `<p>${escapeHtml(customPreview)}</p>`,
      });
      return;
    }

    const isInternal = url.origin === window.location.origin;
    const wiki = parseWikipediaUrl(url);

    if (!isInternal && !wiki) {
      renderPopover(buildExternalFallback(link, url));
      return;
    }

    renderPopover({
      title: link.textContent.trim() || url.hostname,
      badge: isInternal ? url.pathname : 'Wikipedia',
      html: '<p class="link-preview-loading">Loading preview…</p>',
    });

    try {
      const data = isInternal
        ? await fetchInternalPreview(url)
        : await fetchWikipediaPreview(wiki);
      if (requestId === activeRequestId && activeLink === link) {
        renderPopover(data);
      }
    } catch {
      if (requestId === activeRequestId && activeLink === link) {
        renderPopover(buildExternalFallback(link, url));
      }
    }
  }

  function init() {
    const container = document.querySelector('.book-page');
    if (!container) return;

    container.addEventListener('mouseover', (e) => {
      const link = e.target.closest('article.markdown a');
      if (!link) return;
      clearTimeout(hideTimer);
      if (activeLink === link) return;
      clearTimeout(showTimer);
      showTimer = setTimeout(() => handleShow(link), HOVER_DELAY_MS);
    });

    container.addEventListener('mouseout', (e) => {
      const link = e.target.closest('article.markdown a');
      if (!link) return;
      if (e.relatedTarget && link.contains(e.relatedTarget)) return;
      scheduleHide();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') hidePopover();
    });

    window.addEventListener('scroll', () => {
      if (popover?.classList.contains('is-visible')) {
        hidePopover();
      }
    }, { passive: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
