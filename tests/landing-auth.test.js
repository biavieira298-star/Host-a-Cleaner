const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');

function extract(start, end) {
    const first = app.indexOf(start);
    const last = app.indexOf(end, first);
    assert.ok(first >= 0 && last > first);
    return app.slice(first, last);
}

function setup({ session = null, invite = null, registration = false, hash = '', search = '' } = {}) {
    const calls = [];
    let listener;
    const context = {
        URLSearchParams, currentLang: 'pt', selectedDate: '2026-01-01',
        currentUser: null, pendingTeamInviteToken: invite, registrationRequested: registration,
        document: { getElementById: () => ({ value: '' }) },
        window: { location: { hash, search } },
        changeLanguage() {}, getLocalDateString: () => '2026-01-01',
        setCurrentUser: user => { context.currentUser = user; },
        showTeamInviteSignup: () => calls.push('invite'),
        showLoginScreen: () => calls.push('login'),
        showLandingScreen: () => calls.push('landing'),
        setAuthMode: mode => calls.push(mode),
        initializeAuthenticatedApp: async () => calls.push('app'),
        updateOfflineIndicator: async () => {},
        supabaseClient: { auth: {
            getSession: async () => ({ data: { session } }),
            onAuthStateChange: callback => { listener = callback; }
        } }
    };
    vm.createContext(context);
    vm.runInContext(extract('async function initApp()', 'async function initializeAuthenticatedApp()'), context);
    return { context, calls, emit: (...args) => listener(...args) };
}

test('anonymous visitors see the landing page and initial auth events do not change it', async () => {
    const env = setup();
    await env.context.initApp();
    assert.deepEqual(env.calls, ['landing']);
    await env.emit('INITIAL_SESSION', null);
    assert.deepEqual(env.calls, ['landing']);
});

test('existing sessions, invites and explicit auth links retain their routes', async () => {
    for (const [options, expected] of [
        [{ session: { user: { id: 'user' } } }, ['app']],
        [{ invite: 'token' }, ['invite']],
        [{ registration: true }, ['login', 'signup']],
        [{ hash: '#login' }, ['login', 'login']],
        [{ search: '?status=success&session_id=cs_test_123' }, ['login', 'login']]
    ]) {
        const env = setup(options);
        await env.context.initApp();
        await env.emit('INITIAL_SESSION', options.session || null);
        assert.deepEqual(env.calls, expected);
    }
});

test('sign-in opens the app and sign-out returns to the landing page', async () => {
    const env = setup();
    await env.context.initApp();
    await env.emit('SIGNED_IN', { user: { id: 'user' } });
    await env.emit('SIGNED_OUT', null);
    assert.deepEqual(env.calls, ['landing', 'app', 'landing']);
});

test('landing actions open the existing auth form in the requested mode', () => {
    const hidden = new Set(['landing-page']);
    const focused = [];
    const elements = {};
    for (const id of ['landing-page', 'team-invite-signup', 'section-login', 'app-layout', 'auth-name', 'auth-email']) {
        elements[id] = {
            classList: {
                add: () => hidden.add(id),
                remove: () => hidden.delete(id)
            },
            focus: () => focused.push(id)
        };
    }
    const modes = [];
    const context = {
        document: { getElementById: id => elements[id] },
        window: { scrollTo() {} }, setAuthMode: mode => modes.push(mode)
    };
    vm.createContext(context);
    vm.runInContext(extract('function showLandingScreen()', 'function showAppLayout()'), context);
    context.openLandingAuth('signup');
    assert.equal(hidden.has('landing-page'), true);
    assert.equal(hidden.has('section-login'), false);
    assert.equal(focused.at(-1), 'auth-name');
    context.showLandingScreen();
    assert.equal(hidden.has('landing-page'), false);
    assert.equal(hidden.has('section-login'), true);
    context.openLandingAuth('login');
    assert.deepEqual(modes, ['signup', 'login']);
    assert.equal(focused.at(-1), 'auth-email');
});

test('landing and subscription cards show the requested prices and limits', () => {
    const articles = html.match(/<article\b[\s\S]*?<\/article>/g);
    for (const [plan, label, price, propertyKey, teamKey] of [
        ['gratuito', 'Gratuito', '0€', 'landing_free_properties', 'landing_free_cleaners'],
        ['starter', 'Starter', '9,99€', 'landing_starter_properties', 'landing_starter_cleaners'],
        ['pro', 'Pro', '19,99€', 'landing_pro_properties', 'landing_unlimited_cleaners'],
        ['business', 'Business', '49,99€', 'landing_business_properties', 'landing_unlimited_cleaners']
    ]) {
        const accountCard = articles.find(card => card.includes(`data-subscription-plan="${plan}"`));
        const landingCard = articles.find(card => card.includes('landing-price-card') && card.includes(`>${label}</h3>`));
        assert.ok(accountCard && landingCard, `Missing ${label} card`);
        const accountPrice = accountCard.match(/text-3xl[^>]*>([^<]+)/)[1].trim();
        const landingPrice = landingCard.match(/class="landing-price">([^<]+)/)[1].trim();
        assert.equal(accountPrice, price);
        assert.equal(landingPrice, price);
        for (const card of [accountCard, landingCard]) {
            assert.match(card, new RegExp(`data-i18n="${propertyKey}"`));
            assert.match(card, new RegExp(`data-i18n="${teamKey}"`));
            assert.doesNotMatch(card, /desconto|\/ano|suporte prioritário|relatórios financeiros|pdf\/csv|co-host/i);
        }
    }
    assert.match(app, /landing_business_properties: "Imóveis ilimitados"/);
    assert.match(app, /landing_business_properties: "Unlimited properties"/);
    assert.match(app, /landing_unlimited_cleaners: "Equipa ilimitada"/);
    assert.match(app, /landing_unlimited_cleaners: "Unlimited team"/);
    assert.match(app, /landing_free_description: "Para começar com uma casa e testar o básico\."/);
    assert.match(app, /landing_free_description: "To get started with one property and test the basics\."/);
});

test('landing header and hero use the new logo and emphasize only the tool description in both languages', () => {
    const brand = html.match(/<a class="landing-brand"[^>]*>[\s\S]*?<\/a>/)[0];
    assert.match(brand, /<img[^>]*src="images\/logo-header\.png"[^>]*alt="Host a Cleaner"/);
    assert.doesNotMatch(brand, /<span/);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'images', 'logo-header.png')));
    assert.ok(sw.includes("'./images/logo-header.png'"));

    const pt = 'A gestão que o hóspede não vê. Não é um sistema de reservas nem de comunicação com hóspedes, <strong class="landing-hero-highlight">é a ferramenta simples para coordenar equipas de limpeza, horas e finanças entre check-outs e check-ins</strong>';
    const en = 'The work guests never see. It’s not a booking or guest messaging system, <strong class="landing-hero-highlight">it’s the simple tool for coordinating cleaning teams, hours, and finances between check-outs and check-ins</strong>';
    assert.ok(html.includes(`<h1 data-i18n="landing_hero_title">${pt}</h1>`));
    for (const translation of [pt, en]) {
        assert.ok(app.includes(`landing_hero_title: ${JSON.stringify(translation)}`));
        assert.doesNotMatch(translation, /—/);
    }
});

test('brand palette gives primary actions and active navigation AA contrast', () => {
    const paletteScript = html.match(/function applyBrandPalette\(\) \{[\s\S]*?\n        \}/)[0];
    const context = { tailwind: {} };
    vm.runInNewContext(`${paletteScript}; applyBrandPalette();`, context);
    const { teal, emerald } = context.tailwind.config.theme.extend.colors;
    const luminance = hex => {
        const channels = hex.slice(1).match(/../g).map(channel => {
            const value = parseInt(channel, 16) / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const contrast = (foreground, background) => {
        const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
        return (values[0] + 0.05) / (values[1] + 0.05);
    };
    assert.equal(teal[600], '#3e7e14');
    assert.equal(teal[700], '#2e5e10');
    assert.equal(emerald[600], teal[600]);
    assert.ok(contrast('#ffffff', teal[600]) >= 4.5);
    assert.ok(contrast('#ffffff', teal[700]) >= 4.5);
    assert.ok(contrast('#2e4a18', '#ebf3e6') >= 4.5);
    assert.ok(contrast('#1f2a22', '#f6f8f5') >= 4.5);
});

test('service worker installs with existing app shell files and page icons', async () => {
    const root = path.join(__dirname, '..');
    let install;
    let installation;
    let skippedWaiting = false;
    const cachedAssets = new Set();
    const cache = {
        addAll: async assets => {
            for (const asset of assets) {
                assert.ok(fs.existsSync(path.join(root, asset)), `Missing cached asset: ${asset}`);
                cachedAssets.add(asset);
            }
        },
        put: async () => {}
    };
    const context = {
        self: {
            addEventListener: (type, handler) => { if (type === 'install') install = handler; },
            skipWaiting: () => { skippedWaiting = true; }
        },
        caches: { open: async () => cache },
        fetch: async () => ({}),
        console
    };
    vm.runInNewContext(sw, context);
    install({ waitUntil: promise => { installation = promise; } });
    await installation;
    assert.equal(skippedWaiting, true);

    const successHtml = fs.readFileSync(path.join(root, 'status-success.html'), 'utf8');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest.icons.map(icon => icon.sizes).sort(), ['192x192', '512x512']);
    for (const icon of manifest.icons) {
        assert.ok(cachedAssets.has(`./${icon.src}`), `Icon not cached: ${icon.src}`);
        const image = fs.readFileSync(path.join(root, icon.src));
        assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        assert.equal(`${image.readUInt32BE(16)}x${image.readUInt32BE(20)}`, icon.sizes);
    }
    const references = [html, successHtml].flatMap(page =>
        [...page.matchAll(/(?:src|href)="(images\/[^"]+)"/g)].map(match => match[1])
    );
    references.push(...manifest.icons.map(icon => icon.src));
    for (const reference of references) {
        assert.ok(fs.existsSync(path.join(root, reference)), `Missing image: ${reference}`);
    }
});

test('cancellation note appears in both pricing sections with PT and EN translations', () => {
    const landing = html.slice(html.indexOf('<section id="precos"'), html.indexOf('</section>', html.indexOf('<section id="precos"')));
    const subscription = html.slice(html.indexOf('<section id="profile-subtab-subscription"'), html.indexOf('</section>', html.indexOf('<section id="profile-subtab-subscription"')));
    const note = /data-i18n="subscription_no_lock_in">Sem fidelização\. Podes cancelar quando quiseres\.<\/p>/;
    assert.match(landing, note);
    assert.match(subscription, note);
    assert.match(app, /subscription_no_lock_in: "Sem fidelização\. Podes cancelar quando quiseres\."/);
    assert.match(app, /subscription_no_lock_in: "No lock-in contract\. Cancel whenever you want\."/);
});
