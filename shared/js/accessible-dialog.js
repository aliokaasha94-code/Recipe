/* ==========================================================================
   EMAD AFANDI — Shared Vanilla Accessible Dialog Controller
   WCAG 2.2 SC 2.1.1, SC 2.1.2, SC 2.4.3, SC 4.1.2 (ARIA16, G108, G202, G21, F85)
   ========================================================================== */
(function () {
  if (window.AccessibleDialogController) return;

  const FOCUSABLE_SELECTOR = [
    'a[href]',
    'area[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'iframe',
    '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(', ');

  const inertStateMap = new WeakMap();
  const activeStack = [];
  const dialogMeta = new WeakMap();

  function isElementVisible(el) {
    if (!el || el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    if (el.closest('[inert], [hidden], [aria-hidden="true"]')) {
      return false;
    }
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
    return el.getClientRects().length > 0;
  }

  function getFocusableElements(container) {
    return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
      (el) => el.tabIndex >= 0 && isElementVisible(el)
    );
  }

  function applyInertToBackground(dialogEl) {
    const affected = [];
    let current = dialogEl;

    while (current && current !== document.body && current.parentElement) {
      const parent = current.parentElement;
      Array.from(parent.children).forEach((child) => {
        if (
          child === current ||
          !(child instanceof HTMLElement) ||
          child.tagName === 'SCRIPT' ||
          child.tagName === 'STYLE' ||
          child.tagName === 'LINK' ||
          child.tagName === 'TEMPLATE'
        ) {
          return;
        }
        const existing = inertStateMap.get(child);
        if (existing) {
          existing.count += 1;
        } else {
          inertStateMap.set(child, {
            count: 1,
            prevInert: child.inert,
            prevAriaHidden: child.getAttribute('aria-hidden'),
          });
          child.inert = true;
          child.setAttribute('aria-hidden', 'true');
        }
        affected.push(child);
      });
      current = parent;
    }

    return function restoreInert() {
      affected.forEach((child) => {
        const state = inertStateMap.get(child);
        if (!state) return;
        state.count -= 1;
        if (state.count <= 0) {
          inertStateMap.delete(child);
          child.inert = state.prevInert;
          if (state.prevAriaHidden === null) {
            child.removeAttribute('aria-hidden');
          } else {
            child.setAttribute('aria-hidden', state.prevAriaHidden);
          }
        }
      });
    };
  }

  function handleGlobalKeydown(event) {
    if (activeStack.length === 0) return;
    const topDialog = activeStack[activeStack.length - 1];
    const meta = dialogMeta.get(topDialog);
    if (!meta) return;

    if (event.key === 'Escape' && meta.closeOnEscape && typeof meta.onClose === 'function') {
      event.preventDefault();
      event.stopPropagation();
      meta.onClose();
      return;
    }

    if (event.key !== 'Tab') return;

    const focusables = getFocusableElements(topDialog);
    if (focusables.length === 0) {
      event.preventDefault();
      topDialog.focus();
      return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;

    if (event.shiftKey) {
      if (!active || active === first || !topDialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !topDialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  let keyListenerAttached = false;

  function ensureKeyListener() {
    if (!keyListenerAttached) {
      document.addEventListener('keydown', handleGlobalKeydown, true);
      keyListenerAttached = true;
    }
  }

  function maybeRemoveKeyListener() {
    if (keyListenerAttached && activeStack.length === 0) {
      document.removeEventListener('keydown', handleGlobalKeydown, true);
      keyListenerAttached = false;
    }
  }

  function ensureAriaAttributes(dialogEl, options) {
    dialogEl.setAttribute('role', 'dialog');
    dialogEl.setAttribute('aria-modal', 'true');
    if (!dialogEl.hasAttribute('tabindex')) {
      dialogEl.setAttribute('tabindex', '-1');
    }

    if (options.labelledBy) {
      dialogEl.setAttribute('aria-labelledby', options.labelledBy);
    } else if (options.label) {
      dialogEl.setAttribute('aria-label', options.label);
    } else if (!dialogEl.hasAttribute('aria-labelledby') && !dialogEl.hasAttribute('aria-label')) {
      const heading = dialogEl.querySelector('h1, h2, h3, h4, .modal-title, .security-card-title, .dash-lock-title');
      if (heading) {
        if (!heading.id) {
          heading.id = (dialogEl.id || 'accessible-dialog') + '-title';
        }
        dialogEl.setAttribute('aria-labelledby', heading.id);
      }
    }
  }

  const controller = {
    open(dialogEl, options = {}) {
      if (!dialogEl) return;

      // If already open, refresh ARIA & focus
      if (dialogMeta.has(dialogEl)) {
        const existing = dialogMeta.get(dialogEl);
        existing.onClose = options.onClose ?? existing.onClose;
        existing.closeOnEscape = options.closeOnEscape !== undefined ? options.closeOnEscape : existing.closeOnEscape;
        ensureAriaAttributes(dialogEl, options);
        return;
      }

      const previousActiveElement =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;

      ensureAriaAttributes(dialogEl, options);

      const cleanupInert =
        options.inertBackground !== false ? applyInertToBackground(dialogEl) : () => {};

      const meta = {
        onClose: options.onClose,
        closeOnEscape: options.closeOnEscape !== false,
        restoreFocus: options.restoreFocus !== false,
        previousActiveElement,
        cleanupInert,
        rafId: null,
      };

      dialogMeta.set(dialogEl, meta);
      activeStack.push(dialogEl);
      ensureKeyListener();

      meta.rafId = window.requestAnimationFrame(() => {
        if (!dialogMeta.has(dialogEl) || !dialogEl.isConnected) return;
        const explicitTarget =
          typeof options.initialFocus === 'string'
            ? dialogEl.querySelector(options.initialFocus)
            : options.initialFocus;
        if (explicitTarget && isElementVisible(explicitTarget)) {
          explicitTarget.focus();
          return;
        }
        if (document.activeElement instanceof HTMLElement && dialogEl.contains(document.activeElement)) {
          return;
        }
        const focusables = getFocusableElements(dialogEl);
        if (focusables.length > 0) {
          focusables[0].focus();
        } else {
          dialogEl.focus();
        }
      });
    },

    close(dialogEl) {
      if (!dialogEl) return;
      const meta = dialogMeta.get(dialogEl);
      if (!meta) return;

      if (meta.rafId !== null) {
        window.cancelAnimationFrame(meta.rafId);
      }
      dialogMeta.delete(dialogEl);
      const idx = activeStack.lastIndexOf(dialogEl);
      if (idx !== -1) {
        activeStack.splice(idx, 1);
      }
      maybeRemoveKeyListener();
      meta.cleanupInert();

      if (
        meta.restoreFocus &&
        activeStack.length === 0 &&
        meta.previousActiveElement &&
        meta.previousActiveElement.isConnected
      ) {
        meta.previousActiveElement.focus();
      }
    },

    closeAll() {
      while (activeStack.length > 0) {
        this.close(activeStack[activeStack.length - 1]);
      }
    },
  };

  window.AccessibleDialogController = controller;
})();
