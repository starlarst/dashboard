const API_BASE = window.location.origin;
let currentUser           = null;
let isDashboardInitialized = false;
let isShowingDashboard    = false;
let notifications         = [];
let cachedInventoryItems  = [];

function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
}

const pageConfig = {
    'overview': {
        panels: ['character-card', 'inventory-grid', 'stats-row', 'leaderboard-panel', 'auction-panel'],
        titles: {
            'inventory-grid':  '<i class="fa-solid fa-backpack" style="color:var(--soul-purple)"></i> Inventory',
            'leaderboard-panel':'<i class="fa-solid fa-trophy" style="color:var(--gold)"></i> Leaderboard',
            'auction-panel':   '<i class="fa-solid fa-gavel" style="color:var(--gold)"></i> Auction House'
        }
    }
};

document.addEventListener('DOMContentLoaded', () => {
    // Auth UI wiring runs first and is isolated so a failure elsewhere can't break it.
    try { setupAuthUI(); } catch (e) { console.error('setupAuthUI failed:', e); }

    checkAuth();
    setupSidebar();
    setupLocalAuth();
    setupNotifications();
    setupListItemModal();
    setupEditPlayerModal();
    setupMusicToggle();
    setupSpiritGame();

    document.getElementById('adminTabUsers')?.addEventListener('click', () => switchAdminTab('users'));
    document.getElementById('adminTabPlayers')?.addEventListener('click', () => switchAdminTab('players'));
    document.getElementById('adminTabActions')?.addEventListener('click', () => switchAdminTab('actions'));

    // Ensure a nav link is active before measuring the pill, then position it.
    // Double-rAF lets the browser complete one layout+paint cycle first, so
    // FontAwesome icon glyph heights are factored into the link rect.
    if (!document.querySelector('.nav-links a.active')) {
        const first = document.querySelector('.nav-links a[data-page="overview"]')
                   || document.querySelector('.nav-links a');
        first?.classList.add('active');
    }
    requestAnimationFrame(() => requestAnimationFrame(positionNavPill));
});

// ════════════════════════════════════════════════════════════════════
// AUTH UI WIRING (tabs, eye toggles, forgot / OTP / resend links)
// The HTML has no inline onclick on these controls, so wire them here.
// ════════════════════════════════════════════════════════════════════
// Auth is social-only now (Discord + Google) — no tabs, passwords, or OTP left to wire up.
function setupAuthUI() {
    // Intentionally empty; kept so the DOMContentLoaded call site doesn't need touching.
}

async function sendAnnouncement() {
    const message = document.getElementById('announceMsg').value.trim();
    if (!message) return showToast('Enter a message first');
    try {
        const res = await fetch('/api/admin/announce', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message })
        });
        const data = await res.json();
        showToast(data.ok ? 'Announcement sent!' : (data.error || 'Failed'));
    } catch (e) { showToast('Request failed'); }
}

async function giveGold() {
    const user_id = document.getElementById('goldUserId').value.trim();
    const amount = parseInt(document.getElementById('goldAmount').value, 10);
    if (!user_id || !amount) return showToast('Enter user ID and amount');
    try {
        const res = await fetch('/api/admin/give-gold', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user_id, amount })
        });
        const data = await res.json();
        showToast(data.ok ? `Gave ${amount} gold to ${user_id}` : (data.error || 'Failed'));
    } catch (e) { showToast('Request failed'); }
}

function setSessionFlag(on) {
    try {
        if (on) localStorage.setItem('rpgGhostSession', '1');
        else localStorage.removeItem('rpgGhostSession');
    } catch (e) { /* ignore */ }
    if (!on) document.documentElement.classList.remove('has-session');
}

async function checkAuth() {
    const params = new URLSearchParams(window.location.search);
    const authStatus = params.get('auth');

    if (authStatus === 'success') {
        window.history.replaceState({}, document.title, window.location.pathname);
        showToast('Successfully logged in!');
    } else if (authStatus === 'failed') {
        window.history.replaceState({}, document.title, window.location.pathname);
        setSessionFlag(false);
        showToast('Login failed. Please try again.', true);
        return;
    }

    // Only a definite {logged_in:false} means "logged out". A network error or a 5xx (database waking
    // up, traffic limiter, server restarting) must not clear the saved-session flag, or the login
    // screen shows up on every hiccup even though the cookie is still valid. So retry a few times.
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const res = await fetch(`${API_BASE}/api/me`, { credentials: 'same-origin', cache: 'no-store' });
            if (res.ok) {
                const data = await res.json();
                if (data.logged_in) {
                    setSessionFlag(true);
                    showDashboard(data);
                } else {
                    setSessionFlag(false);   // session really is gone -> show login
                }
                return;
            }
            console.warn('Auth check got HTTP ' + res.status);
        } catch (err) {
            console.error('Auth check error:', err);
        }
        await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
    }

    // Server still unreachable: show the login screen for now, but keep the saved-session flag so the
    // next refresh tries the dashboard again.
    document.documentElement.classList.remove('has-session');
    showToast('Server is slow to respond. Refresh to try again.', true);
}

// ════════════════════════════════════════════════════════════════════
// SIDEBAR & NAVIGATION
// ════════════════════════════════════════════════════════════════════
function setupSidebar() {
    const inPagePanels = ['overview', 'admin'];

    const closeDrawer = () => {
        document.getElementById('sidebar')?.classList.remove('is-open');
        document.getElementById('navBackdrop')?.classList.remove('is-open');
        document.body.classList.remove('drawer-open');
        document.body.style.overflow = '';
    };

    // Delegated on `document` rather than bound directly to #sidebar/#navToggle/#navBackdrop.
    // Those elements don't exist in dashboard.html — they're injected into #layout-slot by
    // /static/layout.js, which can finish after this function runs. Grabbing them by id here
    // (the old code did `const sidebar = document.getElementById('sidebar')` etc. once, up
    // front) captured null if layout.js hadn't injected them yet, silently skipped attaching
    // any listeners, and never re-checked — so the toggle button did nothing, permanently, even
    // after the sidebar showed up in the DOM. Delegating and looking elements up fresh on every
    // click fixes that regardless of injection timing.
    //
    // Capture phase (the `true` below), not bubble: this must fire before any other handler
    // attached directly to these elements gets a chance to call stopPropagation() and prevent
    // our logic from ever running. We also call stopPropagation() ourselves once we act, so
    // that if layout.js *does* carry its own working handler on the same element, both handlers
    // firing don't double-toggle the class and cancel each other out — which looks exactly like
    // "the button does nothing."
    document.addEventListener('click', (e) => {
        if (e.target.closest('#navToggle')) {
            const sidebar  = document.getElementById('sidebar');
            const backdrop = document.getElementById('navBackdrop');
            if (!sidebar || !backdrop) return;
            e.stopPropagation();
            const willOpen = !sidebar.classList.contains('is-open');
            sidebar.classList.toggle('is-open', willOpen);
            backdrop.classList.toggle('is-open', willOpen);
            document.body.classList.toggle('drawer-open', willOpen);
            document.body.style.overflow = willOpen ? 'hidden' : '';
            return;
        }

        if (e.target.closest('#navBackdrop')) {
            e.stopPropagation();
            closeDrawer();
            return;
        }

        if (e.target.closest('#sidebarCollapseBtn')) {
            // Desktop-only control
            if (window.matchMedia('(max-width: 1100px)').matches) return;
            const sidebar   = document.getElementById('sidebar');
            const container = document.getElementById('dashboard');   // id="dashboard" is the .dashboard-container element
            if (!sidebar) return;
            e.stopPropagation();
            sidebar.classList.toggle('is-collapsed');
            container?.classList.toggle('is-collapsed');
            // Keep the body class in sync with the actual sidebar state
            // (previous code could desync if toggled programmatically).
            document.body.classList.toggle('sidebar-is-collapsed', sidebar.classList.contains('is-collapsed'));
            // Wait for the CSS width transition to settle before measuring,
            // otherwise the pill gets a stale position/height.
            setTimeout(positionNavPill, 320);
            return;
        }

        const navLink = e.target.closest('.nav-links a');
        if (navLink) {
            const page = navLink.dataset.page || 'overview';
            if (inPagePanels.includes(page)) {
                e.preventDefault();
                navigateTo(page);
            }
            // Always close the drawer — including for external/non-panel links,
            // otherwise body.overflow stays locked to 'hidden'.
            closeDrawer();
        }
    }, true);

    // Rotating to desktop must not leave the drawer "open"
    window.addEventListener('resize', () => {
        if (window.matchMedia('(min-width: 1101px)').matches) closeDrawer();
    });

    // NOTE: Initial pill positioning is owned by the DOMContentLoaded handler
    // (after seeding an active link + double-rAF). Do not call it here.
}

// rAF-batched so rapid resize events don't thrash layout.
let navPillRaf = null;
function positionNavPill() {
    if (navPillRaf) cancelAnimationFrame(navPillRaf);
    navPillRaf = requestAnimationFrame(() => {
        navPillRaf = null;

        // Skip on mobile/tablet — the sidebar is an off-canvas overlay there
        // and its rect is zero-width while translated off-screen.
        if (window.matchMedia('(max-width: 1100px)').matches) return;

        // Skip while collapsed (icons only) — the pill has no meaningful height,
        // so hide it rather than rendering a zero-height sliver.
        const sidebar = document.getElementById('sidebar');
        if (sidebar?.classList.contains('is-collapsed')) {
            document.getElementById('navActivePill')?.classList.remove('is-active');
            return;
        }

        const pill       = document.getElementById('navActivePill');
        const activeLink = document.querySelector('.nav-links a.active');
        const list       = document.getElementById('navLinksList');
        if (!pill || !activeLink || !list) return;

        // getBoundingClientRect is viewport-relative; both rects shift equally
        // with any list scroll, so the subtraction below stays correct.
        const listRect = list.getBoundingClientRect();
        const linkRect = activeLink.getBoundingClientRect();

        // Guard against measuring mid-transition or while hidden.
        if (linkRect.height === 0 || listRect.height === 0) return;

        pill.style.height = linkRect.height + 'px';
        pill.style.top    = (linkRect.top - listRect.top) + 'px';
        pill.classList.add('is-active');
    });
}

// rAF-batched resize handler instead of a raw listener.
window.addEventListener('resize', positionNavPill);

function navigateTo(page) {
    const config = pageConfig[page] || pageConfig['overview'];

    document.querySelectorAll('.panel').forEach(p => p.classList.add('hidden'));

    config.panels.forEach(cls => {
        const el = document.querySelector(`.${cls}`);
        if (el) el.classList.remove('hidden');
    });

    Object.keys(config.titles).forEach(cls => {
        const panel = document.querySelector(`.${cls}`);
        if (!panel) return;
        const span = panel.querySelector('.panel-header span');
        if (span) span.innerHTML = config.titles[cls];
    });

    const adminPanel = document.getElementById('adminPanel');
    if (adminPanel) {
        if (currentUser?.is_admin) {
            adminPanel.classList.add('visible');
            adminPanel.classList.remove('hidden');
        } else {
            adminPanel.classList.remove('visible');
        }
    }

    document.querySelectorAll('.nav-links a').forEach(a => {
        a.classList.toggle('active', a.dataset.page === page);
    });
    positionNavPill();
}

// ════════════════════════════════════════════════════════════════════
// ADMIN TAB SWITCHING
// ════════════════════════════════════════════════════════════════════
function switchAdminTab(tab) {
    document.querySelectorAll('.admin-btn').forEach(b => b.classList.remove('active-tab'));

    document.getElementById('adminUsersPanel').style.display = 'none';
    document.getElementById('adminPlayersPanel').style.display = 'none';
    document.getElementById('adminActionsPanel').style.display = 'none';

    if (tab === 'users') {
        document.getElementById('adminTabUsers').classList.add('active-tab');
        document.getElementById('adminUsersPanel').style.display = 'block';
        refreshAdminPanel();
    } else if (tab === 'players') {
        document.getElementById('adminTabPlayers').classList.add('active-tab');
        document.getElementById('adminPlayersPanel').style.display = 'block';
        refreshAdminPlayers();
    } else if (tab === 'actions') {
        document.getElementById('adminTabActions').classList.add('active-tab');
        document.getElementById('adminActionsPanel').style.display = 'block';
    }
}

// ════════════════════════════════════════════════════════════════════
// NOTIFICATIONS
// ════════════════════════════════════════════════════════════════════
function setupNotifications() {
    const bell = document.getElementById('notifBell');
    if (!bell) return;

    bell.addEventListener('click', (e) => {
        e.stopPropagation();
        document.getElementById('notifPanel')?.classList.toggle('is-open');
        markAllNotificationsRead();
    });
    document.addEventListener('click', () => {
        document.getElementById('notifPanel')?.classList.remove('is-open');
    });
    document.getElementById('notifPanel')?.addEventListener('click', e => e.stopPropagation());
    document.getElementById('notifClearBtn')?.addEventListener('click', () => {
        notifications = [];
        renderNotifications();
    });

    addNotification('gift', 'Daily reward available', 'Claim your daily login bonus.');
}

function addNotification(type, title, desc) {
    notifications.unshift({
        id: Date.now() + Math.random(),
        type, title, desc,
        time: new Date(),
        read: false
    });
    notifications = notifications.slice(0, 30);
    renderNotifications();
}

function markAllNotificationsRead() {
    notifications.forEach(n => n.read = true);
    renderNotifications();
}

function renderNotifications() {
    const bell = document.getElementById('notifBell');
    const list = document.getElementById('notifList');
    if (!bell || !list) return;

    const hasUnread = notifications.some(n => !n.read);
    bell.classList.toggle('has-unread', hasUnread);

    if (notifications.length === 0) {
        list.innerHTML = '<div class="notif-empty">You\'re all caught up.</div>';
        return;
    }

    const icons = {
        gift: 'fa-gift', level: 'fa-star', quest: 'fa-scroll',
        auction: 'fa-gavel', guild: 'fa-users', battle: 'fa-khanda'
    };
    const colors = {
        gift: 'var(--gold)', level: 'var(--dash-teal)', quest: 'var(--dash-purple)',
        auction: 'var(--gold)', guild: 'var(--dash-emerald)', battle: 'var(--dash-red)'
    };

    list.innerHTML = notifications.map(n => `
        <div class="notif-item ${n.read ? '' : 'unread'}">
            <i class="fa-solid ${icons[n.type] || 'fa-bell'}" style="color:${colors[n.type] || 'var(--dash-teal)'}"></i>
            <div>
                <div class="notif-item-title">${escapeHTML(n.title)}</div>
                <div class="notif-item-desc">${escapeHTML(n.desc)}</div>
                <div class="notif-item-time">${timeAgo(n.time)}</div>
            </div>
        </div>`).join('');
}

function timeAgo(date) {
    const secs = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
    if (secs < 60) return 'Just now';
    if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
    if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
    return `${Math.floor(secs / 86400)}d ago`;
}

// ════════════════════════════════════════════════════════════════════
// SHOW DASHBOARD
// ════════════════════════════════════════════════════════════════════
function showDashboard(user) {
    if (isShowingDashboard) return;
    isShowingDashboard = true;

    try {
        if (!user) { isShowingDashboard = false; return; }
        currentUser = user;

        document.getElementById('auth-screen').style.display   = 'none';
        document.getElementById('dashboard-app').style.display = 'block';

        const name = user.username || 'Adventurer';
        setEl('user-name-display', name);
        setEl('dash-name', name);
        setEl('dash-level', user.level || 1);
        setEl('dash-class-display', user.char_class || 'Explorer');
        setEl('dash-class', `Level ${user.level || 1} · ${user.char_class || 'Explorer'}`);
        const chip = document.getElementById('dash-level-chip');
        if (chip) chip.textContent = user.level || 1;

        setEl('char-guild', user.guild || 'Unguilded');
        setEl('char-reputation', user.reputation || 'Neutral');
        setEl('char-location', user.location || 'Eldoria');
        setEl('char-power', (user.combat_power || 0).toLocaleString());

        setEl('char-atk', user.attack || 0);
        setEl('char-def', user.defense || 0);
        setEl('char-mag', user.magic || 0);
        setEl('char-spd', user.speed || 0);
        setEl('char-lck', user.luck || 0);
        setEl('char-crit', (user.critical_chance || 0) + '%');

        initSim(user);   // placeholder only; the real numbers come from /api/game/state

        setEl('stat-gold', (user.gold || 0).toLocaleString());
        setEl('stat-gems', (user.gems || 0).toLocaleString());
        setEl('stat-rank', '#' + (user.rank || 0));
        setEl('stat-wins', user.battles_won || 0);
        setEl('stat-losses', user.battles_lost || 0);
        setEl('stat-playtime', user.playtime || '0h');

        const balance = document.getElementById('auction-balance');
        if (balance) balance.innerHTML = (user.gold || 0).toLocaleString() + ' <span style="font-size:0.7rem;color:#333;">Gold</span>';

        const xpPct = user.xp_pct || 0;
        const xpBar = document.getElementById('xp-bar');
        if (xpBar) { xpBar.style.width = xpPct + '%'; }
        setEl('xp-text', `${user.xp || 0} / ${user.xp_needed || 100}`);

        if (user.avatar) {
            const av = document.getElementById('user-avatar');
            if (av) av.src = user.avatar;
            const sidebarAv = document.getElementById('sidebar-avatar');
            if (sidebarAv) sidebarAv.src = user.avatar;
        }
        setEl('sidebar-username', name);
        setEl('sidebar-userrole', `Level ${user.level || 1}`);

        const hp = Number(user.hp), maxHp = Number(user.max_hp);
        if (Number.isFinite(hp) && maxHp > 0) {
            const hpBar = document.getElementById('hp-bar');
            if (hpBar) hpBar.style.width = Math.min(100, (hp / maxHp) * 100) + '%';
            setEl('hp-text', `${hp} / ${maxHp}`);
        }
        const mp = Number(user.mp), maxMp = Number(user.max_mp);
        if (Number.isFinite(mp) && maxMp > 0) {
            const mpBar = document.getElementById('mp-bar');
            if (mpBar) mpBar.style.width = Math.min(100, (mp / maxMp) * 100) + '%';
            setEl('mp-text', `${mp} / ${maxMp}`);
        }

        applySim(true);
        syncGameState(true);
        spawnCharParticles();
        loadCustomProfile().catch(console.error);

        if (!isDashboardInitialized) {
            isDashboardInitialized = true;
            if (user.discord_id) {
                loadLeaderboard();
                loadInventory(user.discord_id);
                loadAuctions();
            }
        }

        if (user.is_admin) {
            document.getElementById('adminPanel')?.classList.add('visible');
            setTimeout(refreshAdminPanel, 600);
        } else {
            document.getElementById('adminPanel')?.classList.remove('visible');
        }

        setTimeout(() => navigateTo('overview'), 280);

    } catch (err) {
        console.error('showDashboard error:', err);
    } finally {
        setTimeout(() => { isShowingDashboard = false; }, 100);
    }
}

async function loadCustomProfile() {
    const res  = await fetch(`${API_BASE}/api/profile`);
    const data = await res.json();
    if (!data.logged_in) return;

    if (data.avatar) {
        const el = document.getElementById('user-avatar');
        if (el && el.src !== data.avatar) el.src = data.avatar;
        const sidebarAv = document.getElementById('sidebar-avatar');
        if (sidebarAv && sidebarAv.src !== data.avatar) sidebarAv.src = data.avatar;
    }
    if (data.nickname) {
        document.querySelectorAll('#dash-name, #user-name-display, #sidebar-username').forEach(el => {
            if (el.textContent !== data.nickname) el.textContent = data.nickname;
        });
    }
}

// ════════════════════════════════════════════════════════════════════
// LOGOUT
// ════════════════════════════════════════════════════════════════════
async function logout() {
    setSessionFlag(false);
    try { await fetch('/logout'); } catch (e) { console.error(e); }

    document.getElementById('dashboard-app').style.display  = 'none';
    document.getElementById('auth-screen').style.display = 'flex';
    isDashboardInitialized = false;
    isShowingDashboard     = false;
    currentUser            = null;
    showToast('Logged out successfully');
}

// ════════════════════════════════════════════════════════════════════
// AUTH FUNCTIONS — social-only (Discord + Google)
// ════════════════════════════════════════════════════════════════════
// Password forms, OTP reset, and strength meter removed along with
// email/password login. If any leftover caller still needs a no-op
// placeholder during migration, keep this stub:
function switchTab() { /* no-op: single social login screen now */
}

// ── Local accounts: username + generated password ──────────────────────────
function setupLocalAuth() {
    const $ = id => document.getElementById(id);
    const forms = ['login-form', 'reset-form', 'signup-intro', 'creds-panel'];
    const registerSide = new Set(['signup-intro', 'creds-panel']);     // these live on the right-hand pane
    let pending = null;                       // { username, password } held only until the player signs in

    function showPanel(id) {
        forms.forEach(f => { $(f).hidden = f !== id; });
        ['loginError', 'resetError', 'signupError'].forEach(e => { $(e).textContent = ''; });
        $('authCard').classList.toggle('is-register', registerSide.has(id));    // slides the gradient panel
        const first = $(id).querySelector('input:not([type="checkbox"]), button.auth-btn');
        if (first) setTimeout(() => { try { first.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }, 380);
    }

    async function post(url, body) {
        try {
            const r = await fetch(url, {
                method: 'POST', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            });
            const d = await r.json().catch(() => ({}));
            return { ok: r.ok && d.ok !== false, status: r.status, data: d };
        } catch (e) {
            return { ok: false, status: 0, data: { error: 'Could not reach the server. Check your connection.' } };
        }
    }

    function showCredentials(d) {
        pending = { username: d.username, password: d.password };
        $('credUser').textContent = d.username;
        $('credPass').textContent = d.password;
        $('credReset').textContent = d.reset_code;
        $('credSaved').checked = false;
        $('credContinue').disabled = true;
        showPanel('creds-panel');
    }

    function clearCredentials() {
        pending = null;
        ['credUser', 'credPass', 'credReset'].forEach(id => { $(id).textContent = ''; });
    }

    $('createBtn').addEventListener('click', async () => {
        $('createBtn').disabled = true;
        const r = await post('/api/local/register', {});
        $('createBtn').disabled = false;
        if (r.ok) showCredentials(r.data);
        else $('signupError').textContent = r.data.error || 'Could not create the account.';
    });

    ['toRegister', 'goRegister'].forEach(id => $(id).addEventListener('click', () => showPanel('signup-intro')));
    ['toLogin', 'goLogin'].forEach(id => $(id).addEventListener('click', () => showPanel('login-form')));

    $('login-form').addEventListener('submit', async e => {
        e.preventDefault();
        $('loginBtn').disabled = true;
        const r = await post('/api/local/login', {
            username: $('loginUser').value.trim(), password: $('loginPass').value,
        });
        $('loginBtn').disabled = false;
        if (r.ok) { $('loginPass').value = ''; window.location.reload(); return; }
        $('loginError').textContent = r.data.error || 'Could not sign in.';
    });

    $('forgotBtn').addEventListener('click', () => { showPanel('reset-form'); $('resetUser').value = $('loginUser').value.trim(); });
    $('resetBack').addEventListener('click', () => showPanel('login-form'));

    $('reset-form').addEventListener('submit', async e => {
        e.preventDefault();
        $('resetBtn').disabled = true;
        const r = await post('/api/local/reset', {
            username: $('resetUser').value.trim(), reset_code: $('resetCode').value,
        });
        $('resetBtn').disabled = false;
        $('resetCode').value = '';
        if (r.ok) showCredentials(r.data);
        else $('resetError').textContent = r.data.error || 'Could not reset the password.';
    });

    $('credSaved').addEventListener('change', () => { $('credContinue').disabled = !$('credSaved').checked; });

    $('credContinue').addEventListener('click', async () => {
        if (!pending) return;
        $('credContinue').disabled = true;
        const r = await post('/api/local/login', pending);
        if (r.ok) { clearCredentials(); window.location.reload(); return; }
        $('credContinue').disabled = false;
        clearCredentials();
        showPanel('login-form');
        $('loginError').textContent = r.data.error || 'Sign-in failed. Use your new details to sign in.';
    });

    document.querySelectorAll('.auth-copy').forEach(btn => btn.addEventListener('click', async () => {
        const text = $(btn.dataset.copy).textContent;
        try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; }
        catch (e) { btn.textContent = 'Select & copy'; }
        setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
    }));
}

// ════════════════════════════════════════════════════════════════════
// DATA LOADERS
// ════════════════════════════════════════════════════════════════════
async function loadLeaderboard() {
    try {
        const res     = await fetch(`${API_BASE}/api/game/leaderboard`);
        const data    = await res.json();
        const players = data.leaderboard || [];

        const podium = document.getElementById('lb-podium');
        const tbody  = document.getElementById('lb-tbody');
        if (!podium || !tbody) return;

        podium.innerHTML = '';
        if (players[1]) podium.innerHTML += createPodiumHTML(players[1], 'second', '🥈');
        if (players[0]) podium.innerHTML += createPodiumHTML(players[0], 'first', '👑');
        if (players[2]) podium.innerHTML += createPodiumHTML(players[2], 'third', '🥉');

        tbody.innerHTML = '';
        players.slice(0, 10).forEach((p, i) => {
            const rankCls = i === 0 ? 'top1' : i === 1 ? 'top2' : i === 2 ? 'top3' : '';
            const meCls   = currentUser && p.id == currentUser.discord_id ? 'lb-you' : '';
            const safeName  = escapeHTML(p.name);
            const safeClass = escapeHTML(p.class);
            const safeSeed  = encodeURIComponent(p.name || '');
            tbody.innerHTML += `
                <tr class="${meCls}">
                    <td><span class="lb-rank ${rankCls}">#${i + 1}</span></td>
                    <td><img src="https://api.dicebear.com/7.x/avataaars/svg?seed=${safeSeed}&backgroundColor=b6e3f4" class="lb-avatar">
                        <span class="lb-name">${safeName}</span></td>
                    <td><span class="lb-class">${safeClass}</span></td>
                    <td style="text-align:right"><span class="lb-score">${(p.xp || 0).toLocaleString()} XP</span></td>
                </tr>`;
        });
    } catch (e) { console.error('Leaderboard error:', e); }
}

function createPodiumHTML(player, rankClass, icon) {
    const colorClass = rankClass === 'first' ? 'gold' : rankClass === 'second' ? 'silver' : 'bronze';
    const safeName = escapeHTML(player.name);
    const safeSeed = encodeURIComponent(player.name || '');
    return `
        <div class="podium-item ${rankClass}">
            <img src="https://api.dicebear.com/7.x/avataaars/svg?seed=${safeSeed}&backgroundColor=b6e3f4" class="podium-avatar" alt="">
            <div class="podium-rank ${colorClass}">${icon}</div>
            <div class="podium-name">${safeName}</div>
            <div class="podium-score">${(player.xp || 0).toLocaleString()} XP</div>
        </div>`;
}

const tooltipEls = {
    root: null, name: null, desc: null, stat: null,
    init() {
        this.root = document.getElementById('tooltip');
        this.name = document.getElementById('tt-name');
        this.desc = document.getElementById('tt-desc');
        this.stat = document.getElementById('tt-stat');
        return !!(this.root && this.name && this.desc && this.stat);
    }
};

async function loadInventory(userId) {
    try {
        const res   = await fetch(`${API_BASE}/api/game/inventory`, { credentials: 'same-origin' });
        const data  = await res.json();
        const items = data.items || [];
        const cont  = document.getElementById('inventory-container');
        if (!cont) return;

        cachedInventoryItems = items;
        const countEl = document.getElementById('inventory-count');
        if (countEl) countEl.textContent = items.length + ' items';

        cont.innerHTML = '';
        if (items.length === 0) {
            cont.innerHTML = '<p style="grid-column:1/-1;text-align:center;color:#333;padding:20px;">Inventory is empty.</p>';
            return;
        }

        if (!tooltipEls.root) tooltipEls.init();

        items.slice(0, 8).forEach(item => {
            const rarity   = (item.rarity || 'common').toLowerCase();
            const icon     = getItemIcon(item.name);
            const safeName = escapeHTML(item.name);
            const qty      = Number(item.quantity) || 0;
            const slot     = document.createElement('div');
            slot.className = `inv-slot ${rarity}`;
            slot.dataset.label = safeName;
            slot.innerHTML = `<i class="fa-solid ${icon}"></i>${qty > 1 ? `<span class="item-count">${qty}</span>` : ''}`;

            // Desktop hover tooltip
            slot.addEventListener('mousemove', e => {
                if (window.matchMedia('(hover: none)').matches) return;
                if (!tooltipEls.root && !tooltipEls.init()) return;
                tooltipEls.name.textContent = safeName;
                tooltipEls.desc.textContent = rarity.charAt(0).toUpperCase() + rarity.slice(1) + ' Item';
                tooltipEls.stat.textContent = `Qty: ${qty}`;
                tooltipEls.root.style.opacity = '1';
                tooltipEls.root.style.left    = Math.min(e.clientX + 15, window.innerWidth - 220) + 'px';
                tooltipEls.root.style.top     = Math.min(e.clientY + 15, window.innerHeight - 100) + 'px';
            });
            slot.addEventListener('mouseleave', () => {
                if (tooltipEls.root) tooltipEls.root.style.opacity = '0';
            });

            // Touch: tap to show tooltip
            slot.addEventListener('click', e => {
                if (!window.matchMedia('(hover: none)').matches) return;
                e.stopPropagation();
                if (!tooltipEls.root && !tooltipEls.init()) return;
                const r = slot.getBoundingClientRect();
                tooltipEls.name.textContent = safeName;
                tooltipEls.desc.textContent = rarity.charAt(0).toUpperCase() + rarity.slice(1) + ' Item';
                tooltipEls.stat.textContent = `Qty: ${qty}`;
                tooltipEls.root.style.left = Math.min(Math.max(8, r.left), window.innerWidth - 220) + 'px';
                tooltipEls.root.style.top  = Math.max(8, r.top - 110) + 'px';
                tooltipEls.root.style.opacity = '1';
            });

            cont.appendChild(slot);
        });

        // Dismiss on outside tap (mobile) - bound once, loadInventory can now run many times
        if (!window.__invDismissBound) document.addEventListener('click', e => {
            if (tooltipEls.root && !tooltipEls.root.contains(e.target)) {
                tooltipEls.root.style.opacity = '0';
            }
        }, { passive: true });
        window.__invDismissBound = true;

    } catch (e) { console.error('Inventory error:', e); }
}

function getItemIcon(name) {
    const n = (name || '').toLowerCase();
    if (n.includes('sword') || n.includes('blade') || n.includes('weapon')) return 'fa-khanda';
    if (n.includes('shield') || n.includes('armor'))  return 'fa-shield-halved';
    if (n.includes('potion') || n.includes('elixir')) return 'fa-flask';
    if (n.includes('gem')    || n.includes('crystal'))return 'fa-gem';
    if (n.includes('scroll') || n.includes('map'))    return 'fa-scroll';
    if (n.includes('coin')   || n.includes('gold'))   return 'fa-coins';
    return 'fa-box';
}

async function loadAuctions() {
    try {
        const res      = await fetch(`${API_BASE}/api/auctions`);
        const data     = await res.json();
        const auctions = data.auctions || [];
        const cont     = document.getElementById('auction-items');
        if (!cont) return;

        cont.innerHTML = '';
        if (auctions.length === 0) {
            cont.innerHTML = '<p style="text-align:center;color:#333;padding:20px;">No active auctions.</p>';
            return;
        }

        const listed = document.getElementById('items-listed');
        if (listed) listed.textContent = auctions.length;

        auctions.slice(0, 4).forEach(a => {
            const col = a.rarity === 'legendary' ? 'var(--rarity-legendary)'
                      : a.rarity === 'epic'       ? 'var(--rarity-epic)'
                      : a.rarity === 'rare'        ? 'var(--rarity-rare)'
                      : '#22c55e';
            const safeName   = escapeHTML(a.name);
            const safeSeller = escapeHTML(a.seller_name || a.seller || 'Unknown');
            const div = document.createElement('div');
            div.className = 'auction-item';
            div.innerHTML = `
                <div class="auction-item-icon" style="background:${col}15;color:${col}">
                    <i class="fa-solid fa-gavel"></i>
                </div>
                <div class="auction-item-info">
                    <div class="auction-item-name" style="color:${col}">${safeName}</div>
                    <div class="auction-item-desc">Seller: ${safeSeller}</div>
                </div>
                <div class="auction-item-price">💰 ${(a.current_bid || 0).toLocaleString()} Gold</div>
                <button class="btn-bid" type="button">Bid</button>`;
            div.addEventListener('click', () => placeBid(a.name));
            div.querySelector('.btn-bid').addEventListener('click', (e) => {
                e.stopPropagation();
                placeBid(a.name);
            });
            cont.appendChild(div);
        });
    } catch (e) { console.error('Auctions error:', e); }
}

// ════════════════════════════════════════════════════════════════════
// LIST ITEM
// ════════════════════════════════════════════════════════════════════
function setupListItemModal() {
    const modal = document.getElementById('listItemModal');
    if (!modal) return;

    modal.addEventListener('click', (e) => { if (e.target === modal) closeListItemModal(); });
    document.getElementById('listItemClose')?.addEventListener('click', closeListItemModal);
    document.getElementById('listItemCancel')?.addEventListener('click', closeListItemModal);
    document.getElementById('listItemForm')?.addEventListener('submit', handleListItemSubmit);
}

function openListItemModal() {
    const select = document.getElementById('listItemSelect');
    if (select) {
        if (cachedInventoryItems.length === 0) {
            select.innerHTML = '<option value="">No items available</option>';
        } else {
            select.innerHTML = cachedInventoryItems.map((item, i) =>
                `<option value="${i}">${escapeHTML(item.name)} (x${Number(item.quantity) || 1})</option>`
            ).join('');
        }
    }
    document.getElementById('listItemModal')?.classList.add('is-open');
}

function closeListItemModal() {
    document.getElementById('listItemModal')?.classList.remove('is-open');
    document.getElementById('listItemForm')?.reset();
}

async function handleListItemSubmit(event) {
    event.preventDefault();
    const select   = document.getElementById('listItemSelect');
    const bidInput = document.getElementById('listItemStartBid');
    const duration = document.getElementById('listItemDuration');
    const submitBtn = document.getElementById('listItemSubmit');

    const idx = select?.value;
    const item = cachedInventoryItems[idx];
    const startBid = parseInt(bidInput?.value, 10);

    if (!item) { showToast('Please select an item to list.', true); return; }
    if (!startBid || startBid < 1) { showToast('Enter a valid starting bid.', true); return; }

    submitBtn.disabled = true;
    submitBtn.innerHTML = 'Listing...';

    try {
        const res  = await fetch(`${API_BASE}/api/auctions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                item_name: item.name,
                starting_bid: startBid,
                duration_hours: parseInt(duration?.value, 10) || 24
            })
        });
        const data = await res.json();
        if (data.ok) {
            showToast(`${item.name} listed on the Auction House!`);
            addNotification('auction', 'Item listed', `${item.name} is now up for auction.`);
            closeListItemModal();
            loadAuctions();
        } else {
            showToast(data.error || 'Failed to list item.', true);
        }
    } catch (err) {
        console.error('List item error:', err);
        showToast('Cannot reach server to list item.', true);
    } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<i class="fa-solid fa-gavel"></i> List Item';
    }
}

// ════════════════════════════════════════════════════════════════════
// ADMIN PANEL
// ════════════════════════════════════════════════════════════════════
async function refreshAdminPanel() {
    try {
        const [usersRes, statsRes] = await Promise.all([
            fetch(`${API_BASE}/api/admin/users`),
            fetch(`${API_BASE}/api/admin/stats`)
        ]);
        const usersData = await usersRes.json();
        const statsData = await statsRes.json();

        if (usersData.ok) {
            setEl('adminTotalUsers',  usersData.stats.total);
            setEl('adminOnlineUsers', usersData.stats.online);
            setEl('adminTotalAdmins', usersData.stats.admins);

            const tbody = document.getElementById('adminUsersTbody');
            if (tbody) {
                tbody.innerHTML = '';
                usersData.users.forEach(user => {
                    const isYou = String(user.id).split(':').pop() === String(currentUser?.discord_id) && user.provider === (currentUser?.auth_type || 'discord');
                    const tr    = document.createElement('tr');
                    if (isYou) tr.className = 'lb-you';
                    const safeNickname = escapeHTML(user.nickname);
                    const safeEmail    = escapeHTML(user.email);
                    const safeAvatar   = escapeHTML(user.avatar || '');
                    tr.innerHTML = `
                        <td><span style="font-family:'Orbitron',sans-serif;font-size:0.7rem;color:#444">#${escapeHTML(user.id)}</span></td>
                        <td><img src="${safeAvatar}" class="user-avatar"><span class="lb-name">${safeNickname}</span></td>
                        <td style="font-size:0.8rem;color:#666">${safeEmail}</td>
                        <td><span class="admin-role-badge ${user.is_admin ? 'admin' : 'user'}">${user.is_admin ? '👑 Admin' : 'User'}</span></td>
                        <td><span class="${user.is_online ? 'admin-status-online' : 'admin-status-offline'}">${user.is_online ? '🟢 Online' : '⚫ Offline'}</span></td>
                        <td style="font-size:0.7rem;color:#444">${new Date(user.created_at).toLocaleDateString()}</td>
                        <td style="text-align:center">${!isYou ? `
                            <button data-act="toggle" data-id="${escapeHTML(user.id)}" class="admin-action-btn ${user.is_admin ? 'warning' : ''}" title="Admin status">${user.is_admin ? '👑' : '⭐'}</button>
                            ${user.provider === 'local' ? `<button data-act="reset" data-id="${escapeHTML(user.id)}" class="admin-action-btn" title="Issue a new reset code"><i class="fa-solid fa-key"></i></button>` : ''}
                            <button data-act="delete" data-id="${escapeHTML(user.id)}" class="admin-action-btn danger" title="Delete account"><i class="fa-solid fa-trash"></i></button>
                        ` : `<span style="font-size:0.65rem;color:#444;padding:3px 10px;background:rgba(255,255,255,.03);border-radius:6px">You</span>`}</td>`;
                    tbody.appendChild(tr);
                });
                // One delegated handler. Ids look like "local:123", so they must not be pasted into inline onclick code.
                tbody.onclick = e => {
                    const b = e.target.closest('[data-act]');
                    if (!b) return;
                    const id = b.dataset.id;
                    if (b.dataset.act === 'toggle') toggleAdmin(id);
                    else if (b.dataset.act === 'delete') deleteUser(id);
                    else if (b.dataset.act === 'reset') issueResetCode(id);
                };
            }
        }

        if (statsData.ok) setEl('adminActiveSessions', statsData.stats.active_sessions || 0);
    } catch (e) {
        console.error('Admin refresh error:', e);
        showToast('Failed to load admin data', true);
    }

    refreshAdminPlayers();
}

// ── Player Management ──────────────────────────────────────────────
let playerSearchDebounce = null;
let cachedAdminPlayers   = [];

function handlePlayerSearch() {
    clearTimeout(playerSearchDebounce);
    playerSearchDebounce = setTimeout(() => refreshAdminPlayers(), 300);
}

async function refreshAdminPlayers() {
    const tbody = document.getElementById('adminPlayersTbody');
    if (!tbody) return;

    const q = document.getElementById('playerSearchInput')?.value.trim() || '';

    try {
        const res  = await fetch(`${API_BASE}/api/admin/players?q=${encodeURIComponent(q)}`);
        const data = await res.json();

        if (!data.ok) {
            tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:20px; color:#666;">${escapeHTML(data.error || 'Failed to load players')}</td></tr>`;
            return;
        }

        cachedAdminPlayers = data.players;

        if (data.players.length === 0) {
            tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding:20px; color:#666;">No players found.</td></tr>';
            return;
        }

        tbody.innerHTML = '';
        data.players.forEach(p => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td><span style="font-family:'Orbitron',sans-serif;font-size:0.7rem;color:#444">#${escapeHTML(p.id)}</span></td>
                <td><span class="lb-name">${escapeHTML(p.name)}</span></td>
                <td>${escapeHTML(p.level)}</td>
                <td style="font-size:0.8rem;color:#666">${escapeHTML(p.class)}</td>
                <td style="color:var(--gold)">${Number(p.gold || 0).toLocaleString()}</td>
                <td>${Number(p.gems || 0).toLocaleString()}</td>
                <td>${Number(p.xp || 0).toLocaleString()}</td>
                <td style="font-size:0.8rem;color:#666">${escapeHTML(p.guild)}</td>
                <td style="text-align:center">
                    <button onclick="openEditPlayerModal('${escapeHTML(p.id)}')" class="admin-action-btn">
                        <i class="fa-solid fa-pen"></i>
                    </button>
                </td>`;
            tbody.appendChild(tr);
        });
    } catch (e) {
        console.error('Admin players refresh error:', e);
        tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding:20px; color:#666;">Failed to load players.</td></tr>';
    }
}

let currentEditPlayerId = null;

async function openEditPlayerModal(userId) {
    currentEditPlayerId = userId;
    setEl('editPlayerIdLabel', `#${userId}`);

    try {
        const res  = await fetch(`${API_BASE}/api/admin/players/${userId}`);
        const data = await res.json();
        if (!data.ok) { showToast(data.error || 'Failed to load player', true); return; }

        const p = data.player || {};
        document.getElementById('editPlayerGold').value          = p.gold ?? 0;
        document.getElementById('editPlayerGems').value          = p.gems ?? p.Gems ?? 0;
        document.getElementById('editPlayerSpecialCoins').value  = p.special_coins ?? 0;
        document.getElementById('editPlayerLevel').value         = p.level ?? 1;
        document.getElementById('editPlayerXp').value            = p.xp ?? 0;
        document.getElementById('editPlayerWins').value          = p.battles_won ?? 0;

        const jsonBox = document.getElementById('editPlayerRawJson');
        jsonBox.value = JSON.stringify(p, null, 2);
        jsonBox.style.display = 'none';
        document.getElementById('advancedJsonChevron')?.classList.remove('fa-chevron-up');
        document.getElementById('advancedJsonChevron')?.classList.add('fa-chevron-down');

        document.getElementById('editPlayerModal')?.classList.add('is-open');
    } catch (e) {
        console.error('Open edit player error:', e);
        showToast('Failed to load player data', true);
    }
}

function closeEditPlayerModal() {
    document.getElementById('editPlayerModal')?.classList.remove('is-open');
    document.getElementById('editPlayerForm')?.reset();
    currentEditPlayerId = null;
}

function toggleAdvancedPlayerJSON(event) {
    event.preventDefault();
    const box = document.getElementById('editPlayerRawJson');
    const chevron = document.getElementById('advancedJsonChevron');
    const isHidden = box.style.display === 'none';
    box.style.display = isHidden ? 'block' : 'none';
    chevron?.classList.toggle('fa-chevron-down', !isHidden);
    chevron?.classList.toggle('fa-chevron-up', isHidden);
}

async function handleEditPlayerSubmit(event) {
    event.preventDefault();
    if (!currentEditPlayerId) return;

    const submitBtn = document.getElementById('editPlayerSubmit');
    submitBtn.disabled = true;
    submitBtn.innerHTML = 'Saving...';

    const updates = {
        gold: Number(document.getElementById('editPlayerGold').value) || 0,
        gems: Number(document.getElementById('editPlayerGems').value) || 0,
        special_coins: Number(document.getElementById('editPlayerSpecialCoins').value) || 0,
        level: Number(document.getElementById('editPlayerLevel').value) || 1,
        xp: Number(document.getElementById('editPlayerXp').value) || 0,
        battles_won: Number(document.getElementById('editPlayerWins').value) || 0,
    };

    const jsonBox = document.getElementById('editPlayerRawJson');
    if (jsonBox.style.display !== 'none' && jsonBox.value.trim()) {
        try {
            const parsed = JSON.parse(jsonBox.value);
            Object.assign(updates, parsed);
        } catch (e) {
            showToast('Advanced JSON is not valid — fix it or collapse that section.', true);
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Save Changes';
            return;
        }
    }

    try {
        const res  = await fetch(`${API_BASE}/api/admin/players/${currentEditPlayerId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ updates })
        });
        const data = await res.json();

        if (data.ok) {
            showToast(data.bot_synced
                ? 'Player updated and synced live to the bot!'
                : 'Player saved here, but the bot could not be reached — it will pick up the change on its next sync.');
            closeEditPlayerModal();
            refreshAdminPlayers();
        } else {
            showToast(data.error || 'Failed to update player', true);
        }
    } catch (e) {
        console.error('Save player error:', e);
        showToast('Request failed', true);
    } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Save Changes';
    }
}

function setupEditPlayerModal() {
    const modal = document.getElementById('editPlayerModal');
    if (!modal) return;

    modal.addEventListener('click', (e) => { if (e.target === modal) closeEditPlayerModal(); });
    document.getElementById('editPlayerClose')?.addEventListener('click', closeEditPlayerModal);
    document.getElementById('editPlayerCancel')?.addEventListener('click', closeEditPlayerModal);
    document.getElementById('editPlayerForm')?.addEventListener('submit', handleEditPlayerSubmit);
}

function showSecretDialog(title, rows, note) {
    document.getElementById('secretDialog')?.remove();
    const wrap = document.createElement('div');
    wrap.id = 'secretDialog';
    wrap.className = 'secret-dialog';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', title);
    const box = document.createElement('div');
    box.className = 'secret-box';
    const h = document.createElement('h3');
    h.textContent = title;
    box.appendChild(h);
    rows.forEach(([label, value]) => {
        const row = document.createElement('div');
        row.className = 'secret-row';
        const l = document.createElement('span');
        l.textContent = label;
        const c = document.createElement('code');
        c.textContent = value;
        row.append(l, c);
        box.appendChild(row);
    });
    if (note) { const n = document.createElement('p'); n.textContent = note; box.appendChild(n); }
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'auth-btn';
    close.textContent = 'Done';
    const dismiss = () => { wrap.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') dismiss(); };
    close.addEventListener('click', dismiss);
    wrap.addEventListener('mousedown', e => { if (e.target === wrap) dismiss(); });
    document.addEventListener('keydown', onKey);
    box.appendChild(close);
    wrap.appendChild(box);
    document.body.appendChild(wrap);
    close.focus();
}

async function issueResetCode(userId) {
    if (!confirm('Issue a new reset code for this player?\nTheir old reset code stops working. Their password is not changed.')) return;
    try {
        const res  = await fetch(`${API_BASE}/api/admin/users/${encodeURIComponent(userId)}/reset-code`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        const data = await res.json();
        if (!data.ok) { showToast(data.error || 'Could not issue a reset code', true); return; }
        showSecretDialog('Reset code issued',
            [['Adventurer name', data.username], ['Reset code', data.reset_code]],
            'Give this to the player privately. It is shown only once. They enter it under "Forgot your password?" to get a new password.');
    } catch { showToast('Server error', true); }
}

async function toggleAdmin(userId) {
    if (!confirm('Change this user\'s admin status?')) return;
    try {
        const res  = await fetch(`${API_BASE}/api/admin/users/${encodeURIComponent(userId)}/toggle-admin`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        const data = await res.json();
        if (data.ok) { showToast(data.message); await refreshAdminPanel(); }
        else showToast(data.error || 'Failed to toggle admin status', true);
    } catch { showToast('Server error', true); }
}

async function deleteUser(userId) {
    if (!confirm('⚠️ Delete this user permanently?')) return;
    if (!confirm('Really? All data will be destroyed.')) return;
    try {
        const res  = await fetch(`${API_BASE}/api/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' } });
        const data = await res.json();
        if (data.ok) { showToast(data.message); await refreshAdminPanel(); }
        else showToast(data.error || 'Failed to delete user', true);
    } catch { showToast('Server error', true); }
}

const YT_MUSIC_VIDEO_ID = 'VeTQswpgr6o';
let musicEnabled  = localStorage.getItem('rpgGhostMusic') === 'on';
let ytPlayer      = null;
let ytPlayerReady = false;

function onYouTubeIframeAPIReady() {
    ytPlayer = new YT.Player('ytMusicPlayer', {
        height: '1',
        width: '1',
        videoId: YT_MUSIC_VIDEO_ID,
        playerVars: {
            autoplay: 0,
            controls: 0,
            disablekb: 1,
            fs: 0,
            modestbranding: 1,
            playsinline: 1
        },
        events: {
            onReady: () => {
                ytPlayerReady = true;
                ytPlayer.setVolume(100);
                const btn = document.getElementById('musicToggle');
                if (musicEnabled) tryPlayMusic(btn);
                else updateMusicButton(btn);
            },
            onStateChange: (e) => {
                if (e.data === YT.PlayerState.ENDED) {
                    ytPlayer.seekTo(0);
                    ytPlayer.playVideo();
                }
            },
            onError: (event) => { console.error("YT Error:", event.data); }
        }
    });
}

function setupMusicToggle() {
    const btn = document.getElementById('musicToggle');
    if (!btn) return;

    updateMusicButton(btn);

    btn.addEventListener('click', () => {
        musicEnabled = !musicEnabled;
        localStorage.setItem('rpgGhostMusic', musicEnabled ? 'on' : 'off');
        if (musicEnabled) tryPlayMusic(btn);
        else { ytPlayer?.pauseVideo(); updateMusicButton(btn); }
    });

    document.addEventListener('click', () => {
        if (musicEnabled && ytPlayerReady && ytPlayer?.getPlayerState() !== YT.PlayerState.PLAYING) {
            tryPlayMusic(btn);
        }
    }, { once: true });
}

function tryPlayMusic(btn) {
    if (!ytPlayerReady || !ytPlayer) return;
    ytPlayer.playVideo();
    updateMusicButton(btn);
}

function updateMusicButton(btn) {
    if (!btn) return;
    const icon = btn.querySelector('i');
    btn.classList.toggle('is-playing', musicEnabled);
    if (icon) icon.className = musicEnabled ? 'fa-solid fa-volume-high' : 'fa-solid fa-volume-xmark';
}

// ════════════════════════════════════════════════════════════════════
// VISUAL HELPERS
// ════════════════════════════════════════════════════════════════════
function updateLevelRing(pct) {
    const ring = document.getElementById('levelRing');
    if (!ring) return;
    const circumference = 339;
    const offset = circumference - (circumference * Math.max(0, Math.min(100, pct)) / 100);
    requestAnimationFrame(() => { ring.style.strokeDashoffset = offset; });
}

function spawnCharParticles() {
    const cont = document.getElementById('charParticles');
    if (!cont || cont.dataset.seeded) return;
    cont.dataset.seeded = '1';
    for (let i = 0; i < 10; i++) {
        const p = document.createElement('span');
        p.className = 'char-particle';
        p.style.left            = (10 + Math.random() * 80) + '%';
        p.style.bottom          = '20px';
        p.style.setProperty('--drift', (Math.random() * 30 - 15) + 'px');
        p.style.animationDelay  = (Math.random() * 6) + 's';
        p.style.animationDuration = (5 + Math.random() * 3) + 's';
        cont.appendChild(p);
    }
}

function countUpTo(elId, target, duration = 900) {
    const el = document.getElementById(elId);
    if (!el || !target) { if (el) el.textContent = '0'; return; }
    const start = performance.now();
    (function tick(now) {
        const p     = Math.min((now - start) / duration, 1);
        const eased = 1 - Math.pow(1 - p, 3);
        el.textContent = Math.round(target * eased).toLocaleString();
        if (p < 1) requestAnimationFrame(tick);
    })(start);
}

document.addEventListener('click', e => {
    const btn = e.target.closest('[data-ripple]');
    if (!btn) return;
    const rect   = btn.getBoundingClientRect();
    const ripple = document.createElement('span');
    const size   = Math.max(rect.width, rect.height);
    ripple.className = 'ripple';
    ripple.style.width  = ripple.style.height = size + 'px';
    ripple.style.left   = (e.clientX - rect.left - size / 2) + 'px';
    ripple.style.top    = (e.clientY - rect.top  - size / 2) + 'px';
    btn.appendChild(ripple);
    ripple.addEventListener('animationend', () => ripple.remove());
    setTimeout(() => ripple.remove(), 800);
});

// ════════════════════════════════════════════════════════════════════
// GAME ACTIONS
// ════════════════════════════════════════════════════════════════════
let simState = null;     // mirror of the SERVER state (never saved locally)
let serverView = null;  // full flat view returned by /api/game/*
let actionBusy = false;

const rand = (min, max) => Math.floor(min + Math.random() * (max - min + 1));

function initSim(user) {
    // Placeholder shown for a split second until the server answers.
    simState = {
        level: Number(user.level) || 1, xp: 0, xpNeeded: 100,
        hp: 0, maxHp: 1, mp: 0, maxMp: 1,
        gold: 0, gems: 0, wins: 0, losses: 0, dailyAt: 0
    };
}

function applyServerState(st, first = false) {
    if (!st) return;
    serverView = st;
    simState = {
        level: st.level, xp: st.xp, xpNeeded: st.xp_needed,
        hp: st.hp, maxHp: st.max_hp, mp: st.mp, maxMp: st.max_mp,
        gold: st.gold, gems: st.gems, wins: st.battles_won, losses: st.battles_lost,
        dailyAt: st.daily_at
    };
    applySim(first);
    if (first) {
        countUpTo('gold-display', st.gold);
        countUpTo('gems-display', st.gems);
    }
}

async function syncGameState(first = false) {
    try {
        const res = await fetch('/api/game/state', { credentials: 'same-origin' });
        if (!res.ok) return;
        const data = await res.json();
        if (data.ok) applyServerState(data.state, first);
    } catch (e) { console.error('Game state error:', e); }
}

function applySim(initial = false) {
    const s = simState;
    if (!s) return;
    const num = n => Math.round(n).toLocaleString();

    if (!initial) {
        setEl('gold-display', num(s.gold));
        setEl('gems-display', num(s.gems));
    }
    setEl('stat-gold', num(s.gold));
    setEl('stat-gems', num(s.gems));
    const balance = document.getElementById('auction-balance');
    if (balance) balance.innerHTML = num(s.gold) + ' <span style="font-size:0.7rem;color:#333;">Gold</span>';

    const cls = (serverView && serverView.char_class) || (currentUser && currentUser.char_class) || 'Explorer';
    setEl('dash-level', s.level);
    setEl('dash-level-chip', s.level);
    setEl('dash-class', `Level ${s.level} · ${cls}`);
    setEl('dash-class-display', cls);
    setEl('sidebar-userrole', `Level ${s.level}`);
    const xpPct = Math.max(0, Math.min(100, (s.xp / s.xpNeeded) * 100));
    const xpBar = document.getElementById('xp-bar');
    if (xpBar) xpBar.style.width = xpPct + '%';
    setEl('xp-text', `${num(s.xp)} / ${num(s.xpNeeded)}`);
    updateLevelRing(xpPct);

    const hpBar = document.getElementById('hp-bar');
    if (hpBar) hpBar.style.width = Math.max(0, Math.min(100, (s.hp / s.maxHp) * 100)) + '%';
    setEl('hp-text', `${num(s.hp)} / ${num(s.maxHp)}`);
    const mpBar = document.getElementById('mp-bar');
    if (mpBar) mpBar.style.width = Math.max(0, Math.min(100, (s.mp / s.maxMp) * 100)) + '%';
    setEl('mp-text', `${num(s.mp)} / ${num(s.maxMp)}`);

    setEl('stat-wins', num(s.wins));
    setEl('stat-losses', num(s.losses));

    const v = serverView;
    if (v) {
        setEl('stat-rank', '#' + v.rank);
        setEl('char-power', (v.combat_power || 0).toLocaleString());
        setEl('char-atk', v.attack);
        setEl('char-def', v.defense);
        setEl('char-mag', v.magic);
        setEl('char-spd', v.speed);
        setEl('char-lck', v.luck);
        setEl('char-crit', v.critical_chance + '%');
    }
}

const EVENT_NOTIF = { level_up: 'level', achievement: 'gift', quest: 'quest', title: 'gift', rank: 'quest', boss: 'battle' };
const EVENT_ICON  = { level_up: '⭐', achievement: '🏆', quest: '📜', title: '🎖️', rank: '🛡️', boss: '💀' };

function announceEvents(events) {
    (events || []).forEach((ev, i) => {
        addNotification(EVENT_NOTIF[ev.type] || 'level',
            ev.type === 'level_up' ? 'Level up!' : ev.type === 'quest' ? 'Quest complete' : 'Achievement unlocked',
            ev.text);
        // The first toast belongs to the action itself; stagger the extras.
        setTimeout(() => showToast(`${EVENT_ICON[ev.type] || '✨'} ${ev.text}`), 1400 * (i + 1));
    });
}

// ════════════════════════════════════════════════════════════════════
// MINI GAME — Spirit Catcher
// ════════════════════════════════════════════════════════════════════
const spirit = {
    running: false, score: 0, timeLeft: 0, last: -1,
    tick: null, spawn: null, hide: null, best: 0
};
const SPIRIT_SECONDS = 20;

function setupSpiritGame() {
    const root = document.getElementById('miniGame');
    const grid = document.getElementById('mgGrid');
    if (!root || !grid) return;

    try { spirit.best = Number(localStorage.getItem('rpgGhostSpiritBest')) || 0; } catch { /* ignore */ }
    setEl('mgBest', spirit.best);

    for (let i = 0; i < 9; i++) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'mg-cell';
        cell.setAttribute('aria-label', 'Spirit spot ' + (i + 1));
        cell.addEventListener('click', () => {
            if (!spirit.running || !cell.classList.contains('ghost')) return;
            cell.classList.remove('ghost');
            cell.classList.add('caught');
            setTimeout(() => cell.classList.remove('caught'), 180);
            spirit.score++;
            setEl('mgScore', spirit.score);
            spawnSpirit(true);
        });
        grid.appendChild(cell);
    }

    document.getElementById('miniGameFab')?.addEventListener('click', () => root.classList.toggle('is-open'));
    document.getElementById('miniGameClose')?.addEventListener('click', () => root.classList.remove('is-open'));
    document.getElementById('mgStart')?.addEventListener('click', startSpiritGame);
}

function clearSpiritBoard() {
    document.querySelectorAll('#mgGrid .mg-cell').forEach(c => c.classList.remove('ghost', 'caught'));
}

function spawnSpirit(immediate = false) {
    if (!spirit.running) return;
    clearTimeout(spirit.spawn); clearTimeout(spirit.hide);
    clearSpiritBoard();

    const show = () => {
        if (!spirit.running) return;
        const cells = document.querySelectorAll('#mgGrid .mg-cell');
        let i;
        do { i = rand(0, cells.length - 1); } while (i === spirit.last);
        spirit.last = i;
        cells[i].classList.add('ghost');
        const life = Math.max(550, 1000 - (SPIRIT_SECONDS - spirit.timeLeft) * 25);
        spirit.hide = setTimeout(() => { clearSpiritBoard(); spawnSpirit(); }, life);
    };
    spirit.spawn = setTimeout(show, immediate ? 120 : rand(150, 350));
}

function startSpiritGame() {
    if (spirit.running) return;
    // The server timestamps the round so the reward can't be claimed without playing it.
    fetch('/api/game/spirit/start', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    spirit.running  = true;
    spirit.score    = 0;
    spirit.timeLeft = SPIRIT_SECONDS;
    spirit.last     = -1;
    setEl('mgScore', 0);
    setEl('mgTime', spirit.timeLeft);
    setEl('mgMsg', 'Tap the ghosts before they vanish!');
    const startBtn = document.getElementById('mgStart');
    if (startBtn) { startBtn.disabled = true; startBtn.textContent = 'Playing…'; }

    spirit.tick = setInterval(() => {
        spirit.timeLeft--;
        setEl('mgTime', spirit.timeLeft);
        if (spirit.timeLeft <= 0) endSpiritGame();
    }, 1000);
    spawnSpirit(true);
}

function endSpiritGame() {
    spirit.running = false;
    clearInterval(spirit.tick); clearTimeout(spirit.spawn); clearTimeout(spirit.hide);
    clearSpiritBoard();

    const score = spirit.score;
    const gold  = score * 3;
    const xp    = score * 2;
    if (score > spirit.best) {
        spirit.best = score;
        setEl('mgBest', score);
        try { localStorage.setItem('rpgGhostSpiritBest', String(score)); } catch { /* ignore */ }
    }

    const startBtn = document.getElementById('mgStart');
    if (startBtn) { startBtn.disabled = false; startBtn.textContent = 'Play again'; }

    if (score > 0 && simState) {
        setEl('mgMsg', `Caught ${score}! Claiming your reward...`);
        submitSpiritScore(score);
    } else {
        setEl('mgMsg', 'No ghosts caught. Try again!');
    }
}

async function submitSpiritScore(score) {
    try {
        const res = await fetch('/api/game/spirit', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ score })
        });
        const d = await res.json().catch(() => ({}));
        if (!d.ok) { setEl('mgMsg', d.error || 'Reward could not be claimed.'); return; }
        setEl('mgMsg', d.message);
        showToast(`👻 ${d.message}`);
        applyServerState(d.state);
        announceEvents(d.events);
        if (currentUser && currentUser.discord_id) loadLeaderboard();
    } catch (e) {
        console.error(e);
        setEl('mgMsg', 'Could not reach the server.');
    }
}

function placeBid() {
    window.location.href = '/auction';
}

// ════════════════════════════════════════════════════════════════════
// TOAST
// ════════════════════════════════════════════════════════════════════
function showToast(message, isError = false) {
    const toast   = document.getElementById('toast');
    const msgEl   = document.getElementById('toast-message');
    const iconEl  = toast?.querySelector('i');
    if (!toast || !msgEl) return;

    msgEl.textContent = message;
    toast.style.borderLeftColor = isError ? '#ef4444' : 'var(--dash-teal)';
    if (iconEl) iconEl.style.color = isError ? '#ef4444' : 'var(--spectral-teal)';

    const old = toast.querySelector('.toast-progress');
    if (old) old.remove();
    const bar = document.createElement('div');
    bar.className = 'toast-progress';
    toast.appendChild(bar);

    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 3500);
}

function setEl(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
}
document.getElementById('logoutBtn')?.addEventListener('click', logout);
