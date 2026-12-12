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
const CHROME_HEIGHT = 48;
const CONTENT = { width: WIDTH, height: HEIGHT - CHROME_HEIGHT };
const START_URL = process.env.URL || 'https://www.google.com';
const HEADLESS = process.env.HEADLESS !== '0';
const USER_DATA_DIR = process.env.USER_DATA_DIR || join(homedir(), '.cache', 'serv-node-chrome-profile');
const USER_AGENT =
  process.env.USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let browser;
let page;
let currentUrl = START_URL;
let urlDraft = START_URL;
let urlFocused = false;
let zone = { x: 0, y: 0, width: WIDTH, height: HEIGHT };

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function renderChromeBar() {
  const display = escapeXml(urlFocused ? urlDraft : currentUrl);
  const border = urlFocused ? '#8ab4f8' : '#5f6368';
  const svg = `
    <svg width="${WIDTH}" height="${CHROME_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#202124"/>
      <rect x="12" y="10" width="${WIDTH - 24}" height="28" rx="14" fill="#303134" stroke="${border}" stroke-width="1.5"/>
      <text x="28" y="29" font-family="Segoe UI, Arial, sans-serif" font-size="13" fill="#e8eaed">${display}</text>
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

  page = await browser.newPage();
  await page.setUserAgent(USER_AGENT);
  await page.setViewport(CONTENT);
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      currentUrl = page.url();
      if (!urlFocused) urlDraft = currentUrl;
    }
  });

  await page.goto(START_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  currentUrl = page.url();
  urlDraft = currentUrl;
  console.log(`Browser ready ${WIDTH}x${HEIGHT} (chrome ${CHROME_HEIGHT}px) -> ${currentUrl}`);
}

async function capturePagePng() {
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

async function navigateTo(raw) {
  let target = String(raw || '').trim();
  if (!target) return;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) {
    target = target.includes('.') && !target.includes(' ')
      ? `https://${target}`
      : `https://www.google.com/search?q=${encodeURIComponent(target)}`;
  }
  urlFocused = false;
  urlDraft = target;
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });
  currentUrl = page.url();
  urlDraft = currentUrl;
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
        urlFocused = true;
        urlDraft = currentUrl;
        await sendScreenshot(ws);
        break;
      }
      urlFocused = false;
      const p = toPagePoint(param);
      await page.mouse.click(p.x, p.y);
      await new Promise((r) => setTimeout(r, 150));
      await sendScreenshot(ws);
      break;
    }
    case 'rclick': {
      if (Number(param.y) < CHROME_HEIGHT) break;
      const p = toPagePoint(param);
      await page.mouse.click(p.x, p.y, { button: 'right' });
      break;
    }
    case 'write': {
      const text = String(param ?? '');
      if (urlFocused) {
        urlDraft = text;
        break;
      }
      await page.keyboard.type(text, { delay: 50 });
      break;
    }
    case 'key': {
      if (urlFocused) {
        if (param === 'Enter') {
          await navigateTo(urlDraft);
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
      await page.keyboard.press(param);
      break;
    }
    case 'ctrl-key': {
      if (urlFocused) break;
      const key = param === 'Enter' ? 'Enter' : String(param ?? '');
      await page.keyboard.down('Control');
      try {
        await page.keyboard.press(key);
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
  const imgBytes = await screenshotBinary(ws.shrink ?? 32);
  if (!imgBytes) return;
  if (ws.previousScreenshot && Buffer.compare(ws.previousScreenshot, imgBytes) === 0) {
    return;
  }
  ws.previousScreenshot = imgBytes;
  ws.send(imgBytes, { binary: true });
}

function streamCapture(ws) {
  if (!ws.streamOn || ws.readyState !== 1) return;
  sendScreenshot(ws).finally(() => {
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
