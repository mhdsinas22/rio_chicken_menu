/**
 * Domain Service - VersionUpdateService
 * Polls deployed version.json and coordinates safe, non-disruptive automatic page reloads
 * when a new deployment is detected while preserving all localStorage customer/cart data.
 */
(function (root) {
  'use strict';

  const RELOAD_SESSION_KEY = 'rio_chicken_last_reload_version';
  const RELOAD_TIMESTAMP_KEY = 'rio_chicken_last_reload_ts';
  const DEFAULT_POLL_INTERVAL_MS = 30000;
  const DEFAULT_INTERACTION_GRACE_MS = 2500;
  const DEFAULT_RETRY_DELAY_MS = 1000;
  const RELOAD_LOOP_COOLDOWN_MS = 60000;

  class VersionUpdateService {
    /**
     * @param {Object} [options]
     * @param {string} [options.currentVersion] - Currently loaded build version
     * @param {string} [options.versionUrl='version.json'] - Endpoint to check deployed version
     * @param {number} [options.pollIntervalMs=30000] - Polling interval in ms (default 30s)
     * @param {number} [options.interactionGraceMs=2500] - Grace period after user input before reload
     * @param {number} [options.retryDelayMs=1000] - Delay before re-checking if user is still busy
     * @param {Object} [options.orderController] - Reference to OrderController for modal/submission state
     * @param {Object} [options.modalController] - Reference to ModalController for zoom modal state
     * @param {function(string): Promise<Object>} [options.fetchVersionFn] - Custom fetcher (for testing)
     * @param {function(): void} [options.reloadFn] - Custom reload handler (for testing)
     */
    constructor(options = {}) {
      const initialBuildVersion =
        options.currentVersion !== undefined
          ? options.currentVersion
          : (root.RioMenu && root.RioMenu.BUILD_VERSION) || null;

      this._currentVersion = initialBuildVersion;
      this._pendingVersion = null;
      this._versionUrl = options.versionUrl || 'version.json';
      this._pollIntervalMs =
        typeof options.pollIntervalMs === 'number' && options.pollIntervalMs > 0
          ? options.pollIntervalMs
          : DEFAULT_POLL_INTERVAL_MS;
      this._interactionGraceMs =
        typeof options.interactionGraceMs === 'number' && options.interactionGraceMs >= 0
          ? options.interactionGraceMs
          : DEFAULT_INTERACTION_GRACE_MS;
      this._retryDelayMs =
        typeof options.retryDelayMs === 'number' && options.retryDelayMs > 0
          ? options.retryDelayMs
          : DEFAULT_RETRY_DELAY_MS;

      this._orderController = options.orderController || null;
      this._modalController = options.modalController || null;
      this._fetchVersionFn = options.fetchVersionFn || null;
      this._reloadFn = options.reloadFn || null;

      this._isChecking = false;
      this._isReloading = false;
      this._lastInteractionAt = 0;
      this._activePointerOrTouch = false;
      this._pollTimer = null;
      this._waitTimer = null;
      this._initialized = false;

      this._boundVisibilityChange = () => this._handleVisibilityChange();
      this._boundPageShow = () => this._handleVisibilityChange();
      this._boundInteraction = () => this._recordInteraction();
      this._boundPointerDown = () => {
        this._activePointerOrTouch = true;
        this._recordInteraction();
      };
      this._boundPointerUp = () => {
        this._activePointerOrTouch = false;
        this._recordInteraction();
        this._scheduleSafeReloadCheck();
      };
      this._boundFocusOut = () => {
        this._scheduleSafeReloadCheck();
      };
    }

    /**
     * Returns the currently loaded version identifier.
     * @returns {string|null}
     */
    get currentVersion() {
      return this._currentVersion;
    }

    /**
     * Returns the detected pending version identifier if an update is waiting to apply.
     * @returns {string|null}
     */
    get pendingVersion() {
      return this._pendingVersion;
    }

    /**
     * Returns true if an update has been detected and is waiting for a safe reload window.
     * @returns {boolean}
     */
    get isUpdatePending() {
      return Boolean(this._pendingVersion && this._pendingVersion !== this._currentVersion);
    }

    /**
     * Returns true if a reload has been triggered.
     * @returns {boolean}
     */
    get isReloading() {
      return this._isReloading;
    }

    /**
     * Starts periodic polling, visibility listeners, and user activity tracking.
     */
    init() {
      if (this._initialized) {
        return;
      }
      this._initialized = true;

      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', this._boundVisibilityChange);
        document.addEventListener('keydown', this._boundInteraction, { passive: true });
        document.addEventListener('input', this._boundInteraction, { passive: true });
        document.addEventListener('pointerdown', this._boundPointerDown, { passive: true });
        document.addEventListener('pointerup', this._boundPointerUp, { passive: true });
        document.addEventListener('pointercancel', this._boundPointerUp, { passive: true });
        document.addEventListener('touchstart', this._boundPointerDown, { passive: true });
        document.addEventListener('touchend', this._boundPointerUp, { passive: true });
        document.addEventListener('touchcancel', this._boundPointerUp, { passive: true });
        document.addEventListener('focusout', this._boundFocusOut, { passive: true });
      }

      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('pageshow', this._boundPageShow);
        window.addEventListener('online', this._boundVisibilityChange);
        window.addEventListener('scroll', this._boundInteraction, { passive: true });
      }

      this._startPolling();
      this.checkForUpdate();
    }

    /**
     * Stops timers and removes event listeners.
     */
    destroy() {
      if (this._pollTimer) {
        clearInterval(this._pollTimer);
        this._pollTimer = null;
      }
      if (this._waitTimer) {
        clearTimeout(this._waitTimer);
        this._waitTimer = null;
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', this._boundVisibilityChange);
        document.removeEventListener('keydown', this._boundInteraction);
        document.removeEventListener('input', this._boundInteraction);
        document.removeEventListener('pointerdown', this._boundPointerDown);
        document.removeEventListener('pointerup', this._boundPointerUp);
        document.removeEventListener('pointercancel', this._boundPointerUp);
        document.removeEventListener('touchstart', this._boundPointerDown);
        document.removeEventListener('touchend', this._boundPointerUp);
        document.removeEventListener('touchcancel', this._boundPointerUp);
        document.removeEventListener('focusout', this._boundFocusOut);
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('pageshow', this._boundPageShow);
        window.removeEventListener('online', this._boundVisibilityChange);
        window.removeEventListener('scroll', this._boundInteraction);
      }
      this._initialized = false;
    }

    _startPolling() {
      if (this._pollTimer) {
        clearInterval(this._pollTimer);
      }
      this._pollTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return;
        }
        this.checkForUpdate();
      }, this._pollIntervalMs);
    }

    _handleVisibilityChange() {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      this.checkForUpdate();
    }

    _recordInteraction() {
      this._lastInteractionAt = Date.now();
    }

    /**
     * Fetches the deployed version.json with cache-busting and no-store headers.
     * @returns {Promise<{version?: string}|null>}
     */
    async _fetchRemoteVersionData() {
      if (typeof this._fetchVersionFn === 'function') {
        return this._fetchVersionFn(this._versionUrl);
      }
      if (typeof fetch !== 'function') {
        return null;
      }
      const sep = this._versionUrl.includes('?') ? '&' : '?';
      const url = `${this._versionUrl}${sep}t=${Date.now()}`;
      const response = await fetch(url, {
        method: 'GET',
        cache: 'no-store',
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'Pragma': 'no-cache'
        }
      });
      if (!response || !response.ok) {
        return null;
      }
      return response.json();
    }

    /**
     * Checks whether the deployed version differs from the currently loaded version.
     * @returns {Promise<{updated: boolean, currentVersion: string|null, remoteVersion?: string|null}>}
     */
    async checkForUpdate() {
      if (this._isChecking || this._isReloading) {
        return {
          updated: this.isUpdatePending,
          currentVersion: this._currentVersion,
          remoteVersion: this._pendingVersion
        };
      }

      this._isChecking = true;
      try {
        const data = await this._fetchRemoteVersionData();
        const remoteVersion =
          data && typeof data.version === 'string' && data.version.trim()
            ? data.version.trim()
            : null;

        if (!remoteVersion) {
          return {
            updated: false,
            currentVersion: this._currentVersion,
            remoteVersion: null
          };
        }

        // If no build version was pre-embedded, adopt the initial server version as baseline
        if (!this._currentVersion) {
          this._currentVersion = remoteVersion;
          return {
            updated: false,
            currentVersion: this._currentVersion,
            remoteVersion
          };
        }

        if (remoteVersion !== this._currentVersion) {
          this._pendingVersion = remoteVersion;
          this._attemptReloadIfSafe();
          return {
            updated: true,
            currentVersion: this._currentVersion,
            remoteVersion
          };
        }

        return {
          updated: false,
          currentVersion: this._currentVersion,
          remoteVersion
        };
      } catch (_) {
        // Network offline or transient fetch error; ignore silently until next check
        return {
          updated: this.isUpdatePending,
          currentVersion: this._currentVersion,
          remoteVersion: this._pendingVersion
        };
      } finally {
        this._isChecking = false;
      }
    }

    /**
     * Determines whether the customer is currently interacting with the website
     * (open modal, focused form input, ongoing order submission, or recent gesture).
     * @returns {boolean}
     */
    isUserBusy() {
      // 1. Check ongoing WhatsApp order submission
      if (this._orderController && this._orderController._isSubmittingOrder) {
        return true;
      }

      // 2. Check active pointer/touch press
      if (this._activePointerOrTouch) {
        return true;
      }

      // 3. Check recent user interaction grace window
      if (
        this._lastInteractionAt > 0 &&
        Date.now() - this._lastInteractionAt < this._interactionGraceMs
      ) {
        return true;
      }

      if (typeof document === 'undefined') {
        return false;
      }

      // 4. Check body/html modal-open or keyboard-open state classes
      if (
        (document.documentElement &&
          document.documentElement.classList &&
          document.documentElement.classList.contains('modal-open')) ||
        (document.body &&
          document.body.classList &&
          (document.body.classList.contains('modal-open') ||
            document.body.classList.contains('keyboard-open')))
      ) {
        return true;
      }

      // 5. Check specific modal elements (#productModal, #cartModal, #zoomModal)
      if (typeof document.getElementById === 'function') {
        const modalIds = ['productModal', 'cartModal', 'zoomModal'];
        for (const id of modalIds) {
          const el = document.getElementById(id);
          if (
            el &&
            ((el.classList && el.classList.contains('open')) ||
              el.getAttribute('aria-hidden') === 'false')
          ) {
            return true;
          }
        }
      }

      // 6. Check any generic open modal selector
      if (typeof document.querySelector === 'function') {
        const openModal = document.querySelector('.modal.open, .sheet-modal.open');
        if (openModal) {
          return true;
        }
      }

      // 7. Check if any form input, textarea, select, or editable element is focused
      const activeEl = document.activeElement;
      if (activeEl && activeEl !== document.body && activeEl !== document.documentElement) {
        const tag = (activeEl.tagName || '').toUpperCase();
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          activeEl.isContentEditable
        ) {
          return true;
        }
      }

      return false;
    }

    /**
     * Checks sessionStorage to prevent repeated reload loops for the same version.
     * @param {string} targetVersion
     * @returns {boolean}
     */
    _hasRecentlyReloadedFor(targetVersion) {
      try {
        if (typeof sessionStorage !== 'undefined') {
          const lastVersion = sessionStorage.getItem(RELOAD_SESSION_KEY);
          const lastTs = Number(sessionStorage.getItem(RELOAD_TIMESTAMP_KEY) || 0);
          if (
            lastVersion === targetVersion &&
            lastTs > 0 &&
            Date.now() - lastTs < RELOAD_LOOP_COOLDOWN_MS
          ) {
            return true;
          }
        }
      } catch (_) {
        // Ignore sessionStorage errors
      }
      return false;
    }

    _recordReloadAttempt(targetVersion) {
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem(RELOAD_SESSION_KEY, targetVersion);
          sessionStorage.setItem(RELOAD_TIMESTAMP_KEY, String(Date.now()));
        }
      } catch (_) {
        // Ignore sessionStorage errors
      }
    }

    /**
     * Ensures customer form fields in memory are persisted to localStorage before reload,
     * without clearing or altering any existing localStorage keys.
     */
    _preserveCustomerDataBeforeReload() {
      try {
        if (
          this._orderController &&
          this._orderController._waService &&
          this._orderController._customer
        ) {
          this._orderController._waService.saveCustomerDetails(
            this._orderController._customer
          );
        }
      } catch (_) {
        // Ignore storage write errors
      }
    }

    _scheduleSafeReloadCheck() {
      if (!this.isUpdatePending || this._isReloading) {
        return;
      }
      if (this._waitTimer) {
        clearTimeout(this._waitTimer);
      }
      this._waitTimer = setTimeout(() => {
        this._waitTimer = null;
        this._attemptReloadIfSafe();
      }, this._retryDelayMs);
    }

    /**
     * Attempts to reload immediately if the user is not busy; otherwise queues a check.
     * @returns {boolean} true if reload was executed, false if deferred or skipped
     */
    _attemptReloadIfSafe() {
      if (!this.isUpdatePending || this._isReloading) {
        return false;
      }

      if (this.isUserBusy()) {
        this._scheduleSafeReloadCheck();
        return false;
      }

      const targetVersion = this._pendingVersion;
      if (this._hasRecentlyReloadedFor(targetVersion)) {
        // Prevent reload loop if we already reloaded for this exact version recently
        this._currentVersion = targetVersion;
        this._pendingVersion = null;
        return false;
      }

      this._isReloading = true;
      this._preserveCustomerDataBeforeReload();
      this._recordReloadAttempt(targetVersion);

      if (typeof this._reloadFn === 'function') {
        this._reloadFn(targetVersion);
      } else if (typeof window !== 'undefined' && window.location) {
        window.location.reload();
      }
      return true;
    }
  }

  root.RioMenu = root.RioMenu || {};
  root.RioMenu.Domain = root.RioMenu.Domain || {};
  root.RioMenu.Domain.VersionUpdateService = VersionUpdateService;
})(typeof window !== 'undefined' ? window : globalThis);

