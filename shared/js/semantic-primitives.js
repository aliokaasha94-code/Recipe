/**
 * Shared vanilla DOM semantic button and interactive card primitives for Emad Afandi Recipe stations.
 * Guarantees native <button type="button"> semantics, accessible labels, and keyboard operability
 * per WCAG 2.2 SC 2.1.1 (G202) and SC 4.1.2 (G108, ARIA14).
 */
(function (global) {
  'use strict';

  function escapeAttr(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /**
   * Renders a native <button type="button"> interactive card HTML string.
   * @param {Object} options
   * @param {string} [options.className]
   * @param {string} [options.onClick]
   * @param {string} [options.ariaLabel]
   * @param {string} [options.title]
   * @param {string} [options.contentHtml]
   * @param {Record<string, string>} [options.attributes]
   * @returns {string}
   */
  function renderInteractiveCardHtml(options) {
    const opts = options || {};
    const attrs = ['type="button"'];
    if (opts.className) attrs.push(`class="${escapeAttr(opts.className)}"`);
    if (opts.ariaLabel) attrs.push(`aria-label="${escapeAttr(opts.ariaLabel)}"`);
    if (opts.title) attrs.push(`title="${escapeAttr(opts.title)}"`);
    if (opts.onClick) attrs.push(`onclick="${escapeAttr(opts.onClick)}"`);
    if (opts.attributes && typeof opts.attributes === 'object') {
      Object.keys(opts.attributes).forEach((key) => {
        const val = opts.attributes[key];
        if (val !== undefined && val !== null) {
          attrs.push(`${key}="${escapeAttr(val)}"`);
        }
      });
    }
    return `<button ${attrs.join(' ')}>${opts.contentHtml || ''}</button>`;
  }

  /**
   * Creates a native <button type="button"> DOM element for triggers and toggle controls.
   * @param {Object} options
   * @param {string} [options.id]
   * @param {string} [options.className]
   * @param {string} [options.ariaLabel]
   * @param {string} [options.ariaControls]
   * @param {boolean} [options.ariaPressed]
   * @param {string} [options.title]
   * @param {string} [options.innerHTML]
   * @param {string} [options.textContent]
   * @param {Function} [options.onClick]
   * @returns {HTMLButtonElement}
   */
  function createActionTrigger(options) {
    const opts = options || {};
    const btn = document.createElement('button');
    btn.type = 'button';
    if (opts.id) btn.id = opts.id;
    if (opts.className) btn.className = opts.className;
    if (opts.ariaLabel) btn.setAttribute('aria-label', opts.ariaLabel);
    if (opts.ariaControls) btn.setAttribute('aria-controls', opts.ariaControls);
    if (typeof opts.ariaPressed === 'boolean') {
      btn.setAttribute('aria-pressed', String(opts.ariaPressed));
    }
    if (opts.title) btn.title = opts.title;
    if (opts.innerHTML !== undefined) {
      btn.innerHTML = opts.innerHTML;
    } else if (opts.textContent !== undefined) {
      btn.textContent = opts.textContent;
    }
    if (typeof opts.onClick === 'function') {
      btn.addEventListener('click', opts.onClick);
    }
    return btn;
  }

  /**
   * Ensures any legacy non-semantic .manager-lock-trigger elements are upgraded to native <button type="button">.
   * @param {ParentNode} [root=document]
   */
  function upgradeManagerLockTriggers(root) {
    const scope = root || document;
    const triggers = scope.querySelectorAll('.manager-lock-trigger');
    triggers.forEach((el) => {
      if (el.tagName === 'BUTTON') {
        if (!el.getAttribute('type')) el.setAttribute('type', 'button');
        return;
      }
      const btn = createActionTrigger({
        className: el.className,
        title: el.getAttribute('title') || 'إعدادات الأمان والمدير',
        ariaLabel: el.getAttribute('aria-label') || el.getAttribute('title') || 'إعدادات الأمان والمدير',
        innerHTML: el.innerHTML,
      });
      const inlineOnClick = el.getAttribute('onclick');
      if (inlineOnClick) {
        btn.setAttribute('onclick', inlineOnClick);
      }
      el.parentNode && el.parentNode.replaceChild(btn, el);
    });
  }

  global.EmadSemanticPrimitives = {
    renderInteractiveCardHtml: renderInteractiveCardHtml,
    createActionTrigger: createActionTrigger,
    upgradeManagerLockTriggers: upgradeManagerLockTriggers,
  };
})(window);
