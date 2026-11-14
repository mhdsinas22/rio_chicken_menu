/**
 * Production Asset Bundler, Minifier, and Version Generator
 * Combines modular CSS and JS into single bundles, generates version.json with a
 * unique version identifier, and stamps cache-busting asset URLs in index.html.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const rootDir = path.resolve(__dirname, '..');

// 1. Bundle CSS
const cssFiles = [
  'assets/css/variables.css',
  'assets/css/base.css',
  'assets/css/layout.css',
  'assets/css/components.css'
];

console.log('📦 Bundling CSS...');
const rawCss = cssFiles.map((f) => fs.readFileSync(path.join(rootDir, f), 'utf8')).join('\n');
const minCss = rawCss
  .replace(/\/\*[\s\S]*?\*\//g, '')       // Strip comments
  .replace(/\s+/g, ' ')                   // Normalize whitespace
  .replace(/\s*([\{\}:;,>~+])\s*/g, '$1') // Collapse around delimiters
  .replace(/;}/g, '}')                    // Remove trailing semicolons
  .trim();

const targetCss = path.join(rootDir, 'assets/css/app.min.css');
fs.writeFileSync(targetCss, minCss, 'utf8');
console.log(`✅ Generated ${targetCss} (${(minCss.length / 1024).toFixed(1)} KB)`);

// 2. Bundle JS in Dependency Order
const jsFiles = [
  'src/domain/entities/MenuItem.js',
  'src/domain/services/CurrencyFormatter.js',
  'src/domain/services/I18nService.js',
  'src/domain/services/CartService.js',
  'src/domain/services/WhatsAppOrderService.js',
  'src/domain/services/VersionUpdateService.js',
  'src/data/datasource/menuData.js',
  'src/data/repositories/MenuRepository.js',
  'src/application/usecases/FilterMenuItemsUseCase.js',
  'src/presentation/components/ProductCard.js',
  'src/presentation/controllers/MenuController.js',
  'src/presentation/controllers/ModalController.js',
  'src/presentation/controllers/OrderController.js',
  'src/main.js'
];

console.log('📦 Bundling JS in dependency order...');
const rawJsBody = jsFiles
  .map((f) => `/* --- ${f} --- */\n` + fs.readFileSync(path.join(rootDir, f), 'utf8'))
  .join('\n;\n');

// 3. Generate Unique Build Version & version.json
const pkgPath = path.join(rootDir, 'package.json');
const pkg = fs.existsSync(pkgPath)
  ? JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  : { version: '1.0.0' };

const contentHash = crypto
  .createHash('sha256')
  .update(minCss)
  .update(rawJsBody)
  .digest('hex')
  .slice(0, 8);

const uniqueNonce = crypto.randomBytes(3).toString('hex');
const buildVersion = `${pkg.version || '1.0.0'}-${Date.now()}-${contentHash}-${uniqueNonce}`;
const builtAt = new Date().toISOString();

const versionPayload = {
  version: buildVersion,
  builtAt
};

const targetVersionJson = path.join(rootDir, 'version.json');
fs.writeFileSync(targetVersionJson, JSON.stringify(versionPayload, null, 2) + '\n', 'utf8');
console.log(`✅ Generated ${targetVersionJson} (version: ${buildVersion})`);

// 4. Write src/app.min.js with embedded BUILD_VERSION
const versionHeader =
  `/* Build Version: ${buildVersion} (${builtAt}) */\n` +
  `(function (root) {\n` +
  `  root.RioMenu = root.RioMenu || {};\n` +
  `  root.RioMenu.BUILD_VERSION = ${JSON.stringify(buildVersion)};\n` +
  `})(typeof window !== 'undefined' ? window : globalThis);\n;\n`;

const finalJs = versionHeader + rawJsBody;
const targetJs = path.join(rootDir, 'src/app.min.js');
fs.writeFileSync(targetJs, finalJs, 'utf8');
console.log(`✅ Generated ${targetJs} (${(finalJs.length / 1024).toFixed(1)} KB)`);

// 5. Update index.html with versioned asset URLs for cache-busting on reload / fresh load
const indexHtmlPath = path.join(rootDir, 'index.html');
if (fs.existsSync(indexHtmlPath)) {
  let html = fs.readFileSync(indexHtmlPath, 'utf8');
  html = html.replace(
    /href="assets\/css\/app\.min\.css(?:\?v=[^"]*)?"/,
    `href="assets/css/app.min.css?v=${buildVersion}"`
  );
  html = html.replace(
    /src="src\/app\.min\.js(?:\?v=[^"]*)?"/,
    `src="src/app.min.js?v=${buildVersion}"`
  );
  fs.writeFileSync(indexHtmlPath, html, 'utf8');
  console.log(`✅ Updated ${indexHtmlPath} with versioned bundle URLs (?v=${buildVersion})`);
}
