(() => {
  let overlay = null;

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'image-lightbox';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML = '<img alt="">';
    overlay.addEventListener('click', close);
    document.body.appendChild(overlay);
    return overlay;
  }

  function open(src, alt) {
    const el = ensureOverlay();
    const img = el.querySelector('img');
    img.src = src;
    img.alt = alt || '';
    el.classList.add('is-open');
  }

  function close() {
    if (overlay) overlay.classList.remove('is-open');
  }

  document.addEventListener('click', (e) => {
    const img = e.target.closest('.book-page article.markdown img');
    if (!img) return;
    if (img.closest('a')) return;
    open(img.currentSrc || img.src, img.alt);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
})();
