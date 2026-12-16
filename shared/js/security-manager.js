/**
 * =========================================================================
 * EMAD AFANDI ENTERPRISE SECURITY & IP PROTECTION MANAGER (V5.0 ZERO TRUST)
 * 1. Cloudflare Access Edge SSO (No client-side PINs or QR bypass tokens)
 * 2. Hold-to-Reveal Anti-Screenshot Armor (Tactile Fingerprint Sensor)
 * 3. High-Contrast Forensic Dynamic Watermark (1-Sec Live Clock & Device ID)
 * 4. App-Switch & Screen-Sleep Privacy Curtain
 * 5. Anti-Copy & Anti-Screenshot Keyboard Interception
 * 6. Authenticated Inspection Sync via Cloudflare Pages Function (/api/inspections)
 * =========================================================================
 */

(function () {
  'use strict';

  const DEFAULT_CONFIG = {
    inactivityMinutes: 4,
    inspectionsApiUrl: '/api/inspections'
  };

  class EmadSecurityManager {
    constructor() {
      this.stationId = this.detectStationId();
      this.config = Object.assign({}, DEFAULT_CONFIG);
      this.inactivityTimer = null;
      this.watermarkInterval = null;
      this.deviceId = this.getOrCreateDeviceId();
      this.init();
    }

    detectStationId() {
      const path = window.location.pathname.toLowerCase();
      if (path.includes('espresso') || path.includes('1-')) return 'espresso';
      if (path.includes('traditional') || path.includes('2-')) return 'traditional';
      if (path.includes('backbar') || path.includes('3-')) return 'backbar';
      return 'espresso';
    }

    getStationTitle() {
      const titles = {
        espresso: 'محطة الإسبريسو والفلتر',
        traditional: 'محطة القهوة التراثية والشاي',
        backbar: 'محطة الباك بار والحلويات'
      };
      return titles[this.stationId] || 'محطة التشغيل';
    }

    getOrCreateDeviceId() {
      let id = localStorage.getItem('emad_sec_dev_id');
      if (!id) {
        id = 'AF-' + Math.floor(1000 + Math.random() * 9000);
        localStorage.setItem('emad_sec_dev_id', id);
      }
      return id;
    }

    init() {
      // Remove any legacy client-side credential config from localStorage/sessionStorage
      try {
        localStorage.removeItem('emad_security_config');
        sessionStorage.removeItem('emad_master_authorized');
        sessionStorage.removeItem('emad_qr_authorized');
        sessionStorage.removeItem(`emad_pin_auth_${this.stationId}`);
      } catch (e) {
        // Ignore storage access errors
      }

      // 1. Inject DOM Security Elements (Curtains, Watermark, Settings Modal)
      this.injectSecurityDom();

      // 2. Setup Anti-Copy, Anti-Screenshot, Privacy Curtain
      this.setupAntiLeakProtection();

      // 3. Setup Hold-to-Reveal Armor for Recipe Modals
      this.setupHoldToRevealObserver();

      // 4. Unlock Vault (Authentication enforced at Cloudflare Access Edge)
      this.hideAllOverlays();

      // 5. Setup Inactivity Privacy Watchdog
      this.setupInactivityWatcher();

      // 6. Expose Global Security API
      window.EmadSecurity = this;
    }

    // --- DOM Injection ---
    injectSecurityDom() {
      // 1. Anti-Capture Privacy Curtain (Cover screen on app switch / screenshot gesture)
      if (!document.getElementById('anti-capture-curtain')) {
        const curtain = document.createElement('div');
        curtain.id = 'anti-capture-curtain';
        curtain.innerHTML = `
          <img src="assets/emad-logo.png" alt="عماد أفندي" class="curtain-logo" onerror="this.style.display='none'">
          <div class="curtain-msg">🔒 محتوى محمي • كافيه ومحمصة عماد أفندي<br><span style="font-size:0.8rem; color:#94a3b8; font-weight:500;">يُحظر تصوير أو نسخ الريسيبي والمعايير</span></div>
        `;
        document.body.appendChild(curtain);
      }

      // 2. High-Contrast Forensic Dynamic Watermark Overlay
      if (!document.getElementById('forensic-watermark-overlay')) {
        const watermark = document.createElement('div');
        watermark.id = 'forensic-watermark-overlay';
        watermark.className = 'forensic-watermark-overlay';
        document.body.appendChild(watermark);
        this.updateWatermarkStamps();
        if (this.watermarkInterval) clearInterval(this.watermarkInterval);
        this.watermarkInterval = setInterval(() => this.updateWatermarkStamps(), 1000);
      }

      // 3. Security Overlays & Manager Modal Container
      if (!document.getElementById('security-overlays-container')) {
        const container = document.createElement('div');
        container.id = 'security-overlays-container';
        container.innerHTML = `
          <!-- MANAGER / ZERO TRUST STATUS MODAL -->
          <div id="manager-settings-modal" class="modal-overlay" onclick="if(event.target===this) window.EmadSecurity.closeManagerModal()">
            <div class="modal-content" style="max-width:440px;">
              <div class="modal-header">
                <h3 class="modal-title">⚙️ لوحة حماية وأمان عماد أفندي</h3>
                <button class="modal-close" onclick="window.EmadSecurity.closeManagerModal()">&times;</button>
              </div>
              <div style="font-size:0.84rem; color:#cbd5e1; display:flex; flex-direction:column; gap:14px; margin-top:10px;">
                <div style="background:#0c0f17; border:1px solid var(--border-gold); border-radius:12px; padding:12px;">
                  <strong style="color:var(--gold-bright); display:block; margin-bottom:6px;">🛡️ حالة المصادقة (Cloudflare Access Zero Trust):</strong>
                  <div style="font-size:0.78rem; color:#94a3b8; line-height:1.6;">
                    يتم التحقق من هوية الجهاز والجلسة عبر Cloudflare Access SSO، وتُرسل تقارير الفحص عبر الخادم الموثّق (<code>/api/inspections</code>).
                  </div>
                  <div style="font-size:0.75rem; color:#64748b; margin-top:6px;">
                    معرف الجهاز: <strong style="color:#e2e8f0;">${this.deviceId}</strong>
                  </div>
                </div>

                <a href="../manager-dashboard/" class="btn-security-action" style="text-decoration:none; background:linear-gradient(135deg, #d4af37 0%, #b89628 100%); color:#000; font-weight:800; font-size:0.86rem;">
                  📊 فتح لوحة تحكم ومتابعة العمليات (Manager Dashboard)
                </a>

                <button class="btn-security-action" style="background:transparent; border:1px solid rgba(239,68,68,0.5); color:#f87171; font-size:0.82rem;" onclick="window.EmadSecurity.signOutSession()">
                  🔒 تسجيل الخروج من جلسة Cloudflare Access
                </button>
              </div>
            </div>
          </div>
        `;
        document.body.appendChild(container);
      }
    }

    // --- 2. Anti-Leak & Anti-Screenshot Event Listeners ---
    setupAntiLeakProtection() {
      // A. Block Right-Click Context Menu Everywhere
      document.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        return false;
      }, { capture: true });

      // B. Block Copy, Cut, Select, Drag
      ['copy', 'cut', 'selectstart', 'dragstart'].forEach(evt => {
        document.addEventListener(evt, (e) => {
          if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
            return true;
          }
          e.preventDefault();
          return false;
        }, { capture: true });
      });

      // C. Intercept Screenshot / Print / Source Inspection Shortcuts
      document.addEventListener('keydown', (e) => {
        const isCtrl = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();

        if (
          (isCtrl && ['c', 'x', 's', 'p', 'u', 'a'].includes(key)) ||
          key === 'f12' ||
          key === 'printscreen' ||
          (isCtrl && e.shiftKey && ['i', 'j', 'c'].includes(key))
        ) {
          e.preventDefault();
          e.stopPropagation();
          this.triggerCurtainFlash(true);
          return false;
        }
      }, { capture: true });

      // D. Privacy Curtain on App Minimize / Sleep / Tab Switch
      const curtain = document.getElementById('anti-capture-curtain');
      const showCurtain = () => {
        if (curtain) curtain.classList.add('active');
        this.blurAllRevealedSpecs();
      };
      const hideCurtain = () => {
        if (curtain) curtain.classList.remove('active');
        this.blurAllRevealedSpecs();
      };

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          showCurtain();
        } else {
          hideCurtain();
        }
      });

      window.addEventListener('blur', () => {
        showCurtain();
      });

      window.addEventListener('focus', () => {
        hideCurtain();
      });
    }

    triggerCurtainFlash(isAlarm = false) {
      const curtain = document.getElementById('anti-capture-curtain');
      if (curtain) {
        if (isAlarm) curtain.classList.add('alarm-strobe');
        curtain.classList.add('active');
        setTimeout(() => {
          curtain.classList.remove('active');
          if (isAlarm) curtain.classList.remove('alarm-strobe');
        }, 1200);
      }
      this.showToast('⚠️ تحذير: محتوى الريسيبي محمي ومراقب رقمياً! يُحظر التصوير أو النسخ.');
    }

    // --- 3. Dynamic Forensic Watermark ---
    updateWatermarkStamps() {
      const overlay = document.getElementById('forensic-watermark-overlay');
      if (!overlay) return;

      const now = new Date();
      const timeStr = now.toLocaleDateString('ar-EG-u-nu-latn') + ' ' +
                      now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const stampText = `عماد أفندي • ${this.getStationTitle()} • جهاز: ${this.deviceId} • ${timeStr} • ملكية فكرية محمية`;

      let html = '';
      for (let i = 0; i < 16; i++) {
        html += `<div class="watermark-stamp">${stampText}</div>`;
      }
      overlay.innerHTML = html;
    }

    // --- 4. HOLD-TO-REVEAL ANTI-SCREENSHOT ARMOR ---
    setupHoldToRevealObserver() {
      const modal = document.getElementById('recipe-detail-modal');
      const content = document.getElementById('recipe-detail-content');
      if (!modal || !content) return;

      const observer = new MutationObserver(() => {
        this.attachArmorToModalContent();
      });

      observer.observe(content, { childList: true });
    }

    attachArmorToModalContent() {
      const content = document.getElementById('recipe-detail-content');
      if (!content) return;

      const sheetBody = content.querySelector('.detail-sheet-body');
      if (!sheetBody || sheetBody.dataset.armorAttached === 'true') return;
      sheetBody.dataset.armorAttached = 'true';

      const touchzone = document.createElement('div');
      touchzone.className = 'secret-reveal-touchzone';
      touchzone.id = 'secret-reveal-touchzone';
      touchzone.innerHTML = `
        <div class="fingerprint-icon-wrap">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
            <path d="M12 2a10 10 0 0 0-10 10c0 4.4 2.9 8.2 7 9.5"/>
            <path d="M12 6a6 6 0 0 0-6 6c0 2.2 1.2 4.1 3 5.1"/>
            <path d="M12 10a2 2 0 0 0-2 2c0 .9.6 1.7 1.5 1.9"/>
          </svg>
        </div>
        <div class="reveal-text-block">
          <span class="reveal-title">🔒 معايير الجرامات والتحضير مشفرة أمنياً</span>
          <span class="reveal-sub">اضغط واستمر باللمس بصباعك لكشف المعايير للتشغيل</span>
        </div>
      `;

      const sections = sheetBody.querySelectorAll('.sop-section-block');
      if (sections.length > 0) {
        const wrapper = document.createElement('div');
        wrapper.className = 'secret-vault-spec-wrapper';
        wrapper.id = 'secret-vault-spec-wrapper';

        const vaultContent = document.createElement('div');
        vaultContent.className = 'secret-vault-content';

        sections.forEach(sec => vaultContent.appendChild(sec));
        wrapper.appendChild(vaultContent);

        const sizeSwitcher = sheetBody.querySelector('.detail-size-switchers');
        if (sizeSwitcher && sizeSwitcher.nextSibling) {
          sheetBody.insertBefore(touchzone, sizeSwitcher.nextSibling);
        } else {
          sheetBody.insertBefore(touchzone, sheetBody.firstChild);
        }
        sheetBody.appendChild(wrapper);

        const startReveal = (e) => {
          if (e.touches && e.touches.length > 1) {
            this.blurAllRevealedSpecs();
            this.triggerCurtainFlash(true);
            return;
          }
          wrapper.classList.add('revealed');
          touchzone.classList.add('touching');
          const title = touchzone.querySelector('.reveal-title');
          if (title) title.innerText = '🔓 جاري عرض المعايير (ارفع يدك للإغلاق الفوري)';
        };

        const stopReveal = () => {
          wrapper.classList.remove('revealed');
          touchzone.classList.remove('touching');
          const title = touchzone.querySelector('.reveal-title');
          if (title) title.innerText = '🔒 معايير الجرامات والتحضير مشفرة أمنياً';
        };

        [touchzone, wrapper].forEach(el => {
          el.addEventListener('touchstart', startReveal, { passive: true });
          el.addEventListener('touchend', stopReveal, { passive: true });
          el.addEventListener('touchcancel', stopReveal, { passive: true });
          el.addEventListener('mousedown', startReveal);
        });
        window.addEventListener('mouseup', stopReveal);
      }
    }

    blurAllRevealedSpecs() {
      const wrapper = document.getElementById('secret-vault-spec-wrapper');
      const touchzone = document.getElementById('secret-reveal-touchzone');
      if (wrapper) wrapper.classList.remove('revealed');
      if (touchzone) {
        touchzone.classList.remove('touching');
        const title = touchzone.querySelector('.reveal-title');
        if (title) title.innerText = '🔒 معايير الجرامات والتحضير مشفرة أمنياً';
      }
    }

    signOutSession() {
      this.blurAllRevealedSpecs();
      window.location.href = '/cdn-cgi/access/logout';
    }

    lockStationImmediately() {
      this.blurAllRevealedSpecs();
      const modal = document.getElementById('recipe-detail-modal');
      if (modal) {
        modal.classList.remove('open');
        document.body.classList.remove('modal-open');
        document.body.style.overflow = '';
      }
      this.signOutSession();
    }

    // --- 5. Inactivity Privacy Watchdog (4 Minutes) ---
    setupInactivityWatcher() {
      const resetInactivity = () => {
        clearTimeout(this.inactivityTimer);
        const timeoutMs = (this.config.inactivityMinutes || 4) * 60 * 1000;
        this.inactivityTimer = setTimeout(() => {
          this.blurAllRevealedSpecs();
          const modal = document.getElementById('recipe-detail-modal');
          if (modal) {
            modal.classList.remove('open');
            document.body.classList.remove('modal-open');
            document.body.style.overflow = '';
          }
          this.showToast('🔒 تم إخفاء المعايير تلقائياً لعدم التفاعل لمدة 4 دقائق');
        }, timeoutMs);
      };

      ['touchstart', 'touchmove', 'click', 'mousemove', 'keydown', 'scroll'].forEach(evt => {
        window.addEventListener(evt, resetInactivity, { passive: true });
      });

      resetInactivity();
    }

    // --- 6. Overlay Helpers ---
    showOverlay(id) {
      document.body.classList.remove('vault-unlocked');
      document.querySelectorAll('.security-fullscreen-overlay').forEach(el => {
        el.classList.remove('active');
      });
      const el = document.getElementById(id);
      if (el) el.classList.add('active');
    }

    hideAllOverlays() {
      document.querySelectorAll('.security-fullscreen-overlay').forEach(el => {
        el.classList.remove('active');
      });
      document.body.classList.add('vault-unlocked');
    }

    showToast(msg) {
      let toast = document.getElementById('security-toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'security-toast';
        toast.className = 'sync-status-toast';
        document.body.appendChild(toast);
      }
      toast.innerHTML = `<span>${msg}</span>`;
      toast.classList.add('show');
      setTimeout(() => toast.classList.remove('show'), 3500);
    }

    // --- 7. Manager Settings Controls ---
    openManagerModal() {
      const modal = document.getElementById('manager-settings-modal');
      if (modal) modal.classList.add('open');
    }

    closeManagerModal() {
      const modal = document.getElementById('manager-settings-modal');
      if (modal) modal.classList.remove('open');
    }

    // --- 8. Authenticated Inspection Sync via Cloudflare Pages Function (/api/inspections) ---
    async submitChecklistToGoogleSheets(detailsPayload) {
      const logHistory = JSON.parse(localStorage.getItem('emad_inspection_logs') || '[]');
      logHistory.unshift(detailsPayload);
      if (logHistory.length > 50) logHistory.pop();
      localStorage.setItem('emad_inspection_logs', JSON.stringify(logHistory));

      try {
        const response = await fetch(this.config.inspectionsApiUrl, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json'
          },
          body: JSON.stringify(detailsPayload)
        });

        if (response.status === 401 || response.status === 403) {
          this.showToast('🔒 انتهت جلسة Cloudflare Access — يرجى إعادة تسجيل الدخول لإرسال الفحص.');
          return { success: false, unauthorized: true };
        }

        if (!response.ok) {
          this.showToast('⚠️ تعذر ترحيل الفحص للخادم حالياً — تم الحفظ محلياً.');
          return { success: true, fallbackLocal: true };
        }

        this.showToast('✓ تم اعتماد الفحص وترحيله لشيت جوجل بنجاح!');
        return { success: true };
      } catch (err) {
        console.warn('Checklist sync warning (saved locally):', err);
        this.showToast('✓ تم حفظ الفحص محلياً بنجاح!');
        return { success: true, fallbackLocal: true };
      }
    }
  }

  // Initialize Security Engine on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => new EmadSecurityManager());
  } else {
    new EmadSecurityManager();
  }
})();
