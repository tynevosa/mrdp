import { createServer } from 'http';
import { homedir } from 'os';
import { join } from 'path';
import { WebSocketServer } from 'ws';
import puppeteer from 'puppeteer';
import sharp from 'sharp';

const PORT = Number(process.env.PORT || 8888);
const HOST = process.env.HOST || '0.0.0.0';
const WIDTH = 800;
const HEIGHT = 800;
const TAB_HEIGHT = 32;
const URL_BAR_HEIGHT = 36;
const CHROME_HEIGHT = TAB_HEIGHT + URL_BAR_HEIGHT;
const NEW_TAB_BTN_W = 36;
const TAB_CLOSE_W = 18;
const CONTENT = { width: WIDTH, height: HEIGHT - CHROME_HEIGHT };
const START_URL = process.env.URL || 'about:blank';
const BLANK_URL = 'about:blank';
const HEADLESS = process.env.HEADLESS !== '0';
const USER_DATA_DIR = process.env.USER_DATA_DIR || join(homedir(), '.cache', 'serv-node-chrome-profile');
const USER_AGENT =
  process.env.USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let browser;
/** @type {{ id: number, page: import('puppeteer').Page, title: string, url: string }[]} */
let tabs = [];
let activeTabIndex = 0;
let nextTabId = 1;
/** In-flight adopt promises — prevents createTab/targetcreated race returning null. */
const adoptingPages = new WeakMap();
let page; // active tab page
let currentUrl = START_URL;
let urlDraft = START_URL;
let urlFocused = false;
let zone = { x: 0, y: 0, width: WIDTH, height: HEIGHT };
/** True while click/key/nav owns the page — stream skips frames instead of crashing CDP. */
let pageBusy = false;

async function withPageBusy(fn) {
  pageBusy = true;
  try {
    return await fn();
  } finally {
    pageBusy = false;
  }
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncateLabel(text, max = 22) {
  const s = String(text || '').trim() || 'New Tab';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function tabStripLayout() {
  const usable = Math.max(80, WIDTH - NEW_TAB_BTN_W - 8);
  const tabW = Math.max(72, Math.min(180, Math.floor(usable / Math.max(1, tabs.length))));
  return { tabW, usable };
}

function tabTitle(tab) {
  try {
    const host = new URL(tab.url || 'about:blank').hostname.replace(/^www\./, '');
    return truncateLabel(tab.title || host || 'New Tab');
  } catch {
    return truncateLabel(tab.title || 'New Tab');
  }
}

async function refreshTabMeta(tab) {
  if (!tab?.page || tab.page.isClosed()) return;
  try {
    tab.url = tab.page.url();
    tab.title = (await tab.page.title()) || tab.title || 'New Tab';
  } catch {
    /* page may be navigating */
  }
}

async function syncActiveFromPage() {
  if (!page || page.isClosed()) return;
  currentUrl = page.url();
  if (!urlFocused) urlDraft = currentUrl;
  const tab = tabs[activeTabIndex];
  if (tab) {
    tab.url = currentUrl;
    try {
      tab.title = (await page.title()) || tab.title;
    } catch {
      /* ignore */
    }
  }
}

function bindPageEvents(tab) {
  const p = tab.page;
  p.on('framenavigated', async (frame) => {
    if (frame !== p.mainFrame()) return;
    await refreshTabMeta(tab);
    if (tabs[activeTabIndex]?.id === tab.id) {
      currentUrl = tab.url;
      if (!urlFocused) urlDraft = currentUrl;
    }
  });
  p.on('popup', async (popup) => {
    if (!popup) return;
    await adoptPageAsTab(popup, { activate: true });
  });
}

async function setActiveTab(index) {
  if (index < 0 || index >= tabs.length) return;
  activeTabIndex = index;
  page = tabs[index].page;
  urlFocused = false;
  await refreshTabMeta(tabs[index]);
  currentUrl = tabs[index].url || page.url();
  urlDraft = currentUrl;
  try {
    await page.bringToFront();
  } catch {
    /* ignore */
  }
}

async function adoptPageAsTab(p, { activate = true, url } = {}) {
  if (!p || p.isClosed()) return null;

  const existing = tabs.find((t) => t.page === p);
  if (existing) {
    if (activate) {
      const idx = tabs.findIndex((t) => t.id === existing.id);
      if (idx >= 0) await setActiveTab(idx);
    }
    return existing;
  }

  // Another adopt is already running for this page (targetcreated vs createTab).
  const pending = adoptingPages.get(p);
  if (pending) {
    await pending;
    const tab = tabs.find((t) => t.page === p) || null;
    if (tab && activate) {
      const idx = tabs.findIndex((t) => t.id === tab.id);
      if (idx >= 0) await setActiveTab(idx);
    }
    return tab;
  }

  let resolveAdopt;
  const adoptPromise = new Promise((resolve) => {
    resolveAdopt = resolve;
  });
  adoptingPages.set(p, adoptPromise);

  try {
    // Re-check after claiming the lock.
    const raced = tabs.find((t) => t.page === p);
    if (raced) {
      if (activate) {
        const idx = tabs.findIndex((t) => t.id === raced.id);
        if (idx >= 0) await setActiveTab(idx);
      }
      return raced;
    }

    await p.setUserAgent(USER_AGENT);
    await p.setViewport(CONTENT);
    const tab = {
      id: nextTabId++,
      page: p,
      title: 'New Tab',
      url: url || (p.url() || 'about:blank'),
    };
    bindPageEvents(tab);
    tabs.push(tab);
    await refreshTabMeta(tab);
    if (activate) await setActiveTab(tabs.length - 1);
    return tab;
  } finally {
    resolveAdopt();
    adoptingPages.delete(p);
  }
}

async function createTab(url = BLANK_URL, { activate = true } = {}) {
  const p = await browser.newPage();
  let tab = await adoptPageAsTab(p, { activate, url });

  // If adopt raced and briefly returned null, resolve from tabs by page handle.
  if (!tab) {
    for (let i = 0; i < 10 && !tab; i += 1) {
      await new Promise((r) => setTimeout(r, 30));
      tab = tabs.find((t) => t.page === p) || null;
    }
  }
  if (!tab) {
    console.error('createTab: could not adopt page');
    try {
      if (!p.isClosed()) await p.close();
    } catch {
      /* ignore */
    }
    return null;
  }

  if (activate) {
    const idx = tabs.findIndex((t) => t.id === tab.id);
    if (idx >= 0) await setActiveTab(idx);
  }

  if (url && url !== BLANK_URL && !tab.page.isClosed()) {
    urlFocused = false;
    urlDraft = url;
    currentUrl = url;
    tab.url = url;
    try {
      await withPageBusy(async () => {
        await tab.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      });
    } catch (err) {
      console.error('createTab goto failed:', err.message);
    }
  }

  await refreshTabMeta(tab);
  if (activate) await syncActiveFromPage();
  return tab;
}

async function closeTabAt(index) {
  if (tabs.length <= 1 || index < 0 || index >= tabs.length) return;
  const [removed] = tabs.splice(index, 1);
  try {
    if (!removed.page.isClosed()) await removed.page.close();
  } catch {
    /* ignore */
  }
  const next = Math.min(index, tabs.length - 1);
  await setActiveTab(next);
}

async function handleChromeClick(x, y) {
  if (y < TAB_HEIGHT) {
    const { tabW } = tabStripLayout();
    const plusX = Math.min(WIDTH - NEW_TAB_BTN_W, tabs.length * tabW);
      if (x >= plusX && x < plusX + NEW_TAB_BTN_W) {
      await createTab(BLANK_URL);
      return true;
    }
    const idx = Math.floor(x / tabW);
    if (idx >= 0 && idx < tabs.length) {
      const localX = x - idx * tabW;
      // Close hit-target on the right edge of the tab
      if (localX > tabW - TAB_CLOSE_W - 4 && tabs.length > 1) {
        await closeTabAt(idx);
      } else {
        await setActiveTab(idx);
      }
      return true;
    }
    return true;
  }

  // URL bar area
  urlFocused = true;
  urlDraft = currentUrl;
  return true;
}

function displayUrl(url) {
  if (!url || url === BLANK_URL) return '';
  return url;
}

async function renderChromeBar() {
  await Promise.all(tabs.map((t) => refreshTabMeta(t)));
  const raw = urlFocused ? urlDraft : currentUrl;
  const display = escapeXml(displayUrl(raw));
  const border = urlFocused ? '#8ab4f8' : '#5f6368';
  const { tabW } = tabStripLayout();
  const plusX = Math.min(WIDTH - NEW_TAB_BTN_W, tabs.length * tabW);

  const tabRects = tabs
    .map((tab, i) => {
      const active = i === activeTabIndex;
      const x = i * tabW;
      const fill = active ? '#323639' : '#202124';
      const label = escapeXml(tabTitle(tab));
      const close = tabs.length > 1
        ? `<text x="${x + tabW - 12}" y="21" font-family="Segoe UI, Arial, sans-serif" font-size="12" fill="#9aa0a6" text-anchor="middle">×</text>`
        : '';
      return `
        <rect x="${x}" y="0" width="${tabW - 1}" height="${TAB_HEIGHT}" fill="${fill}"/>
        <text x="${x + 10}" y="21" font-family="Segoe UI, Arial, sans-serif" font-size="12" fill="#e8eaed">${label}</text>
        ${close}
      `;
    })
    .join('');

  const svg = `
    <svg width="${WIDTH}" height="${CHROME_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#202124"/>
      <rect x="0" y="0" width="${WIDTH}" height="${TAB_HEIGHT}" fill="#1a1b1d"/>
      ${tabRects}
      <rect x="${plusX}" y="4" width="28" height="24" rx="4" fill="#303134"/>
      <text x="${plusX + 14}" y="21" font-family="Segoe UI, Arial, sans-serif" font-size="16" fill="#e8eaed" text-anchor="middle">+</text>
      <rect x="12" y="${TAB_HEIGHT + 4}" width="${WIDTH - 24}" height="28" rx="14" fill="#303134" stroke="${border}" stroke-width="1.5"/>
      <text x="28" y="${TAB_HEIGHT + 23}" font-family="Segoe UI, Arial, sans-serif" font-size="13" fill="#e8eaed">${display}</text>
    </svg>
  `;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * Discord (and similar apps) clip avatars with SVG mask + foreignObject.
 * Headless Chromium often rasterizes those layers as solid black circles.
 * Strip masks and force a plain circular clip before capture.
 */
async function prepareAvatarsForScreenshot() {
  if (!page || page.isClosed() || pageBusy) return;
  try {
    await page.evaluate(async () => {
      const styleId = '__serv_node_avatar_fix';
      if (!document.getElementById(styleId)) {
        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = `
          foreignObject {
            mask: none !important;
            -webkit-mask: none !important;
          }
          foreignObject img,
          img[class*="avatar"],
          [class*="avatar"] img,
          [class*="Avatar"] img {
            border-radius: 50% !important;
            -webkit-mask-image: none !important;
            mask-image: none !important;
          }
        `;
        document.documentElement.appendChild(style);
      }

      for (const fo of document.querySelectorAll('foreignObject')) {
        fo.removeAttribute('mask');
        fo.style.mask = 'none';
        fo.style.webkitMask = 'none';
      }

      const imgs = [
        ...document.querySelectorAll(
          'foreignObject img, img[class*="avatar"], [class*="avatar"] img, [class*="Avatar"] img',
        ),
      ];
      await Promise.all(
        imgs.map(async (img) => {
          img.style.borderRadius = '50%';
          img.style.webkitMaskImage = 'none';
          img.style.maskImage = 'none';
          try {
            if (img.decode) await img.decode();
          } catch {
            /* ignore decode errors for broken assets */
          }
        }),
      );
    });
  } catch {
    /* navigation / destroyed context — skip avatar prep this frame */
  }
}

async function launchBrowser() {
  browser = await puppeteer.launch({
    headless: HEADLESS,
    userDataDir: USER_DATA_DIR,
    defaultViewport: CONTENT,
    args: [
      `--window-size=${CONTENT.width},${CONTENT.height}`,
      '--disable-dev-shm-usage',
      '--no-sandbox',
      '--force-color-profile=srgb',
      '--font-render-hinting=none',
      '--disable-font-subpixel-positioning',
    ],
  });

  // Drop Chromium's default blank page; we manage tabs ourselves.
  for (const p of await browser.pages()) {
    try {
      await p.close();
    } catch {
      /* ignore */
    }
  }

  browser.on('targetcreated', async (target) => {
    if (target.type() !== 'page') return;
    try {
      const p = await target.page();
      if (!p || p.isClosed()) return;
      // Skip if createTab already owns this page (or already listed).
      if (tabs.some((t) => t.page === p) || adoptingPages.has(p)) return;
      await adoptPageAsTab(p, { activate: true });
    } catch (err) {
      console.error('targetcreated tab adopt failed:', err.message);
    }
  });

  await createTab(START_URL, { activate: true });
  console.log(`Browser ready ${WIDTH}x${HEIGHT} (chrome ${CHROME_HEIGHT}px, tabs) -> ${currentUrl}`);
}

async function capturePagePng() {
  if (!page || page.isClosed()) {
    throw new Error('no active page');
  }
  if (pageBusy) {
    throw new Error('page busy');
  }
  await prepareAvatarsForScreenshot();
  return Buffer.from(await page.screenshot({ type: 'png', encoding: 'binary' }));
}

async function buildFrame() {
  const [chromePng, pagePng] = await Promise.all([
    renderChromeBar(),
    capturePagePng(),
  ]);

  return sharp({
    create: {
      width: WIDTH,
      height: HEIGHT,
      channels: 3,
      background: { r: 32, g: 33, b: 36 },
    },
  })
    .composite([
      { input: chromePng, top: 0, left: 0 },
      { input: pagePng, top: CHROME_HEIGHT, left: 0 },
    ])
    .png()
    .toBuffer();
}

async function screenshotBinary(shrink) {
  const { x, y, width: w, height: h } = zone;
  const clip = {
    left: Math.max(0, Math.min(WIDTH - 1, Math.round(x))),
    top: Math.max(0, Math.min(HEIGHT - 1, Math.round(y))),
    width: Math.max(1, Math.min(WIDTH - Math.round(x), Math.round(w))),
    height: Math.max(1, Math.min(HEIGHT - Math.round(y), Math.round(h))),
  };

  try {
    const full = await buildFrame();
    const cropped = await sharp(full).extract(clip).png().toBuffer();

    let rw;
    let rh;
    if (clip.width < clip.height) {
      rw = shrink;
      rh = Math.round((clip.height / clip.width) * shrink);
    } else {
      rw = Math.round((clip.width / clip.height) * shrink);
      rh = shrink;
    }

    // Flatten alpha so Discord/avatar hosts never composite the frame as black.
    return await sharp(cropped)
      .resize(rw, rh)
      .flatten({ background: { r: 32, g: 33, b: 36 } })
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer();
  } catch (err) {
    console.error('Screenshot failed:', err.message);
    return null;
  }
}

function toPagePoint(param) {
  return {
    x: Math.max(0, Math.min(CONTENT.width - 1, Number(param.x))),
    y: Math.max(0, Math.min(CONTENT.height - 1, Number(param.y) - CHROME_HEIGHT)),
  };
}

function resolveNavigateUrl(raw) {
  let target = String(raw || '').trim();
  if (!target || target === BLANK_URL) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) {
    target = target.includes('.') && !target.includes(' ')
      ? `https://${target}`
      : `https://www.google.com/search?q=${encodeURIComponent(target)}`;
  }
  return target;
}

async function navigateTo(raw) {
  const target = resolveNavigateUrl(raw);
  if (!target) return;
  urlFocused = false;
  urlDraft = target;
  await withPageBusy(async () => {
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await syncActiveFromPage();
  });
}

/** Open a new tab and navigate that tab to the URL (goto runs on the new page only). */
async function openTabAndGoto(raw) {
  console.log('tab-goto raw:', JSON.stringify(String(raw || '').slice(0, 200)));
  const target = resolveNavigateUrl(raw);
  console.log('tab-goto resolved:', target);

  // createTab navigates on the newly created page handle — avoids racing the old active page.
  const tab = await createTab(target || BLANK_URL, { activate: true });
  if (!tab?.page || tab.page.isClosed()) {
    console.error('tab-goto: failed to create/activate tab');
    return null;
  }

  const idx = tabs.findIndex((t) => t.id === tab.id);
  if (idx >= 0) await setActiveTab(idx);

  if (!target) {
    console.error('tab-goto: empty/invalid url from textbox');
  } else {
    console.log('tab-goto done:', tab.url || target);
  }
  return tab;
}

/** Always send a key to the page (never treated as URL-bar submit). */
async function pressPageKey(key) {
  if (!page || page.isClosed()) return;
  urlFocused = false;
  await withPageBusy(async () => {
    await page.keyboard.press(key);
  });
}

async function handleEvent(ws, data) {
  const event = data.event ?? null;
  const param = data.param ?? null;

  switch (event) {
    case 'init': {
      ws.shrink = param?.shrink ?? 32;
      if (param?.zone) {
        const [x, y, w, h] = param.zone.map(Number);
        zone = { x, y, width: w, height: h };
      }
      ws.send(JSON.stringify({
        event: 'init',
        param: [WIDTH, HEIGHT],
      }));
      await sendScreenshot(ws);
      // Auto-start streaming so the extension always receives frames.
      if (!ws.streamOn) {
        ws.streamOn = true;
        streamCapture(ws);
      }
      break;
    }
    case 'click': {
      if (Number(param.y) < CHROME_HEIGHT) {
        await handleChromeClick(Number(param.x), Number(param.y));
        await sendScreenshot(ws);
        break;
      }
      urlFocused = false;
      const p = toPagePoint(param);
      await withPageBusy(async () => {
        await page.mouse.click(p.x, p.y);
        await new Promise((r) => setTimeout(r, 150));
      });
      await sendScreenshot(ws);
      break;
    }
    case 'rclick': {
      if (Number(param.y) < CHROME_HEIGHT) break;
      const p = toPagePoint(param);
      await withPageBusy(async () => {
        await page.mouse.click(p.x, p.y, { button: 'right' });
      });
      break;
    }
    case 'write': {
      const text = String(param ?? '');
      if (urlFocused) {
        urlDraft = text;
        // Refresh chrome URL draft in the stream so the bar shows what will navigate.
        ws.previousScreenshot = null;
        await sendScreenshot(ws);
        break;
      }
      await withPageBusy(async () => {
        await page.keyboard.type(text, { delay: 50 });
      });
      break;
    }
    case 'write-decode': {
      // English letters only: c→a … z→x, a→y, b→z (same for A–Z).
      const raw = String(param ?? '');
      const text = raw.replace(/[A-Za-z]/g, (ch) => {
        const base = ch <= 'Z' ? 65 : 97;
        return String.fromCharCode(((ch.charCodeAt(0) - base - 2 + 26) % 26) + base);
      });
      if (urlFocused) {
        urlDraft = text;
        ws.previousScreenshot = null;
        await sendScreenshot(ws);
        break;
      }
      await withPageBusy(async () => {
        await page.keyboard.type(text, { delay: 50 });
      });
      break;
    }
    case 'close-tab': {
      await closeTabAt(activeTabIndex);
      ws.previousScreenshot = null;
      await sendScreenshot(ws);
      break;
    }
    case 'tab-goto': {
      // Always: new tab first, then navigate that tab only (not the previous one).
      try {
        await openTabAndGoto(String(param ?? ''));
      } catch (err) {
        console.error('tab-goto failed:', err.message);
      }
      ws.previousScreenshot = null;
      await sendScreenshot(ws);
      break;
    }
    // Ctrl+Shift+Enter: submit URL bar when focused, otherwise page Enter.
    case 'press': {
      const key = String(param ?? 'Enter');
      if (urlFocused && key === 'Enter') {
        await navigateTo(urlDraft);
        ws.previousScreenshot = null;
        await sendScreenshot(ws);
        break;
      }
      await pressPageKey(key);
      break;
    }
    case 'key': {
      if (urlFocused) {
        if (param === 'Enter') {
          await navigateTo(urlDraft);
          ws.previousScreenshot = null;
          await sendScreenshot(ws);
        } else if (param === 'Escape') {
          urlFocused = false;
          urlDraft = currentUrl;
        } else if (param === 'Backspace') {
          urlDraft = urlDraft.slice(0, -1);
        } else if (typeof param === 'string' && param.length === 1) {
          urlDraft += param;
        }
        break;
      }
      await pressPageKey(param);
      break;
    }
    case 'ctrl-key': {
      if (urlFocused) break;
      const key = String(param ?? '');
      const lower = key.toLowerCase();
      if (lower === 't') {
        await createTab(BLANK_URL);
        await sendScreenshot(ws);
        break;
      }
      if (lower === 'w') {
        await closeTabAt(activeTabIndex);
        await sendScreenshot(ws);
        break;
      }
      if (key === 'Tab') {
        await setActiveTab((activeTabIndex + 1) % tabs.length);
        await sendScreenshot(ws);
        break;
      }
      await page.keyboard.down('Control');
      try {
        await page.keyboard.press(key === 'Enter' ? 'Enter' : key);
      } finally {
        await page.keyboard.up('Control');
      }
      break;
    }
    case 'mouse': {
      if (Number(param.y) < CHROME_HEIGHT) break;
      const p = toPagePoint(param);
      await page.mouse.move(p.x, p.y);
      break;
    }
    case 'track': {
      const [x, y, w, h] = param.map(Number);
      zone = { x, y, width: w, height: h };
      break;
    }
    case 'scroll':
      await page.mouse.wheel({ deltaY: -param.y * 100 });
      await new Promise((r) => setTimeout(r, 200));
      await sendScreenshot(ws);
      break;
    case 'capture':
      await sendScreenshot(ws);
      break;
    case 'stream':
      // param === true/false forces state; otherwise toggle (legacy).
      if (typeof param === 'boolean') {
        ws.streamOn = param;
      } else {
        ws.streamOn = !ws.streamOn;
      }
      if (ws.streamOn) {
        streamCapture(ws);
      }
      break;
    case 'goto':
      await navigateTo(param);
      await sendScreenshot(ws);
      break;
    default:
      break;
  }
}

async function sendScreenshot(ws) {
  if (ws.readyState !== 1) return;
  // Skip while input/nav owns the page so Enter/goto can't kill the CDP session mid-frame.
  if (pageBusy) return;
  try {
    const imgBytes = await screenshotBinary(ws.shrink ?? 32);
    if (!imgBytes) return;
    if (ws.previousScreenshot && Buffer.compare(ws.previousScreenshot, imgBytes) === 0) {
      return;
    }
    ws.previousScreenshot = imgBytes;
    ws.send(imgBytes, { binary: true });
  } catch (err) {
    console.error('sendScreenshot error:', err.message);
  }
}

function streamCapture(ws) {
  if (!ws.streamOn || ws.readyState !== 1) return;
  // Only one capture loop tick at a time; always reschedule so Enter/nav can't stop the stream.
  if (ws.streamInFlight) {
    setTimeout(() => streamCapture(ws), 100);
    return;
  }
  ws.streamInFlight = true;
  sendScreenshot(ws)
    .catch((err) => console.error('streamCapture error:', err.message))
    .finally(() => {
      ws.streamInFlight = false;
      if (ws.streamOn && ws.readyState === 1) {
        setTimeout(() => streamCapture(ws), 100);
      }
    });
}

async function main() {
  await launchBrowser();

  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('serv-node websocket at /ws\n');
  });

  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    console.log('WebSocket opened');
    ws.shrink = 32;
    ws.streamOn = false;
    ws.previousScreenshot = null;

    ws.on('message', async (raw, isBinary) => {
      if (isBinary) return;
      try {
        const data = JSON.parse(raw.toString());
        await handleEvent(ws, data);
      } catch (err) {
        console.error('Message error:', err.message);
      }
    });

    ws.on('close', () => {
      ws.streamOn = false;
      console.log('WebSocket closed');
    });
  });

  server.listen(PORT, HOST, () => {
    console.log(`Starting WS on ${HOST}:${PORT}/ws ...`);
  });

  const shutdown = async () => {
    console.log('Shutting down...');
    for (const client of wss.clients) {
      client.streamOn = false;
      client.close();
    }
    await browser?.close();
    server.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
