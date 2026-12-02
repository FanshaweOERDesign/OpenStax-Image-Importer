import { timingSafeEqual } from 'crypto';
import { access } from 'fs/promises';
import path from 'path';
import puppeteer from 'puppeteer';

const HEALTH_TIMEOUT_MS = 9000;

async function checkBrowser(signal) {
  let browser;
  const killBrowser = () => browser?.process()?.kill();
  signal.addEventListener('abort', killBrowser, { once: true });

  try {
    browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
      timeout: 5000,
      protocolTimeout: 5000,
      waitForInitialPage: false,
    });
    if (signal.aborted) {
      killBrowser();
      throw new Error('Health check timed out');
    }
    await browser.newPage();
  } catch {
    throw new Error('Browser check failed');
  } finally {
    if (browser) {
      try {
        await browser.close();
      } finally {
        signal.removeEventListener('abort', killBrowser);
      }
    } else {
      signal.removeEventListener('abort', killBrowser);
    }
  }
}

export async function checkDependencies(publicDir, signal) {
  const checkAssets = Promise.all([
    access(path.join(publicDir, 'index.html')),
    access(path.join(publicDir, 'purify.min.js')),
  ]).catch(() => {
    throw new Error('Application asset check failed');
  });
  const results = await Promise.allSettled([checkAssets, checkBrowser(signal)]);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}

export function createHealthHandler(publicDir, {
  check = checkDependencies,
  timeoutMs = HEALTH_TIMEOUT_MS,
} = {}) {
  let inFlight;

  function runCheck() {
    if (inFlight) return inFlight;

    const controller = new AbortController();
    let timer;
    const work = Promise.resolve().then(() => check(publicDir, controller.signal));
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Health check timed out'));
      }, timeoutMs);
    });

    inFlight = Promise.race([work, timeout]);
    // Keep timed-out work from spawning more browsers until it has actually settled.
    work.then(
      () => { clearTimeout(timer); inFlight = undefined; },
      () => { clearTimeout(timer); inFlight = undefined; },
    );
    return inFlight;
  }

  return async (req, res) => {
    const requestId = req.get('x-request-id') || '';
    const secret = process.env.TARGET_HEALTH_SECRET;
    const supplied = req.get('x-health-secret') || '';
    res.set('Cache-Control', 'no-store');

    let status;
    let reason;
    if (!secret) {
      status = 503;
      reason = 'Health secret is not configured';
    } else {
      const expectedBytes = Buffer.from(secret);
      const suppliedBytes = Buffer.from(supplied);
      if (expectedBytes.length !== suppliedBytes.length ||
          !timingSafeEqual(expectedBytes, suppliedBytes)) {
        status = 401;
        reason = 'Unauthorized health check';
      } else {
        try {
          await runCheck();
          status = 200;
          reason = 'Health check passed';
        } catch (error) {
          status = 503;
          reason = error.message === 'Application asset check failed' ||
            error.message === 'Browser check failed' ||
            error.message === 'Health check timed out'
            ? error.message : 'Health check failed';
        }
      }
    }

    console.log(JSON.stringify({ event: 'health_check', requestId, status, reason }));
    res.status(status).json({ ok: status === 200 });
  };
}
