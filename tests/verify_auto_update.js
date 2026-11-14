/**
 * Verification Suite - Automatic Website Updates & Safe Reload
 * Tests version.json generation, Firebase cache headers, 30s polling & visibility detection,
 * modal/form interaction guards, reload loop protection, and localStorage data preservation.
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execSync } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');

async function runTests() {
  // 1. Verify version.json changes between builds and syncs with index.html & src/app.min.js
  const versionPath = path.join(projectRoot, 'version.json');
  assert.ok(fs.existsSync(versionPath), 'version.json must exist after build');
  const v1 = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
  assert.ok(v1.version && typeof v1.version === 'string', 'version.json must contain a string version');

  execSync('node scripts/build.js', { cwd: projectRoot, stdio: 'pipe' });
  const v2 = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
  assert.ok(v2.version && typeof v2.version === 'string', 'Second build must produce valid version.json');
  assert.notStrictEqual(v1.version, v2.version, 'version.json version identifier must change between builds');

  const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
  assert.ok(
    html.includes(`href="assets/css/app.min.css?v=${v2.version}"`),
    'index.html must reference versioned app.min.css'
  );
  assert.ok(
    html.includes(`src="src/app.min.js?v=${v2.version}"`),
    'index.html must reference versioned app.min.js'
  );
  console.log(`✅ Build version generation verified (${v1.version} -> ${v2.version}).`);

  // 2. Verify Firebase Hosting cache configuration in firebase.json
  const firebaseConfig = JSON.parse(fs.readFileSync(path.join(projectRoot, 'firebase.json'), 'utf8'));
  const headers = firebaseConfig.hosting && firebaseConfig.hosting.headers;
  assert.ok(Array.isArray(headers), 'firebase.json must define hosting.headers');

  const versionHeaderRule = headers.find((h) => h.source === '/version.json' || h.source === '**/version.json');
  assert.ok(versionHeaderRule, 'firebase.json must include a header rule for version.json');
  const versionCacheHeader = versionHeaderRule.headers.find((h) => h.key.toLowerCase() === 'cache-control');
  assert.strictEqual(
    versionCacheHeader.value,
    'no-store, no-cache, must-revalidate',
    'version.json must be served with Cache-Control: no-store, no-cache, must-revalidate'
  );

  const imageHeaderRule = headers.find((h) => h.source.includes('webp'));
  assert.ok(imageHeaderRule, 'firebase.json must keep long-term caching rule for images');
  const imageCacheHeader = imageHeaderRule.headers.find((h) => h.key.toLowerCase() === 'cache-control');
  assert.ok(
    imageCacheHeader.value.includes('max-age=31536000') && imageCacheHeader.value.includes('immutable'),
    'Images must retain long-term immutable caching'
  );
  console.log('✅ firebase.json Cache-Control headers verified.');

  // 3. Setup simulated browser environment for runtime verification
  const localStore = {};
  const sessionStore = {};
  global.window = global;
  global.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(localStore, k) ? localStore[k] : null),
    setItem: (k, v) => { localStore[k] = String(v); },
    removeItem: (k) => { delete localStore[k]; },
    clear: () => { Object.keys(localStore).forEach((k) => delete localStore[k]); }
  };
  global.sessionStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(sessionStore, k) ? sessionStore[k] : null),
    setItem: (k, v) => { sessionStore[k] = String(v); },
    removeItem: (k) => { delete sessionStore[k]; },
    clear: () => { Object.keys(sessionStore).forEach((k) => delete sessionStore[k]); }
  };

  const docListeners = {};
  const winListeners = {};
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...cls) => cls.forEach((c) => set.add(c)),
      remove: (...cls) => cls.forEach((c) => set.delete(c)),
      contains: (c) => set.has(c),
      toggle: (c, force) => {
        const shouldAdd = force !== undefined ? Boolean(force) : !set.has(c);
        if (shouldAdd) set.add(c);
        else set.delete(c);
        return shouldAdd;
      }
    };
  };

  const elementsById = {
    productModal: { id: 'productModal', classList: makeClassList(), _attrs: { 'aria-hidden': 'true' }, getAttribute(k) { return this._attrs[k]; }, setAttribute(k, v) { this._attrs[k] = String(v); } },
    cartModal: { id: 'cartModal', classList: makeClassList(), _attrs: { 'aria-hidden': 'true' }, getAttribute(k) { return this._attrs[k]; }, setAttribute(k, v) { this._attrs[k] = String(v); } },
    zoomModal: { id: 'zoomModal', classList: makeClassList(), _attrs: { 'aria-hidden': 'true' }, getAttribute(k) { return this._attrs[k]; }, setAttribute(k, v) { this._attrs[k] = String(v); } }
  };

  const docElement = { classList: makeClassList(), style: { setProperty: () => {} }, setAttribute: () => {} };
  const bodyElement = { classList: makeClassList(), style: {} };

  global.document = {
    readyState: 'loading',
    visibilityState: 'visible',
    documentElement: docElement,
    body: bodyElement,
    activeElement: bodyElement,
    addEventListener: (evt, fn) => {
      docListeners[evt] = docListeners[evt] || [];
      docListeners[evt].push(fn);
    },
    removeEventListener: (evt, fn) => {
      if (docListeners[evt]) {
        docListeners[evt] = docListeners[evt].filter((f) => f !== fn);
      }
    },
    getElementById: (id) => elementsById[id] || null,
    querySelector: () => {
      for (const el of Object.values(elementsById)) {
        if (el.classList.contains('open')) return el;
      }
      return null;
    },
    querySelectorAll: () => []
  };

  global.window.addEventListener = (evt, fn) => {
    winListeners[evt] = winListeners[evt] || [];
    winListeners[evt].push(fn);
  };
  global.window.removeEventListener = (evt, fn) => {
    if (winListeners[evt]) {
      winListeners[evt] = winListeners[evt].filter((f) => f !== fn);
    }
  };

  // Load production bundle (src/app.min.js)
  const bundleCode = fs.readFileSync(path.join(projectRoot, 'src/app.min.js'), 'utf8');
  eval(bundleCode);

  const { Domain, Data } = global.RioMenu;
  assert.strictEqual(global.RioMenu.BUILD_VERSION, v2.version, 'Bundle BUILD_VERSION must match version.json');
  assert.ok(Domain.VersionUpdateService, 'VersionUpdateService must be exported on RioMenu.Domain');

  // 4. Populate cart and customer details in localStorage before update check
  const repo = new Data.MenuRepository(Data.MENU_ITEMS, Data.MENU_CATEGORIES, Domain.MenuItem);
  const i18n = new Domain.I18nService(Data.UI_TRANSLATIONS, Data.MENU_CATEGORIES);
  const cart = new Domain.CartService(repo);
  const waService = new Domain.WhatsAppOrderService(i18n);

  const firstItem = repo.getItemById('item-01');
  cart.addItem(firstItem, 2);
  const savedCustomer = {
    name: 'Mohammed Sinas',
    phone: '0503839301',
    orderType: 'delivery',
    address: 'Al Hamdaniyah, Jeddah'
  };
  waService.saveCustomerDetails(savedCustomer);

  const rawCartBefore = global.localStorage.getItem('rio_chicken_cart_v1');
  const rawCustomerBefore = global.localStorage.getItem('rio_chicken_customer_v1');
  assert.ok(rawCartBefore, 'Cart must be saved in rio_chicken_cart_v1');
  assert.ok(rawCustomerBefore, 'Customer details must be saved in rio_chicken_customer_v1');

  // 5. Verify modal, form input, and order submission protection during update detection
  let remoteServerVersion = v2.version;
  let reloadCount = 0;
  let lastReloadedVersion = null;
  const mockOrderController = {
    _isSubmittingOrder: false,
    _waService: waService,
    _customer: { ...savedCustomer }
  };

  const updater = new Domain.VersionUpdateService({
    currentVersion: v2.version,
    pollIntervalMs: 30000,
    interactionGraceMs: 50,
    retryDelayMs: 40,
    orderController: mockOrderController,
    fetchVersionFn: async () => ({ version: remoteServerVersion }),
    reloadFn: (ver) => {
      reloadCount += 1;
      lastReloadedVersion = ver;
    }
  });

  assert.strictEqual(updater._pollIntervalMs, 30000, 'Default polling interval must be 30,000ms (30s)');

  // 5a. Same version -> no update
  const checkSame = await updater.checkForUpdate();
  assert.strictEqual(checkSame.updated, false, 'Same version should not trigger update');
  assert.strictEqual(reloadCount, 0, 'Should not reload when version is unchanged');

  // 5b. Open Cart Modal while new version is deployed -> must NOT interrupt
  elementsById.cartModal.classList.add('open');
  elementsById.cartModal.setAttribute('aria-hidden', 'false');
  bodyElement.classList.add('modal-open');

  remoteServerVersion = '1.0.0-new-deploy-v3';
  const checkWhileCartOpen = await updater.checkForUpdate();
  assert.strictEqual(checkWhileCartOpen.updated, true, 'Must detect new deployed version');
  assert.strictEqual(updater.isUpdatePending, true, 'Update must be marked pending');
  assert.strictEqual(reloadCount, 0, 'Must NOT reload while cart modal is open');

  // 5c. Close Cart Modal, but open Product Modal -> still must NOT reload
  elementsById.cartModal.classList.remove('open');
  elementsById.cartModal.setAttribute('aria-hidden', 'true');
  elementsById.productModal.classList.add('open');
  elementsById.productModal.setAttribute('aria-hidden', 'false');
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(reloadCount, 0, 'Must NOT reload while product modal is open');

  // 5d. Close Product Modal, but focus a customer input field -> still must NOT reload
  elementsById.productModal.classList.remove('open');
  elementsById.productModal.setAttribute('aria-hidden', 'true');
  bodyElement.classList.remove('modal-open');
  global.document.activeElement = { tagName: 'INPUT' };
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(reloadCount, 0, 'Must NOT reload while customer input is focused');

  // 5e. Blur input, but order submission is in progress -> still must NOT reload
  global.document.activeElement = bodyElement;
  mockOrderController._isSubmittingOrder = true;
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(reloadCount, 0, 'Must NOT reload while order submission is in progress');

  // 5f. Finish order submission -> safe reload should now execute automatically!
  mockOrderController._isSubmittingOrder = false;
  await new Promise((r) => setTimeout(r, 80));
  assert.strictEqual(reloadCount, 1, 'Must reload automatically once customer interaction finishes');
  assert.strictEqual(lastReloadedVersion, '1.0.0-new-deploy-v3', 'Must reload to the newly deployed version');
  console.log('✅ Safe automatic reload deferral (cart modal, product modal, form input, order submission) verified.');

  // 6. Verify reload loop protection via sessionStorage
  const loopUpdater = new Domain.VersionUpdateService({
    currentVersion: v2.version,
    interactionGraceMs: 0,
    fetchVersionFn: async () => ({ version: '1.0.0-new-deploy-v3' }),
    reloadFn: () => {
      reloadCount += 1;
    }
  });
  await loopUpdater.checkForUpdate();
  assert.strictEqual(reloadCount, 1, 'Reload loop guard must prevent repeated reload for the same version');
  console.log('✅ Reload loop protection verified.');

  // 7. Verify visibilitychange trigger detects new deployment when tab becomes visible
  let visReloadCount = 0;
  const visUpdater = new Domain.VersionUpdateService({
    currentVersion: '1.0.0-new-deploy-v3',
    interactionGraceMs: 0,
    fetchVersionFn: async () => ({ version: remoteServerVersion }),
    reloadFn: () => {
      visReloadCount += 1;
    }
  });
  visUpdater.init();
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(visReloadCount, 0);

  remoteServerVersion = '1.0.0-new-deploy-v4';
  global.document.visibilityState = 'visible';
  for (const fn of docListeners.visibilitychange || []) {
    fn();
  }
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(visReloadCount, 1, 'Tab visibilitychange to visible must detect update and reload');
  visUpdater.destroy();
  console.log('✅ Tab visibilitychange update detection verified.');

  // 8. Verify localStorage preservation (cart & customer details intact after reload)
  assert.strictEqual(
    global.localStorage.getItem('rio_chicken_cart_v1'),
    rawCartBefore,
    'rio_chicken_cart_v1 must remain completely intact after reload'
  );
  assert.strictEqual(
    global.localStorage.getItem('rio_chicken_customer_v1'),
    rawCustomerBefore,
    'rio_chicken_customer_v1 must remain completely intact after reload'
  );

  const postReloadCart = new Domain.CartService(repo);
  const postReloadCustomer = waService.loadCustomerDetails();
  assert.strictEqual(postReloadCart.getTotalCount(), 2, 'Reloaded cart must preserve item count');
  assert.strictEqual(postReloadCustomer.name, 'Mohammed Sinas', 'Reloaded customer name must be preserved');
  assert.strictEqual(postReloadCustomer.phone, '0503839301', 'Reloaded customer phone must be preserved');
  assert.strictEqual(postReloadCustomer.address, 'Al Hamdaniyah, Jeddah', 'Reloaded customer address must be preserved');
  console.log('✅ Cart and customer localStorage persistence across reload verified.');

  // 9. Verify real disk version.json fetch via global.fetch and fresh mobile session simulation
  let lastFetchUrl = null;
  let lastFetchOptions = null;
  global.fetch = async (url, options) => {
    lastFetchUrl = url;
    lastFetchOptions = options;
    const cleanFile = url.split('?')[0];
    const diskContent = fs.readFileSync(path.join(projectRoot, cleanFile), 'utf8');
    return {
      ok: true,
      json: async () => JSON.parse(diskContent)
    };
  };

  let diskReloadTriggered = false;
  const diskUpdater = new Domain.VersionUpdateService({
    currentVersion: v2.version,
    interactionGraceMs: 0,
    reloadFn: () => {
      diskReloadTriggered = true;
    }
  });

  // Before new build: version.json on disk is still v2.version
  await diskUpdater.checkForUpdate();
  assert.ok(lastFetchUrl.startsWith('version.json?t='), 'Fetch URL must include cache-busting timestamp');
  assert.strictEqual(lastFetchOptions.cache, 'no-store', 'Fetch must use cache: no-store');
  assert.strictEqual(diskReloadTriggered, false, 'Should not reload before new deployment');

  // Simulate new deployment via npm run build
  execSync('node scripts/build.js', { cwd: projectRoot, stdio: 'pipe' });
  const v3 = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
  assert.notStrictEqual(v2.version, v3.version, 'Third build must produce new version in version.json');

  await diskUpdater.checkForUpdate();
  assert.strictEqual(diskReloadTriggered, true, 'Open browser tab must detect newly built version.json and reload');

  // Verify fresh mobile browser session loads latest index.html and bundle version
  const latestHtml = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
  assert.ok(
    latestHtml.includes(`href="assets/css/app.min.css?v=${v3.version}"`) &&
      latestHtml.includes(`src="src/app.min.js?v=${v3.version}"`),
    'Fresh mobile browser session must receive latest versioned CSS and JS URLs in index.html'
  );
  console.log(`✅ Live build-to-reload E2E and fresh mobile session verified (${v2.version} -> ${v3.version}).`);
}

runTests().catch((err) => {
  console.error('❌ Auto-update verification failed:', err);
  process.exit(1);
});
