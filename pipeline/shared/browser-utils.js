const puppeteer = require('puppeteer');

const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';
const HEADLESS_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

// Lance un navigateur visible (mode non-headless) configuré comme un utilisateur français.
// Utilisé par les scripts qui naviguent sur Pages Jaunes (step01-scraper-pagesjaunes.js, opt06-verify-naf.js).
async function launchVisibleBrowser() {
  const browser = await puppeteer.launch({
    headless: false,
    defaultViewport: null,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  const page = await browser.newPage();

  await page.setUserAgent(DEFAULT_USER_AGENT);
  await page.setExtraHTTPHeaders({
    'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8'
  });

  return { browser, page };
}

// Lance un navigateur headless allégé, pour les recherches web (opt04-find-website.js,
// opt05-find-email.js) où la performance prime sur le rendu visuel.
async function launchHeadlessBrowser() {
  return puppeteer.launch({
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-javascript',
      '--disable-plugins',
      '--disable-extensions',
      '--disable-images',
      '--disable-web-security',
      '--incognito'
    ]
  });
}

// Configure une page allégée : UA réaliste, timeout court, ressources non
// essentielles (images, CSS, polices, médias) bloquées pour accélérer le chargement.
// Utilisé avec launchHeadlessBrowser().
async function configureLightweightPage(page, timeoutMs) {
  await page.setUserAgent(HEADLESS_USER_AGENT);
  await page.setDefaultTimeout(timeoutMs);

  // Les sites visités sont des tiers inconnus (trouvés via recherche web) : on refuse
  // tout téléchargement déclenché par la page elle-même.
  const client = await page.target().createCDPSession();
  await client.send('Page.setDownloadBehavior', { behavior: 'deny' });

  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const resourceType = req.resourceType();
    if (['image', 'stylesheet', 'font', 'media'].includes(resourceType)) {
      req.abort();
    } else {
      req.continue();
    }
  });
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function randomDelay(min = 2000, max = 6000) {
  const delay = Math.floor(Math.random() * (max - min + 1)) + min;
  console.log(`Délai de ${delay}ms...`);
  await sleep(delay);
}

async function isPageBlocked(page) {
  const titleEl = await page.$('title');
  if (!titleEl) return false;
  return titleEl.evaluate(title => title.textContent.includes('403') || title.textContent.includes('Blocked'));
}

module.exports = {
  launchVisibleBrowser,
  launchHeadlessBrowser,
  configureLightweightPage,
  sleep,
  randomDelay,
  isPageBlocked,
  DEFAULT_USER_AGENT
};
