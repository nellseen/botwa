const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function loadPlaywright() {
    try {
        return require('playwright');
    } catch (_) {
        const globalPath = '/usr/local/share/bun-global/node_modules/playwright';
        if (fs.existsSync(globalPath)) return require(globalPath);
        return null;
    }
}

function findChromiumExecutable() {
    const candidates = [];
    const msRoot = '/ms-playwright';
    if (fs.existsSync(msRoot)) {
        for (const entry of fs.readdirSync(msRoot)) {
            candidates.push(path.join(msRoot, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
            candidates.push(path.join(msRoot, entry, 'chrome-linux64', 'chrome'));
            candidates.push(path.join(msRoot, entry, 'chrome-linux', 'chrome'));
        }
    }
    return candidates.find(p => fs.existsSync(p)) || undefined;
}

async function waitForServer(url, timeoutMs = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`${url}/api/status`);
            if (res.ok) return;
        } catch (_) {}
        await new Promise(r => setTimeout(r, 200));
    }
    throw new Error(`Server did not respond on ${url} within ${timeoutMs}ms`);
}

describe('E2E Playwright Browser Test: Real Click Flows (Mobile & Desktop)', () => {
    const pw = loadPlaywright();
    const testPort = 3089;
    const baseUrl = `http://127.0.0.1:${testPort}`;
    const rootDir = path.join(__dirname, '../..');
    const sessionsDir = path.join(rootDir, 'data', 'sessions');
    const metaPath = path.join(sessionsDir, 'metadata.json');
    const metaBakPath = path.join(sessionsDir, 'metadata.json.bak');
    const authPath = path.join(sessionsDir, '.admin-auth.json');
    const reportPath = path.join(rootDir, 'reports', 'playwright-e2e-report.json');

    let serverProc = null;
    let browser = null;
    let originalMeta = null;
    let originalMetaBak = null;
    let originalAuth = null;
    const isRealAuthMode = process.env.NODE_ENV !== 'test';
    const captureScreenshots = process.env.PW_SCREENSHOTS === '1';

    before(async () => {
        if (!pw) return;
        if (fs.existsSync(metaPath)) originalMeta = fs.readFileSync(metaPath);
        if (fs.existsSync(metaBakPath)) originalMetaBak = fs.readFileSync(metaBakPath);
        if (fs.existsSync(authPath)) originalAuth = fs.readFileSync(authPath);

        if (isRealAuthMode && fs.existsSync(authPath)) {
            fs.unlinkSync(authPath);
        }

        serverProc = spawn(process.execPath, ['index.js'], {
            cwd: rootDir,
            env: {
                ...process.env,
                PORT: String(testPort)
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });

        await waitForServer(baseUrl);

        browser = await pw.chromium.launch({
            headless: true,
            executablePath: findChromiumExecutable()
        });
    });

    after(async () => {
        if (browser) {
            await browser.close();
            browser = null;
        }
        if (serverProc) {
            serverProc.kill('SIGTERM');
            await new Promise(resolve => {
                const timer = setTimeout(() => {
                    try { serverProc.kill('SIGKILL'); } catch (_) {}
                    resolve();
                }, 2500);
                serverProc.once('exit', () => {
                    clearTimeout(timer);
                    resolve();
                });
            });
            serverProc = null;
        }

        // Restore original session metadata and clean test artifacts
        if (originalMeta !== null) fs.writeFileSync(metaPath, originalMeta);
        if (originalMetaBak !== null) fs.writeFileSync(metaBakPath, originalMetaBak);
        if (originalAuth !== null) {
            fs.writeFileSync(authPath, originalAuth);
        } else if (fs.existsSync(authPath)) {
            fs.unlinkSync(authPath);
        }
        const webDir = path.join(sessionsDir, 'web_dashboard');
        if (fs.existsSync(webDir)) fs.rmSync(webDir, { recursive: true, force: true });
    });

    it('Mobile 390x844: clicks hero, KPI sheets, 30-slot grid, charts, dual login tabs, dock nav', async (t) => {
        if (!pw) return t.skip('Playwright not installed in this environment');

        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
        page.on('console', msg => {
            if (msg.type() === 'error') {
                const txt = msg.text();
                if (!txt.includes('fonts.googleapis') && !txt.includes('fonts.gstatic')) {
                    errors.push(`console.error: ${txt}`);
                }
            }
        });

        await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#hero-title-word');
        await page.waitForTimeout(350);

        // Verify zero horizontal overflow on mobile
        const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        assert.strictEqual(mobileOverflow, false, 'Mobile viewport must not overflow horizontally');

        if (captureScreenshots) {
            await page.screenshot({ path: '/tmp/pw-mobile-home.png', fullPage: false });
            await page.screenshot({ path: '/tmp/pw-mobile-full.png', fullPage: true });
        }

        // Click 1: Commands KPI Card -> opens frosted bottom sheet with bar chart
        await page.click('.kpi-card[data-sheet="commands"]');
        await page.waitForSelector('#detail-sheet.is-open');
        await page.waitForSelector('#sheet-bar-chart .sheet-bar-col');
        if (captureScreenshots) {
            await page.waitForTimeout(350);
            await page.screenshot({ path: '/tmp/pw-mobile-sheet-bars.png', fullPage: false });
        }
        await page.click('#btn-close-sheet');
        await page.waitForFunction(() => !document.getElementById('detail-sheet').classList.contains('is-open'));

        // Click 2: Memory KPI Card -> opens frosted bottom sheet with spline chart
        await page.click('.kpi-card[data-sheet="memory"]');
        await page.waitForSelector('#detail-sheet.is-open');
        await page.waitForSelector('#sheet-spline-svg path');
        if (captureScreenshots) {
            await page.waitForTimeout(350);
            await page.screenshot({ path: '/tmp/pw-mobile-sheet-spline.png', fullPage: false });
        }
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.getElementById('detail-sheet').classList.contains('is-open'));

        // Click 3: Sessions KPI Card & 30-slot matrix -> closes via backdrop click
        await page.click('.kpi-card[data-sheet="sessions"]');
        await page.waitForSelector('#detail-sheet.is-open');
        await page.waitForSelector('#sheet-session-bars');
        await page.mouse.click(195, 40);
        await page.waitForFunction(() => !document.getElementById('detail-sheet').classList.contains('is-open'));

        await page.click('button[data-sheet="slots"]');
        await page.waitForSelector('#detail-sheet.is-open');
        await page.click('#btn-close-sheet');
        await page.waitForFunction(() => !document.getElementById('detail-sheet').classList.contains('is-open'));

        // Click 4: Dual login path switch (Telegram -> Web)
        await page.click('#tab-path-telegram');
        const tgVisible = await page.isVisible('#panel-path-telegram');
        const webHidden = await page.isHidden('#panel-path-web');
        assert.strictEqual(tgVisible, true, 'Telegram login panel should be visible after clicking tab');
        assert.strictEqual(webHidden, true, 'Web login panel should be hidden when Telegram tab active');

        const tgHref = await page.getAttribute('#hero-main-cta-btn', 'href');
        assert.strictEqual(tgHref, 'https://t.me/walogin1_bot');

        await page.click('#tab-path-web');
        assert.strictEqual(await page.isVisible('#panel-path-web'), true);

        // Click 5: Hero primary white CTA -> focuses Web Dashboard connect section
        await page.click('#btn-hero-web-login');
        assert.strictEqual(await page.isVisible('#panel-path-web'), true);

        // Click 6: Bottom dock navigation (Plugins -> Sessions -> Connect -> Overview)
        await page.click('.dock-btn[data-nav="plugins"]');
        assert.strictEqual(await page.isVisible('#view-plugins'), true);
        const pluginCount = await page.locator('#plugins-list-container .plugin-item').count();
        assert.ok(pluginCount >= 13, `Expected at least 13 plugin rows, got ${pluginCount}`);
        if (captureScreenshots) {
            await page.waitForTimeout(200);
            await page.screenshot({ path: '/tmp/pw-mobile-plugins.png', fullPage: false });
        }

        await page.click('.dock-btn[data-nav="sessions"]');
        assert.strictEqual(await page.isVisible('#view-overview'), true);

        await page.click('.dock-btn[data-nav="overview"]');
        await page.click('#btn-refresh-dashboard');
        await page.waitForSelector('#toast.is-visible');

        assert.deepStrictEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`);
        await context.close();
    });

    it('Desktop 1440x900: real click workflow for auth gate, phone validation, session create, delete confirm/cancel', async (t) => {
        if (!pw) return t.skip('Playwright not installed in this environment');

        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));

        await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#hero-title-word');
        await page.waitForTimeout(350);

        const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        assert.strictEqual(desktopOverflow, false, 'Desktop viewport must not overflow horizontally');

        if (captureScreenshots) {
            await page.screenshot({ path: '/tmp/pw-desktop-home.png', fullPage: false });
        }

        // Top nav clicks
        await page.click('.top-nav-link[data-nav="plugins"]');
        assert.strictEqual(await page.isVisible('#view-plugins'), true);
        await page.click('.top-nav-link[data-nav="overview"]');
        assert.strictEqual(await page.isVisible('#view-overview'), true);

        if (isRealAuthMode) {
            // Test real first-run setup -> lock -> wrong password -> correct login
            await page.waitForSelector('#form-auth-setup');
            await page.fill('#input-auth-setup-password', 'short');
            await page.evaluate(() => {
                document.getElementById('form-auth-setup').noValidate = true;
            });
            await page.click('#form-auth-setup button[type="submit"]');
            await page.waitForSelector('#auth-gate-feedback.is-error');

            await page.fill('#input-auth-setup-password', 'NellsTestPass123');
            await page.click('#form-auth-setup button[type="submit"]');
            await page.waitForSelector('#btn-auth-logout');

            // Lock session via button click
            await page.click('#btn-auth-logout');
            await page.waitForSelector('#form-auth-login');

            // Wrong password rejection
            await page.fill('#input-auth-secret', 'WrongPassword99');
            await page.click('#form-auth-login button[type="submit"]');
            await page.waitForSelector('#auth-gate-feedback.is-error');

            // Valid password login
            await page.fill('#input-auth-secret', 'NellsTestPass123');
            await page.click('#form-auth-login button[type="submit"]');
            await page.waitForSelector('#btn-auth-logout');
        }

        // Validate short phone rejection
        await page.fill('#input-phone-number', '12345');
        await page.click('#btn-create-session');
        await page.waitForSelector('#create-feedback.is-error');

        // Create session via real form fill + click
        const testPhone = '628771234567';
        await page.fill('#input-phone-number', testPhone);
        await page.click('#btn-create-session');
        await page.waitForSelector('.session-item', { timeout: 15000 });
        const rowText = await page.locator('.session-item').first().textContent();
        assert.ok(rowText.includes(testPhone), 'Created phone number must appear in session list');

        if (captureScreenshots) {
            await page.waitForTimeout(250);
            await page.screenshot({ path: '/tmp/pw-desktop-session-created.png', fullPage: false });
        }

        // Inline delete confirm flow: click Hapus -> click Batal -> still exists -> click Hapus -> click Ya, Hapus -> removed
        await page.click('.session-item button[data-ask-delete]');
        await page.waitForSelector('.confirm-bar');
        await page.click('.confirm-bar button[data-cancel-delete]');
        assert.strictEqual(await page.locator('.session-item').count(), 1, 'Cancel must preserve session row');

        await page.click('.session-item button[data-ask-delete]');
        await page.waitForSelector('.confirm-bar');
        await page.click('.confirm-bar button[data-confirm-delete]');
        await page.waitForFunction(() => document.querySelectorAll('.session-item').length === 0, { timeout: 8000 });

        assert.deepStrictEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`);

        const reportDir = path.dirname(reportPath);
        if (!fs.existsSync(reportDir)) fs.mkdirSync(reportDir, { recursive: true });
        fs.writeFileSync(reportPath, JSON.stringify({
            test: 'Playwright Real-Click E2E Verification',
            timestamp: new Date().toISOString(),
            status: 'PASSED',
            realAuthTested: isRealAuthMode,
            viewports: ['390x844', '1440x900']
        }, null, 2));

        await context.close();
    });
});
