/**
 * Pyrolysis ERP Dashboard Engine
 * Handles Admin, Production Employee, Accountant, and Buyer views seamlessly.
 */

document.addEventListener('DOMContentLoaded', () => {
    let _lastRoute = null;
    let _lastAuth = null;

    const findMainContent = () => {
        return document.getElementById('root') || document.querySelector('.main-content') || document.querySelector('main') || document.body;
    };

    const updateView = () => {
        const isDashboardRoute = window.location.pathname === '/' || window.location.pathname === '/index.html';
        const mainContent = findMainContent();
        
        if (!mainContent) return;

        const token = localStorage.getItem('token');
        const userRole = window.bizHelpers ? window.bizHelpers.getUserRole() : null;
        const isAuthenticated = !!(token && userRole);

        // 1. Unauthenticated Route Guard: show login/register only
        if (!isAuthenticated) {
            const appHeader = document.getElementById('app-header') || document.querySelector('header');
            if (appHeader) appHeader.style.display = 'none';

            let authView = document.getElementById('erp-auth-view');
            if (!authView || _lastAuth !== false) {
                mainContent.innerHTML = '';
                const authContainer = document.createElement('div');
                authContainer.id = 'erp-auth-view';
                mainContent.appendChild(authContainer);
                renderAuthModal(authContainer);
            }
            _lastAuth = false;
            _lastRoute = window.location.pathname;
            return;
        }

        // 2. Authenticated Flow: show header and populate nav
        const appHeader = document.getElementById('app-header') || document.querySelector('header');
        if (appHeader) appHeader.style.display = 'flex';
        if (window.bizHelpers && window.bizHelpers.buildNav) {
            window.bizHelpers.buildNav();
        }

        if (!isDashboardRoute) {
            const erpDash = document.getElementById('erp-dashboard');
            if (erpDash) erpDash.style.display = 'none';
            _lastRoute = window.location.pathname;
            _lastAuth = true;
            return;
        }

        let erpDash = document.getElementById('erp-dashboard');
        if (!erpDash || _lastAuth !== true) {
            mainContent.innerHTML = '';
            hijackDashboard(mainContent);
            erpDash = document.getElementById('erp-dashboard');
        } else if (_lastRoute !== window.location.pathname) {
            erpDash.style.display = 'block';
            if (userRole === 'Admin' || userRole === 'Accountant') {
                loadDashboardData();
            }
        }

        _lastAuth = true;
        _lastRoute = window.location.pathname;
        if (erpDash) erpDash.style.display = 'block';
    };

    // Initial check
    updateView();

    // Persistent observer to handle route changes
    const observer = new MutationObserver(() => {
        const token = localStorage.getItem('token');
        const userRole = window.bizHelpers ? window.bizHelpers.getUserRole() : null;
        const isAuthenticated = !!(token && userRole);
        if (isAuthenticated !== _lastAuth || window.location.pathname !== _lastRoute) {
            updateView();
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // System Settings: Sales Price Auto-fill
    let cachedPrices = null;
    const fetchPrices = async () => {
        if (cachedPrices) return cachedPrices;
        try {
            const res = await window.bizHelpers.apiRequest('/api/settings');
            if (res && res.data) {
                cachedPrices = {
                    'Oil': res.data.OIL_PRICE || 40,
                    'Carbon Black': res.data.CARBON_PRICE || 35,
                    'Steel': res.data.STEEL_PRICE || 25
                };
            }
        } catch (e) { console.error('Failed to fetch settings for auto-fill', e); }
        return cachedPrices;
    };

    const salesObserver = new MutationObserver(async () => {
        if (window.location.pathname !== '/sales') return;

        const selects = document.querySelectorAll('select.form-control');
        const inputs = document.querySelectorAll('input[type="number"].form-control');
        
        let productSelect = null;
        let priceInput = null;

        selects.forEach(s => {
            if (s.innerHTML.includes('OIL') && s.innerHTML.includes('CARBON BLACK')) {
                productSelect = s;
            }
        });
        inputs.forEach(i => {
            if (i.placeholder === 'Price per Unit' || i.placeholder.includes('Price')) {
                priceInput = i;
            }
        });

        if (productSelect && priceInput && !productSelect.dataset.autoFillBound) {
            productSelect.dataset.autoFillBound = 'true';
            
            productSelect.addEventListener('change', async (e) => {
                const prices = await fetchPrices();
                if (prices && prices[e.target.value]) {
                    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
                    nativeInputValueSetter.call(priceInput, prices[e.target.value]);
                    priceInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
            });

            if (!priceInput.value) {
                const prices = await fetchPrices();
                if (prices && prices[productSelect.value]) {
                    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
                    nativeInputValueSetter.call(priceInput, prices[productSelect.value]);
                    priceInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
            }
        }
    });
    salesObserver.observe(document.body, { childList: true, subtree: true });
});

async function hijackDashboard(mainContent) {
    if (!document.getElementById('flash-container')) {
        const fc = document.createElement('div');
        fc.id = 'flash-container';
        fc.style.cssText = 'position:fixed;top:16px;right:16px;z-index:9999;display:flex;flex-direction:column;gap:8px;';
        document.body.appendChild(fc);
    }

    const userRole = window.bizHelpers ? window.bizHelpers.getUserRole() : null;
    if (!userRole) return;

    // ── Production Employee: Direct to Operational Workplace (No Dashboard) ─
    if (userRole === 'Production Employee') {
        window.location.replace('/reports.html');
        return;
    }

    const dashboardContainer = document.createElement('div');
    dashboardContainer.id = 'erp-dashboard';
    dashboardContainer.style.padding = '0';
    mainContent.appendChild(dashboardContainer);

    // ── Buyer Portal: Commodity Procurement Only (No Plant Dashboard) ─────────
    if (userRole === 'Buyer') {
        renderBuyerPortal(dashboardContainer);
        return;
    }

    // ── Accountant Direct to Invoices if on root ─────────────────────────────
    if (userRole === 'Accountant') {
        window.location.replace('/invoice.html');
        return;
    }

    // ── Admin Executive ERP Dashboard ─────────────────────────────────────────
    dashboardContainer.innerHTML = `
    <div class="page-container" style="max-width: 1720px; width: 98%; margin: 0 auto; padding: 12px 18px 24px;">

        <!-- Header Controls Bar -->
        <div class="page-header" style="margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px;">
            <div>
                <h1 style="font-size: 1.35rem; font-weight: 700; margin: 0; color: #f8fafc; display: flex; align-items: center; gap: 8px;">
                    <span>🏭</span> Plant Operations &amp; Financial Telemetry
                </h1>
                <p style="color: var(--text-dim); font-size: 0.82rem; margin: 2px 0 0;">Real-time production telemetry, commodity inventory, and verified financial performance.</p>
            </div>

            <div style="display: flex; gap: 10px; align-items: center;">
                <div style="position: relative;" id="search-container">
                    <input type="text" id="erp-search" placeholder="Search invoices, stock, batches..." style="margin: 0; min-width: 240px; padding: 8px 12px; background: rgba(0,0,0,0.35); border: 1px solid var(--border); border-radius: 8px; color: #fff; font-size: 0.84rem;">
                    <div id="search-results" class="glass-panel" style="display: none; position: absolute; top: 100%; left: 0; width: 100%; z-index: 1000; max-height: 300px; overflow-y: auto; margin-top: 5px;"></div>
                </div>
                <div style="position: relative;">
                    <button id="notif-btn" class="btn secondary" style="position: relative; padding: 8px 12px; background: rgba(0,0,0,0.35); border: 1px solid var(--border); cursor: pointer; border-radius: 8px; font-size: 0.85rem;">
                        🔔 <span id="notif-count" style="position: absolute; top: -4px; right: -4px; background: var(--danger); color: white; font-size: 0.65rem; padding: 1px 5px; border-radius: 10px; display: none; font-weight: 700;">0</span>
                    </button>
                    <div id="notif-panel" class="glass-panel" style="display: none; position: absolute; top: 100%; right: 0; width: 320px; z-index: 1000; margin-top: 5px; max-height: 400px; overflow-y: auto;"></div>
                </div>
                <div style="position: relative;">
                    <button id="settings-btn" class="btn secondary" style="padding: 8px 14px; background: rgba(0,0,0,0.35); border: 1px solid var(--border); cursor: pointer; border-radius: 8px; font-weight: 600; font-size: 0.84rem;">⚙️ Quick Actions</button>
                    <div id="settings-panel" class="glass-panel" style="display: none; position: absolute; top: 100%; right: 0; width: 230px; z-index: 1000; margin-top: 5px; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
                        <a href="javascript:window.bizHelpers.openPricingModal();" style="display: block; padding: 10px 14px; color: #fbbf24; text-decoration: none; border-bottom: 1px solid var(--border); font-size: 0.84rem; font-weight: 600;">💰 Commodity Pricing</a>
                        <a href="javascript:window.bizHelpers.openSettingsModal();" style="display: block; padding: 10px 14px; color: var(--text); text-decoration: none; border-bottom: 1px solid var(--border); font-size: 0.84rem;">⚙️ Plant Stock Limits</a>
                        <a href="/reports.html" style="display: block; padding: 10px 14px; color: var(--text); text-decoration: none; border-bottom: 1px solid var(--border); font-size: 0.84rem;">📄 Export Reports</a>
                        <a href="/analytics.html" style="display: block; padding: 10px 14px; color: var(--text); text-decoration: none; border-bottom: 1px solid var(--border); font-size: 0.84rem;">📈 Margins Analytics</a>
                        <a href="/users.html" style="display: block; padding: 10px 14px; color: var(--text); text-decoration: none; border-bottom: 1px solid var(--border); font-size: 0.84rem;">👥 User Management</a>
                        <a href="/invoice.html" style="display: block; padding: 10px 14px; color: var(--text); text-decoration: none; font-size: 0.84rem;">📑 Invoices</a>
                    </div>
                </div>
            </div>
        </div>

        <!-- Compact Alerts Strip -->
        <div id="alerts-container" style="margin-bottom: 12px; display: none; flex-direction: column; gap: 8px;"></div>

        <!-- Top Telemetry & Performance Row (4 Cards) -->
        <div class="grid grid-4" style="gap: 12px; margin-bottom: 12px;">
            <div class="card" style="display: flex; flex-direction: column; justify-content: space-between; padding: 14px 16px; margin: 0; background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                    <h3 style="margin: 0; color: var(--text-dim); font-size: 0.73rem; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 600;">Production Today</h3>
                    <span style="font-size: 1.1rem; opacity: 0.85;">🏭</span>
                </div>
                <div id="production-today" style="font-size: 1.35rem; font-weight: 700; color: #fff; letter-spacing: -0.01em; margin-bottom: 2px;">Loading...</div>
                <div style="font-size: 0.72rem; color: var(--text-dim);">Daily batch processing volume</div>
            </div>
            <div class="card" style="display: flex; flex-direction: column; justify-content: space-between; padding: 14px 16px; margin: 0; background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                    <h3 style="margin: 0; color: var(--text-dim); font-size: 0.73rem; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 600;">Average Yield Efficiency</h3>
                    <span style="font-size: 1.1rem; opacity: 0.85;">📈</span>
                </div>
                <div id="avg-yield" style="font-size: 1.35rem; font-weight: 700; color: #38bdf8; letter-spacing: -0.01em; margin-bottom: 2px;">Loading...</div>
                <div style="font-size: 0.72rem; color: var(--text-dim);">All-time batch output ratio</div>
            </div>
            <div class="card" style="display: flex; flex-direction: column; justify-content: space-between; padding: 14px 16px; margin: 0; background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                    <h3 style="margin: 0; color: var(--text-dim); font-size: 0.73rem; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 600;">Total Invoice Revenue</h3>
                    <span style="font-size: 1.1rem; opacity: 0.85;">💰</span>
                </div>
                <div id="kpi-revenue" style="font-size: 1.35rem; font-weight: 700; color: #60a5fa; letter-spacing: -0.01em; margin-bottom: 2px;">Loading...</div>
                <div style="font-size: 0.72rem; color: var(--text-dim);">Cumulative billed revenue</div>
            </div>
            <div class="card" style="display: flex; flex-direction: column; justify-content: space-between; padding: 14px 16px; margin: 0; background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                    <h3 style="margin: 0; color: var(--text-dim); font-size: 0.73rem; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 600;">Net Profit</h3>
                    <span style="font-size: 1.1rem; opacity: 0.85;">📈</span>
                </div>
                <div id="kpi-profit" style="font-size: 1.35rem; font-weight: 700; color: #4ade80; letter-spacing: -0.01em; margin-bottom: 2px;">Loading...</div>
                <div style="font-size: 0.72rem; color: var(--text-dim);">Operating net margin</div>
            </div>
        </div>

        <!-- Material Stock KPI Grid (4 Columns) -->
        <div class="grid grid-4" id="kpi-grid" style="gap: 12px; margin-bottom: 14px;">
            <div class="card" style="text-align: center; color: var(--text-dim); padding: 20px; margin: 0;">Loading Stock KPIs...</div>
        </div>

        <!-- Bottom Data Panels: Top Customers, Inventory Summary, Recent Activity -->
        <div class="grid grid-3" style="gap: 12px; margin-bottom: 0;">
            <div class="glass-panel" style="padding: 1.1rem; margin: 0; background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px;">
                <h3 style="margin-bottom: 10px; color: var(--text-secondary); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 700;">Top Customers</h3>
                <div id="top-customers-list">Loading...</div>
            </div>
            <div class="glass-panel" style="padding: 1.1rem; margin: 0; background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px;" id="tyre-stock">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
                    <h3 style="margin: 0; color: var(--text-secondary); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 700;">Material Inventory Summary</h3>
                    <button id="toggle-stock-form-btn" style="padding: 3px 8px; font-size: 0.72rem; background: rgba(59,130,246,0.2); color: #93c5fd; border: 1px solid rgba(59,130,246,0.4); border-radius: 4px; cursor: pointer; font-weight: 600;">➕ Add Tyre Stock</button>
                </div>
                <div id="stock-intake-form-wrap" style="display: none; margin-bottom: 10px; padding: 12px; background: rgba(0,0,0,0.3); border-radius: 8px; border: 1px solid var(--border);">
                    <form id="stock-intake-form">
                        <div style="margin-bottom: 8px;">
                            <label style="font-size: 0.72rem; color: var(--text-dim); display: block; margin-bottom: 3px;">Material Type</label>
                            <input type="text" id="si-type" value="Tyres" required style="width: 100%; padding: 6px 10px; background: rgba(0,0,0,0.4); border: 1px solid var(--border); color: #fff; border-radius: 4px; box-sizing: border-box; font-size: 0.8rem; margin-bottom: 0;">
                        </div>
                        <div style="margin-bottom: 8px;">
                            <label style="font-size: 0.72rem; color: var(--text-dim); display: block; margin-bottom: 3px;">Weight Received (kg)</label>
                            <input type="number" id="si-weight" placeholder="e.g. 5000" min="1" required style="width: 100%; padding: 6px 10px; background: rgba(0,0,0,0.4); border: 1px solid var(--border); color: #fff; border-radius: 4px; box-sizing: border-box; font-size: 0.8rem; margin-bottom: 0;">
                        </div>
                        <div style="margin-bottom: 10px;">
                            <label style="font-size: 0.72rem; color: var(--text-dim); display: block; margin-bottom: 3px;">Receipt Date</label>
                            <input type="date" id="si-date" required style="width: 100%; padding: 6px 10px; background: rgba(0,0,0,0.4); border: 1px solid var(--border); color: #fff; border-radius: 4px; box-sizing: border-box; font-size: 0.8rem; margin-bottom: 0;">
                        </div>
                        <button type="submit" id="si-submit-btn" style="width: 100%; padding: 7px; font-size: 0.78rem; font-weight: 600; background: #3b82f6; color: white; border: none; border-radius: 4px; cursor: pointer;">Record Tyre Intake</button>
                    </form>
                </div>
                <div id="inventory-summary">Loading...</div>
            </div>
            <div class="glass-panel" style="padding: 1.1rem; margin: 0; background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px;">
                <h3 style="margin-bottom: 10px; color: var(--text-secondary); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 700;">Recent Activity</h3>
                <div id="recent-activity-list">Loading...</div>
            </div>
        </div>
    </div>
    `;

    setupInteractions();
    await loadDashboardData();
}

function setupInteractions() {
    const notifBtn = document.getElementById('notif-btn');
    const notifPanel = document.getElementById('notif-panel');
    const settingsBtn = document.getElementById('settings-btn');
    const settingsPanel = document.getElementById('settings-panel');
    const searchInput = document.getElementById('erp-search');
    const searchResults = document.getElementById('search-results');

    if (notifBtn && notifPanel) {
        notifBtn.onclick = (e) => {
            e.stopPropagation();
            notifPanel.style.display = notifPanel.style.display === 'none' ? 'block' : 'none';
            if (settingsPanel) settingsPanel.style.display = 'none';
        };
    }

    if (settingsBtn && settingsPanel) {
        settingsBtn.onclick = (e) => {
            e.stopPropagation();
            settingsPanel.style.display = settingsPanel.style.display === 'none' ? 'block' : 'none';
            if (notifPanel) notifPanel.style.display = 'none';
        };
    }

    // Toggle stock intake form
    const toggleStockBtn = document.getElementById('toggle-stock-form-btn');
    const stockFormWrap = document.getElementById('stock-intake-form-wrap');
    if (toggleStockBtn && stockFormWrap) {
        toggleStockBtn.onclick = () => {
            const isHidden = stockFormWrap.style.display === 'none';
            stockFormWrap.style.display = isHidden ? 'block' : 'none';
            toggleStockBtn.textContent = isHidden ? '✖ Close Form' : '➕ Add Tyre Stock';
            if (isHidden) {
                const dateInp = document.getElementById('si-date');
                if (dateInp && !dateInp.value) dateInp.value = new Date().toISOString().slice(0, 10);
            }
        };
    }

    // Handle stock intake submit
    const stockForm = document.getElementById('stock-intake-form');
    if (stockForm) {
        stockForm.onsubmit = async (e) => {
            e.preventDefault();
            const type = document.getElementById('si-type').value;
            const weight = parseFloat(document.getElementById('si-weight').value);
            const date = document.getElementById('si-date').value;
            const submitBtn = document.getElementById('si-submit-btn');
            submitBtn.disabled = true;
            submitBtn.textContent = 'Saving...';
            try {
                await window.bizHelpers.apiRequest('/api/inventory', {
                    method: 'POST',
                    body: { type, weight, date }
                });
                window.bizHelpers.createFlash(`Recorded ${weight} kg tyre intake!`, 'success');
                stockFormWrap.style.display = 'none';
                toggleStockBtn.textContent = '➕ Add Tyre Stock';
                document.getElementById('si-weight').value = '';
                await loadDashboardData();
            } catch (err) {
                window.bizHelpers.createFlash(err.message || 'Failed to record intake', 'error');
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = 'Record Tyre Intake';
            }
        };
    }

    if (searchInput && searchResults) {
        let debounceTimer;
        searchInput.oninput = (e) => {
            clearTimeout(debounceTimer);
            const query = e.target.value.trim();
            if (!query) {
                searchResults.style.display = 'none';
                return;
            }
            debounceTimer = setTimeout(async () => {
                try {
                    const [invoices, batches] = await Promise.all([
                        window.bizHelpers.apiRequest('/api/invoices').catch(() => ({ data: [] })),
                        window.bizHelpers.apiRequest('/api/batches').catch(() => ({ data: [] }))
                    ]);

                    const invList = (invoices.invoices || invoices.data || []).filter(i => 
                        (i.invoice_number && i.invoice_number.toLowerCase().includes(query.toLowerCase())) ||
                        (i.customer_name && i.customer_name.toLowerCase().includes(query.toLowerCase()))
                    );

                    const batchList = (batches.batches || batches.data || []).filter(b =>
                        (b.batch_number && b.batch_number.toLowerCase().includes(query.toLowerCase()))
                    );

                    let html = '';
                    if (invList.length === 0 && batchList.length === 0) {
                        html = '<div style="padding: 10px; color: var(--text-dim); font-size: 0.8rem;">No matching records found</div>';
                    } else {
                        invList.slice(0, 4).forEach(i => {
                            html += `
                                <a href="/invoice.html" style="display: flex; justify-content: space-between; padding: 8px 12px; border-bottom: 1px solid var(--border); color: var(--text); text-decoration: none; font-size: 0.8rem;">
                                    <span>📑 ${i.invoice_number} <small style="color: var(--text-dim)">(${i.customer_name || 'Client'})</small></span>
                                    <strong style="color: var(--accent)">₹${Number(i.total_amount || 0).toLocaleString('en-IN')}</strong>
                                </a>
                            `;
                        });
                        batchList.slice(0, 4).forEach(b => {
                            html += `
                                <a href="/reports.html#factory-logs" style="display: flex; justify-content: space-between; padding: 8px 12px; border-bottom: 1px solid var(--border); color: var(--text); text-decoration: none; font-size: 0.8rem;">
                                    <span>🏭 ${b.batch_number} <small style="color: var(--text-dim)">(${b.status})</small></span>
                                    <strong style="color: #38bdf8">${b.input_tyres} kg</strong>
                                </a>
                            `;
                        });
                    }

                    searchResults.innerHTML = html;
                    searchResults.style.display = 'block';
                } catch (err) {
                    console.error('Search error', err);
                }
            }, 300);
        };
    }

    document.onclick = () => {
        if (notifPanel) notifPanel.style.display = 'none';
        if (settingsPanel) settingsPanel.style.display = 'none';
        if (searchResults) searchResults.style.display = 'none';
    };
}

async function loadDashboardData() {
    try {
        const [kpisResp, statsResp] = await Promise.all([
            window.bizHelpers.apiRequest('/api/dashboard/production-kpis').catch(e => {
                console.error("Failed to load production KPIs:", e);
                return null;
            }),
            window.bizHelpers.apiRequest('/api/dashboard/stats').catch(e => {
                console.error("Failed to load stats:", e);
                return null;
            })
        ]);

        const kpis = kpisResp?.data || kpisResp || {};
        const stats = statsResp || {};

        // 1. Alerts Strip & Notifications
        const alertsContainer = document.getElementById('alerts-container');
        const notifPanel = document.getElementById('notif-panel');
        const notifCount = document.getElementById('notif-count');

        if (stats && stats.alerts && stats.alerts.list && stats.alerts.list.length > 0) {
            if (notifCount) {
                notifCount.textContent = stats.alerts.list.length;
                notifCount.style.display = 'inline-block';
            }

            if (alertsContainer) {
                alertsContainer.style.display = 'flex';
                alertsContainer.innerHTML = stats.alerts.list.slice(0, 2).map(a => `
                    <div style="background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.25); border-radius: 10px; padding: 10px 16px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;">
                        <div style="display: flex; align-items: center; gap: 10px;">
                            <span style="font-size: 1.1rem;">⚠️</span>
                            <span style="background: rgba(239, 68, 68, 0.2); color: #fca5a5; font-size: 0.72rem; font-weight: 700; padding: 2px 7px; border-radius: 4px; text-transform: uppercase;">${a.type}</span>
                            <span style="font-size: 0.83rem; color: #f1f5f9; font-weight: 500;">${a.message}</span>
                        </div>
                        <a href="${window.bizHelpers.getAlertAction(a).href}" class="btn small" style="background: rgba(255,255,255,0.08); color: #fff; border: 1px solid rgba(255,255,255,0.15); text-decoration: none; font-size: 0.78rem; padding: 4px 12px; border-radius: 6px; font-weight: 600; display: inline-flex; align-items: center; gap: 4px;">
                            ${window.bizHelpers.getAlertAction(a).label} &rarr;
                        </a>
                    </div>
                `).join('');
            }

            if (notifPanel) {
                notifPanel.innerHTML = stats.alerts.list.map(a => `
                    <div style="padding: 12px; border-bottom: 1px solid var(--border);">
                        <div style="margin-bottom: 8px;"><strong style="color: var(--danger);">${a.type}</strong>: ${a.message}</div>
                        <a href="${window.bizHelpers.getAlertAction(a).href}" style="padding: 4px 10px; font-size: 0.75rem; text-decoration: none; background: var(--accent); color: white; border-radius: 4px;">${window.bizHelpers.getAlertAction(a).label}</a>
                    </div>
                `).join('');
            }
        } else {
            if (alertsContainer) alertsContainer.style.display = 'none';
            if (notifPanel) notifPanel.innerHTML = '<div style="padding: 12px; color: var(--text-dim);">No active notifications.</div>';
        }

        // 2. Production Today & Yield & Revenue & Profit
        const ptEl = document.getElementById('production-today');
        const ayEl = document.getElementById('avg-yield');
        const revEl = document.getElementById('kpi-revenue');
        const profEl = document.getElementById('kpi-profit');

        const batchesToday = kpis?.today?.batches || 0;
        if (ptEl) ptEl.textContent = `${batchesToday} Batches Today`;
        if (ayEl) ayEl.textContent = `${kpis?.allTime?.avgYield || 0}%`;
        if (revEl) revEl.textContent = `₹ ${Number(stats?.summary?.totalRevenue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        if (profEl) profEl.textContent = `₹ ${Number(stats?.summary?.netProfit || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

        // 3. Material Stock KPI Cards (4 Cards)
        const kpiGrid = document.getElementById('kpi-grid');
        if (kpiGrid) {
            kpiGrid.innerHTML = `
                ${renderKPICard('Tyres in Hand',               stats?.summary?.currentStock ?? kpis?.stock?.tyres,       kpis?.thisMonth?.tyres,   'kg', '🚚')}
                ${renderKPICard('Pyrolysis Oil Stock',         stats?.summary?.currentOilStock ?? kpis?.stock?.oil,      kpis?.thisMonth?.oil,     'L',  '🛢️')}
                ${renderKPICard('Carbon Black Stock',          stats?.summary?.currentCarbonStock ?? kpis?.stock?.carbon, kpis?.thisMonth?.carbon,  'kg', '🏭')}
                ${renderKPICard('Recovered Steel Wire Stock',  stats?.summary?.currentSteelStock ?? kpis?.stock?.steel,   kpis?.thisMonth?.steel,   'kg', '⚙️')}
            `;
        }

        // 4. Top Customers
        const custContainer = document.getElementById('top-customers-list');
        if (custContainer) {
            if (stats && stats.strategy && stats.strategy.topBuyers && stats.strategy.topBuyers.length > 0) {
                custContainer.innerHTML = stats.strategy.topBuyers.map(b => `
                    <div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,0.06); font-size: 0.85rem;">
                        <span style="color: #e2e8f0; font-weight: 500;">${b.buyer}</span>
                        <strong style="color: var(--success);">₹${Number(b.total_profit || 0).toLocaleString('en-IN')}</strong>
                    </div>
                `).join('');
            } else {
                custContainer.innerHTML = '<div style="color: var(--text-dim); font-size: 0.82rem; padding: 12px 0;">No sales data available.</div>';
            }
        }

        // 5. Inventory Summary
        const invSummContainer = document.getElementById('inventory-summary');
        if (invSummContainer) {
            const tyreVal = stats?.summary?.currentStock ?? kpis?.stock?.tyres;
            const oilVal = stats?.summary?.currentOilStock ?? kpis?.stock?.oil;
            const carbonVal = stats?.summary?.currentCarbonStock ?? kpis?.stock?.carbon;
            const steelVal = stats?.summary?.currentSteelStock ?? kpis?.stock?.steel;

            invSummContainer.innerHTML = `
                <div style="display: flex; flex-direction: column; gap: 8px;">
                    <div style="display: flex; justify-content: space-between; padding: 7px 0; border-bottom: 1px solid rgba(255,255,255,0.06); font-size: 0.83rem;">
                        <span style="color: var(--text-secondary);">Tyres in Hand</span>
                        <strong style="color: #fff;">${Number(tyreVal || 0).toLocaleString('en-IN')} kg</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between; padding: 7px 0; border-bottom: 1px solid rgba(255,255,255,0.06); font-size: 0.83rem;">
                        <span style="color: var(--text-secondary);">Pyrolysis Oil Stock</span>
                        <strong style="color: #fff;">${Number(oilVal || 0).toLocaleString('en-IN')} L</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between; padding: 7px 0; border-bottom: 1px solid rgba(255,255,255,0.06); font-size: 0.83rem;">
                        <span style="color: var(--text-secondary);">Carbon Black Stock</span>
                        <strong style="color: #fff;">${Number(carbonVal || 0).toLocaleString('en-IN')} kg</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between; padding: 7px 0; font-size: 0.83rem;">
                        <span style="color: var(--text-secondary);">Recovered Steel Wire Stock</span>
                        <strong style="color: #fff;">${Number(steelVal || 0).toLocaleString('en-IN')} kg</strong>
                    </div>
                </div>
            `;
        }

        // 6. Dynamic Recent Activity
        const recentContainer = document.getElementById('recent-activity-list');
        if (recentContainer) {
            try {
                const [batchResp, invResp, expResp, stockResp, salesResp] = await Promise.all([
                    window.bizHelpers.apiRequest('/api/batches').catch(() => ({ data: [] })),
                    window.bizHelpers.apiRequest('/api/invoices').catch(() => ({ data: [] })),
                    window.bizHelpers.apiRequest('/api/expenses').catch(() => ({ data: [] })),
                    window.bizHelpers.apiRequest('/api/inventory').catch(() => ({ data: [] })),
                    window.bizHelpers.apiRequest('/api/sales').catch(() => ({ data: [] })),
                ]);
                const batches  = (batchResp?.batches   || batchResp?.data   || []).slice(0, 3);
                const invoices = (invResp?.invoices    || invResp?.data    || []).slice(0, 2);
                const expenses = (expResp?.expenses    || expResp?.data    || []).slice(0, 2);
                const stock    = (stockResp?.inventory || stockResp?.data  || []).slice(0, 2);
                const sales    = (salesResp?.sales     || salesResp?.data  || []).slice(0, 3);

                const activities = [
                    ...batches.map(b  => ({ icon: '🏭', text: `Batch ${b.batch_number} — ${b.status}`, date: b.date || b.created_at })),
                    ...invoices.map(i => ({ icon: '📄', text: `Invoice ${i.invoice_number} — ${i.payment_status}`, date: i.invoice_date || i.created_at })),
                    ...expenses.map(e => ({ icon: '💸', text: `Expense: ${e.type} (₹${Number(e.amount || 0).toLocaleString('en-IN')})`, date: e.date || e.created_at })),
                    ...stock.map(s    => ({ icon: '📦', text: `Stock In: ${Number(s.weight || 0).toLocaleString('en-IN')} kg`, date: s.date || s.created_at })),
                    ...sales.map(s   => ({ icon: '🛒', text: `Sale: ${s.product_type} — ${Number(s.quantity || 0).toLocaleString('en-IN')} units to ${s.buyer}`, date: s.date || s.created_at })),
                ].sort((a, b) => new Date(b.date || Date.now()) - new Date(a.date || Date.now())).slice(0, 8);

                if (activities.length === 0) {
                    recentContainer.innerHTML = '<div style="color: var(--text-secondary); font-size: 0.82rem; padding: 12px 0;">No recent activity found.</div>';
                } else {
                    recentContainer.innerHTML = activities.map(a => `
                        <div style="padding: 7px 0; border-bottom: 1px solid rgba(255,255,255,0.06); display: flex; align-items: center; gap: 8px; font-size: 0.82rem;">
                            <span style="font-size: 0.95rem;">${a.icon}</span>
                            <div style="flex: 1; min-width: 0;">
                                <div style="color: #e2e8f0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${a.text}</div>
                                <div style="font-size: 0.72rem; color: var(--text-secondary);">${a.date}</div>
                            </div>
                        </div>
                    `).join('');
                }
            } catch (e) {
                console.error('Recent Activity error:', e);
                recentContainer.innerHTML = '<div style="color: var(--text-secondary); font-size: 0.82rem;">Could not load activity.</div>';
            }
        }

    } catch (e) {
        console.error("Dashboard Load Error", e);
        window.bizHelpers.createFlash("Failed to load dashboard data", "error");
    }
}

function renderKPICard(title, total, thisMonthValue, unit, icon) {
    let formattedTotal = total;
    let formattedSub = thisMonthValue;
    const isNegative = Number(total || 0) < 0;
    if (unit === '₹') {
        formattedTotal = Number(total || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        formattedSub = Number(thisMonthValue || 0).toLocaleString('en-IN');
    } else {
        formattedTotal = Number(total || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 });
        formattedSub = Number(thisMonthValue || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 });
    }

    const isRevenueOrProfit = title === 'Total Invoice Revenue' || title === 'Net Profit';

    return `
        <div class="card" style="display: flex; flex-direction: column; justify-content: space-between; padding: 16px 18px; margin: 0; background: ${isNegative ? 'rgba(239, 68, 68, 0.08)' : 'rgba(15, 23, 42, 0.65)'}; border: 1px solid ${isNegative ? 'rgba(239, 68, 68, 0.35)' : 'rgba(255,255,255,0.08)'}; border-radius: 12px; transition: border-color 0.2s;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                <h3 style="margin: 0; color: var(--text-dim); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 600;">${title}</h3>
                <span style="font-size: 1.1rem; opacity: 0.85;">${icon}</span>
            </div>
            <div style="font-size: 1.45rem; font-weight: 700; color: ${isNegative ? '#f87171' : (isRevenueOrProfit ? (title === 'Net Profit' ? '#4ade80' : '#60a5fa') : '#fff')}; letter-spacing: -0.01em; margin-bottom: 2px;">
                ${unit === '₹' ? '₹ ' : ''}${formattedTotal} ${unit !== '₹' ? unit : ''}
            </div>
            ${isNegative ? 
              `<div style="font-size: 0.72rem; color: #fca5a5; font-weight: 600;">⚠️ Data Gap: Unrecorded intake / Deficit</div>` 
              : (thisMonthValue !== undefined && !isRevenueOrProfit ? 
                `<div style="font-size: 0.75rem; color: var(--success); font-weight: 500;">+${formattedSub} ${unit} this month</div>` 
                : `<div style="font-size: 0.75rem; color: var(--text-dim);">${isRevenueOrProfit ? 'Financial position snapshot' : 'All-time volume snapshot'}</div>`)}
        </div>
    `;
}

async function renderBuyerPortal(container) {
    let buyerName = 'Valued Buyer';
    const userStr = localStorage.getItem('user');
    if (userStr) {
        try {
            const u = JSON.parse(userStr);
            if (u && (u.name || u.email)) {
                buyerName = u.name || u.email.split('@')[0];
            }
        } catch (_) {}
    }

    container.innerHTML = `
    <div class="buyer-container">
        <!-- 1. Enterprise Hero & Welcome Banner -->
        <div class="buyer-hero-card">
            <div>
                <span class="buyer-hero-badge">Industrial Commodity Procurement</span>
                <h1 class="buyer-hero-title">Welcome, ${buyerName}</h1>
                <p class="buyer-hero-desc">
                    Source premium <strong>Pyrolysis Oil</strong>, <strong>Carbon Black</strong>, and <strong>Recovered Steel Wire</strong> directly from Harit Mangal Industries (Antri, Gwalior). Benefit from certified computerized weighbridge slips, transparent live market rates, and direct plant-gate dispatch.
                </p>
            </div>
            <div style="min-width: 220px; background: rgba(0,0,0,0.3); padding: 16px 20px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.08);">
                <div style="font-size: 0.72rem; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 700;">Plant Supply Status</div>
                <div style="font-size: 1.05rem; font-weight: 700; color: #34d399; margin: 4px 0 6px; display: flex; align-items: center; gap: 6px;">
                    <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #10b981;"></span> Operational &amp; Shipping
                </div>
                <div style="font-size: 0.78rem; color: #cbd5e1;">Harit Mangal Industries • Antri, Gwalior</div>
            </div>
        </div>

        <!-- 2. Slim Trust & Credentials Strip -->
        <div class="buyer-trust-strip">
            <div class="trust-item">
                <span class="trust-icon">🏢</span>
                <span>Direct Plant Supply</span>
            </div>
            <div class="trust-item">
                <span class="trust-icon">🧾</span>
                <span>GST-Compliant Invoicing</span>
            </div>
            <div class="trust-item">
                <span class="trust-icon">⚖️</span>
                <span>Verified Weighbridge Dispatch</span>
            </div>
            <div class="trust-item">
                <span class="trust-icon">⚡</span>
                <span>Transparent Market Rates</span>
            </div>
        </div>

        <!-- 3. Connected How It Works Workflow -->
        <div style="margin-bottom: 32px;">
            <div style="margin-bottom: 14px;">
                <h2 style="font-size: 1.15rem; font-weight: 700; color: #ffffff; margin: 0 0 4px; display: flex; align-items: center; gap: 8px;">
                    <span style="color: #f59e0b;">🔄</span> HOW IT WORKS
                </h2>
                <p style="font-size: 0.8rem; color: #94a3b8; margin: 0;">Sequential procurement workflow from product selection to certified plant-gate weighment and dispatch.</p>
            </div>
            <div class="buyer-pipeline-grid">
                <div class="pipeline-step-card">
                    <div class="step-num-badge">01</div>
                    <div class="step-title"><span>📦</span> Select Commodity</div>
                    <p class="step-desc">Choose Pyrolysis Oil, Carbon Black, or Recovered Steel from the live plant catalog.</p>
                </div>
                <div class="pipeline-step-card">
                    <div class="step-num-badge">02</div>
                    <div class="step-title"><span>📝</span> Place Booking</div>
                    <p class="step-desc">Enter required quantity with instant live rate calculation and indicative GST.</p>
                </div>
                <div class="pipeline-step-card">
                    <div class="step-num-badge">03</div>
                    <div class="step-title"><span>✅</span> Plant Confirmation</div>
                    <p class="step-desc">Harit Mangal dispatch team validates inventory and queues vehicle loading.</p>
                </div>
                <div class="pipeline-step-card">
                    <div class="step-num-badge">04</div>
                    <div class="step-title"><span>🚚</span> Dispatch &amp; Invoice</div>
                    <p class="step-desc">Tanker / truck loading with computerized weighbridge slip and GST tax invoice.</p>
                </div>
            </div>
        </div>

        <!-- 4. Live Commodity Marketplace (Visual Centerpiece) -->
        <div style="margin-bottom: 36px;">
            <div style="display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 16px; flex-wrap: wrap; gap: 10px;">
                <div>
                    <h2 style="font-size: 1.3rem; font-weight: 800; color: #ffffff; margin: 0 0 4px; display: flex; align-items: center; gap: 8px;">
                        <span style="color: #f59e0b;">📊</span> Live Commodity Catalog
                    </h2>
                    <p style="font-size: 0.84rem; color: #94a3b8; margin: 0;">Select any product card below to configure the purchase booking form.</p>
                </div>
                <div style="padding: 4px 12px; background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.3); border-radius: 6px; font-size: 0.74rem; color: #34d399; font-weight: 700; display: inline-flex; align-items: center; gap: 6px; letter-spacing: 0.04em;">
                    <span style="display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #10b981;"></span> LIVE PLANT PRICING
                </div>
            </div>

            <div class="buyer-products-grid" id="buyer-products-container">
                <!-- Product 1: Pyrolysis Oil -->
                <div class="buyer-product-card selected-product" id="card-prod-Oil" data-product="Oil">
                    <div>
                        <div class="prod-media-container">
                            <span class="prod-media-icon">🛢️</span>
                            <span class="prod-tag-badge">HM-OIL-01</span>
                        </div>
                        <h3 class="prod-name">Pyrolysis Oil</h3>
                        <div class="prod-rate-box">
                            <span class="rate-label">Live Price</span>
                            <div>
                                <span class="rate-amount" id="card-rate-Oil">₹40.00</span>
                                <span class="rate-unit">/ Litre (L)</span>
                            </div>
                        </div>
                        <div class="prod-availability-row">
                            <span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#10b981;"></span> Ready for Tanker Loading
                        </div>
                        <div class="prod-specs-row">
                            Gross CV &gt; 10,200 kcal/kg • Low Moisture • Industrial Burners, Kilns &amp; Boilers
                        </div>
                    </div>
                    <button type="button" class="btn-select-amber" data-product="Oil">
                        🛒 Select &amp; Book Oil
                    </button>
                </div>

                <!-- Product 2: Carbon Black -->
                <div class="buyer-product-card" id="card-prod-Carbon Black" data-product="Carbon Black">
                    <div>
                        <div class="prod-media-container">
                            <span class="prod-media-icon">⚫</span>
                            <span class="prod-tag-badge">HM-CB-02</span>
                        </div>
                        <h3 class="prod-name">Carbon Black</h3>
                        <div class="prod-rate-box">
                            <span class="rate-label">Live Price</span>
                            <div>
                                <span class="rate-amount" id="card-rate-Carbon Black">₹35.00</span>
                                <span class="rate-unit">/ Kilogram (kg)</span>
                            </div>
                        </div>
                        <div class="prod-availability-row">
                            <span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#10b981;"></span> In Stock for Bagging
                        </div>
                        <div class="prod-specs-row">
                            Ash &lt; 14% • Moisture &lt; 2% • Rubber Compounding, Masterbatches &amp; Fillers
                        </div>
                    </div>
                    <button type="button" class="btn-select-amber" data-product="Carbon Black">
                        🛒 Select &amp; Book Carbon
                    </button>
                </div>

                <!-- Product 3: Recovered Steel -->
                <div class="buyer-product-card" id="card-prod-Steel" data-product="Steel">
                    <div>
                        <div class="prod-media-container">
                            <span class="prod-media-icon">⚙️</span>
                            <span class="prod-tag-badge">HM-ST-03</span>
                        </div>
                        <h3 class="prod-name">Recovered Steel Wire</h3>
                        <div class="prod-rate-box">
                            <span class="rate-label">Live Price</span>
                            <div>
                                <span class="rate-amount" id="card-rate-Steel">₹25.00</span>
                                <span class="rate-unit">/ Kilogram (kg)</span>
                            </div>
                        </div>
                        <div class="prod-availability-row">
                            <span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#10b981;"></span> Bundles Ready for Dispatch
                        </div>
                        <div class="prod-specs-row">
                            High-Tensile Radial Steel • Compressed Bundles for Induction Furnaces &amp; Re-Melting
                        </div>
                    </div>
                    <button type="button" class="btn-select-amber" data-product="Steel">
                        🛒 Select &amp; Book Steel
                    </button>
                </div>
            </div>
        </div>

        <!-- 5. Place Purchase Booking & Commercial Terms Layout -->
        <div id="buyer-booking-section" class="buyer-booking-layout">
            <!-- Left: Interactive Booking Form -->
            <div class="booking-form-box">
                <h3 style="font-size: 1.15rem; font-weight: 700; color: #ffffff; margin: 0 0 16px; display: flex; align-items: center; gap: 8px;">
                    <span style="color: #f59e0b;">📦</span> Place Purchase Booking
                </h3>
                <form id="buyer-booking-form">
                    <div style="margin-bottom: 16px;">
                        <label for="book-product" style="font-size: 0.8rem; font-weight: 600; color: #94a3b8; display: block; margin-bottom: 6px;">Selected Commodity</label>
                        <select id="book-product" class="form-control" style="width: 100%; padding: 11px 14px; border-radius: 8px; background: rgba(0,0,0,0.35); color: #fff; border: 1px solid rgba(255,255,255,0.12); font-size: 0.95rem;">
                            <option value="Oil">🛢️ Pyrolysis Oil (₹/L)</option>
                            <option value="Carbon Black">⚫ Carbon Black (₹/kg)</option>
                            <option value="Steel">⚙️ Recovered Steel Wire (₹/kg)</option>
                        </select>
                    </div>

                    <div style="margin-bottom: 18px;">
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                            <label for="book-qty" style="font-size: 0.8rem; font-weight: 600; color: #94a3b8; margin: 0;">Quantity Required (<span id="book-unit-label">Litres</span>)</label>
                            <span style="font-size: 0.74rem; color: #64748b;">Min: 1 unit</span>
                        </div>
                        <input type="number" id="book-qty" min="1" step="1" placeholder="e.g. 1000" class="form-control" style="width: 100%; padding: 11px 14px; border-radius: 8px; background: rgba(0,0,0,0.35); color: #fff; border: 1px solid rgba(255,255,255,0.12); font-size: 1rem; font-weight: 600;" required>
                        <div class="quick-qty-pills">
                            <span style="font-size: 0.74rem; color: #64748b; line-height: 24px; margin-right: 4px;">Quick Presets:</span>
                            <button type="button" class="qty-preset-btn" data-add="500">+500</button>
                            <button type="button" class="qty-preset-btn" data-add="1000">+1,000</button>
                            <button type="button" class="qty-preset-btn" data-add="5000">+5,000</button>
                            <button type="button" class="qty-preset-btn" data-add="10000">+10,000</button>
                        </div>
                    </div>

                    <!-- Live Breakdown Panel -->
                    <div class="price-summary-panel">
                        <div class="summary-line">
                            <span>Current Unit Rate:</span>
                            <strong id="book-rate-display" style="color: #60a5fa;">₹40.00 / Litre</strong>
                        </div>
                        <div class="summary-line">
                            <span>Base Commodity Subtotal:</span>
                            <strong id="book-subtotal-display" style="color: #cbd5e1;">₹0.00</strong>
                        </div>
                        <div class="summary-line">
                            <span>Estimated GST (18% Indicative):</span>
                            <strong id="book-gst-display" style="color: #94a3b8;">₹0.00</strong>
                        </div>
                        <div class="summary-line grand-total">
                            <span>Estimated Total Amount:</span>
                            <strong id="book-total-display">₹0.00</strong>
                        </div>
                    </div>

                    <button type="submit" id="book-submit-btn" class="btn-action-amber">
                        🛒 Submit Purchase Booking
                    </button>
                </form>
            </div>

            <!-- Right: Commercial & Dispatch Information with Founder Contacts -->
            <div class="booking-terms-box">
                <div>
                    <h3 style="font-size: 1.1rem; font-weight: 700; color: #ffffff; margin: 0 0 14px; display: flex; align-items: center; gap: 8px;">
                        <span style="color: #f59e0b;">📋</span> Commercial &amp; Dispatch Information
                    </h3>

                    <div class="terms-subsections">
                        <div class="terms-mini-block">
                            <div class="terms-mini-title">Pricing &amp; Allocation</div>
                            <p class="terms-mini-desc">Direct plant pricing based on real-time commodity rates without brokerage.</p>
                        </div>
                        <div class="terms-mini-block">
                            <div class="terms-mini-title">Certified Weighbridge</div>
                            <p class="terms-mini-desc">All vehicles weighed on computerized scale at plant entrance prior to and after loading.</p>
                        </div>
                        <div class="terms-mini-block">
                            <div class="terms-mini-title">GST-Compliant Invoicing</div>
                            <p class="terms-mini-desc">Formal GST Tax Invoice issued with statutory HSN code (18% GST rate).</p>
                        </div>
                        <div class="terms-mini-block">
                            <div class="terms-mini-title">Plant Dispatch Logistics</div>
                            <p class="terms-mini-desc">Dedicated tanker bays and crane-assisted bundle loading at Antri, Gwalior.</p>
                        </div>
                    </div>
                </div>

                <div style="background: rgba(0,0,0,0.3); padding: 14px 16px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.06); margin-top: 10px;">
                    <div style="font-size: 0.76rem; font-weight: 700; color: #fbbf24; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 8px;">
                        📞 Direct Plant Contacts
                    </div>
                    <div class="direct-contacts-grid">
                        <div class="contact-card">
                            <div class="contact-name">Rakesh Chopra</div>
                            <div class="contact-role">Co-Founder • Transport Nagar, Gwalior</div>
                            <a href="tel:+919926308444" class="contact-phone-link">📞 +91 99263 08444</a>
                        </div>
                        <div class="contact-card">
                            <div class="contact-name">Dheeraj Chopra</div>
                            <div class="contact-role">Co-Founder • Achleshwar, Gwalior</div>
                            <a href="tel:+919827347847" class="contact-phone-link">📞 +91 98273 47847</a>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- 6. My Purchase Bookings (Order History) -->
        <div class="buyer-orders-card">
            <div class="orders-header-bar">
                <h2 class="orders-title">
                    <span style="color: #f59e0b;">📦</span> My Purchase Bookings
                </h2>
                <button type="button" id="refresh-buyer-bookings" class="btn-refresh-history">
                    🔄 Refresh Orders
                </button>
            </div>
            <div style="overflow-x: auto;">
                <table class="buyer-orders-table">
                    <thead>
                        <tr>
                            <th>Booking Ref</th>
                            <th>Commodity</th>
                            <th>Quantity</th>
                            <th>Total Price</th>
                            <th>Status</th>
                            <th>Date Placed</th>
                        </tr>
                    </thead>
                    <tbody id="buyer-bookings-tbody">
                        <tr class="loading-row"><td colspan="6" style="text-align: center; padding: 28px; color: #94a3b8;">Loading your bookings...</td></tr>
                    </tbody>
                </table>
            </div>
        </div>
    </div>
    `;

    let currentRates = {
        'Oil': 40,
        'Carbon Black': 35,
        'Steel': 25
    };

    const unitMap = {
        'Oil': 'Litres (L)',
        'Carbon Black': 'Kilograms (kg)',
        'Steel': 'Kilograms (kg)'
    };

    const shortUnitMap = {
        'Oil': 'L',
        'Carbon Black': 'kg',
        'Steel': 'kg'
    };

    const iconMap = {
        'Oil': '🛢️',
        'Carbon Black': '⚫',
        'Steel': '⚙️'
    };

    const selectProduct = (prod) => {
        const selectEl = document.getElementById('book-product');
        if (selectEl) {
            selectEl.value = prod;
        }
        document.querySelectorAll('.buyer-product-card').forEach(card => {
            if (card.dataset.product === prod) {
                card.classList.add('selected-product');
            } else {
                card.classList.remove('selected-product');
            }
        });
        updateBookingCalculations();
    };

    const loadRates = async () => {
        try {
            const resp = await window.bizHelpers.apiRequest('/api/rates');
            if (resp && resp.data && Array.isArray(resp.data)) {
                resp.data.forEach(r => {
                    currentRates[r.product_type] = Number(r.unit_price) || 0;
                });
            }

            Object.entries(currentRates).forEach(([prod, rate]) => {
                const el = document.getElementById(`card-rate-${prod}`);
                if (el) {
                    el.textContent = `₹${rate.toFixed(2)}`;
                }
            });

            updateBookingCalculations();
        } catch (e) {
            console.error('Failed to load rates for buyer portal', e);
        }
    };

    const updateBookingCalculations = () => {
        const prod = document.getElementById('book-product')?.value || 'Oil';
        const qty = parseFloat(document.getElementById('book-qty')?.value) || 0;
        const rate = currentRates[prod] || 0;
        const baseSubtotal = rate * qty;
        const gstAmount = baseSubtotal * 0.18;
        const grandTotal = baseSubtotal + gstAmount;

        const unitLabel = document.getElementById('book-unit-label');
        if (unitLabel) {
            unitLabel.textContent = unitMap[prod] || 'Units';
        }

        const rateEl = document.getElementById('book-rate-display');
        const subtotalEl = document.getElementById('book-subtotal-display');
        const gstEl = document.getElementById('book-gst-display');
        const totalEl = document.getElementById('book-total-display');

        if (rateEl) rateEl.textContent = `₹${rate.toFixed(2)} / ${shortUnitMap[prod] || 'unit'}`;
        if (subtotalEl) subtotalEl.textContent = `₹${baseSubtotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        if (gstEl) gstEl.textContent = `₹${gstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        if (totalEl) totalEl.textContent = `₹${grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    };

    const loadBookings = async () => {
        const tbody = document.getElementById('buyer-bookings-tbody');
        if (!tbody) return;
        tbody.innerHTML = '<tr class="loading-row"><td colspan="6" style="text-align:center;padding:28px;color:#94a3b8;">Refreshing orders...</td></tr>';
        try {
            const resp = await window.bizHelpers.apiRequest('/api/bookings/my');
            const bookings = resp.data || [];
            if (!bookings.length) {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="6" style="text-align:center;padding:48px 20px;">
                            <div style="width: 54px; height: 54px; border-radius: 50%; background: rgba(245,158,11,0.1); border: 1px solid rgba(245,158,11,0.25); display: flex; align-items: center; justify-content: center; font-size: 1.6rem; margin: 0 auto 12px; color: #fbbf24;">📦</div>
                            <div style="font-weight: 700; font-size: 1.05rem; color: #ffffff; margin-bottom: 4px;">No purchase bookings yet</div>
                            <p style="font-size: 0.82rem; color: #94a3b8; margin: 0 0 16px; max-width: 400px; margin-left: auto; margin-right: auto;">Your commodity bookings and dispatch updates will appear here.</p>
                            <button type="button" id="btn-empty-start-booking" class="btn-action-amber" style="width: auto; padding: 8px 18px; font-size: 0.82rem; margin: 0 auto;">
                                🛒 Browse Commodities &amp; Place Booking
                            </button>
                        </td>
                    </tr>
                `;
                document.getElementById('btn-empty-start-booking')?.addEventListener('click', () => {
                    const prodGrid = document.getElementById('buyer-products-container');
                    if (prodGrid) prodGrid.scrollIntoView({ behavior: 'smooth' });
                });
                return;
            }
            tbody.innerHTML = bookings.map(b => {
                const prodIcon = iconMap[b.product_type] || '📦';
                const unit = shortUnitMap[b.product_type] || 'units';
                const status = (b.status || 'Pending');
                let statusBadgeStyle = 'background:rgba(245,166,35,0.15);color:#ffc86b;border:1px solid rgba(245,166,35,0.3);';
                if (status.toLowerCase() === 'confirmed') {
                    statusBadgeStyle = 'background:rgba(59,130,246,0.15);color:#93c5fd;border:1px solid rgba(59,130,246,0.3);';
                } else if (status.toLowerCase() === 'dispatched' || status.toLowerCase() === 'completed') {
                    statusBadgeStyle = 'background:rgba(16,185,129,0.15);color:#6ee7b7;border:1px solid rgba(16,185,129,0.3);';
                } else if (status.toLowerCase() === 'cancelled') {
                    statusBadgeStyle = 'background:rgba(239,68,68,0.15);color:#fca5a5;border:1px solid rgba(239,68,68,0.3);';
                }

                return `
                <tr>
                    <td><strong style="color:#60a5fa;letter-spacing:0.02em;">#BK-${String(b.id).padStart(4, '0')}</strong></td>
                    <td><span style="margin-right:6px;">${prodIcon}</span> <strong>${b.product_type}</strong></td>
                    <td><strong>${Number(b.quantity).toLocaleString('en-IN')}</strong> <span style="font-size:0.78rem;color:#94a3b8;">${unit}</span></td>
                    <td><strong style="color:#ffffff;">₹${Number(b.total_price).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong></td>
                    <td><span style="display:inline-block;padding:2px 8px;border-radius:6px;font-size:0.74rem;font-weight:600;${statusBadgeStyle}">${status}</span></td>
                    <td style="color:#94a3b8;font-size:0.8rem;">${new Date(b.created_at || Date.now()).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                </tr>
                `;
            }).join('');
        } catch (e) {
            tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--danger);padding:24px;">Failed to load order history. Click Refresh to try again.</td></tr>';
        }
    };

    // Product Card Selection & Buttons
    document.querySelectorAll('.buyer-product-card').forEach(card => {
        card.addEventListener('click', () => {
            const prod = card.dataset.product;
            if (prod) {
                selectProduct(prod);
                const bookSec = document.getElementById('buyer-booking-section');
                if (bookSec) {
                    bookSec.scrollIntoView({ behavior: 'smooth' });
                }
            }
        });
    });

    document.querySelectorAll('.btn-select-prod').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const prod = btn.dataset.product;
            if (prod) {
                selectProduct(prod);
                const bookSec = document.getElementById('buyer-booking-section');
                if (bookSec) {
                    bookSec.scrollIntoView({ behavior: 'smooth' });
                }
            }
        });
    });

    // Quick Quantity Preset Buttons
    document.querySelectorAll('.qty-preset-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const addVal = parseInt(btn.dataset.add, 10) || 0;
            const input = document.getElementById('book-qty');
            if (input) {
                const currentVal = parseInt(input.value, 10) || 0;
                input.value = currentVal + addVal;
                updateBookingCalculations();
            }
        });
    });

    // Form Event Listeners
    document.getElementById('book-product')?.addEventListener('change', (e) => {
        selectProduct(e.target.value);
    });
    document.getElementById('book-qty')?.addEventListener('input', updateBookingCalculations);
    document.getElementById('refresh-buyer-bookings')?.addEventListener('click', loadBookings);

    document.getElementById('buyer-booking-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const product_type = document.getElementById('book-product').value;
        const quantity = parseFloat(document.getElementById('book-qty').value);
        if (!quantity || quantity <= 0) {
            return window.bizHelpers.createFlash('Please enter a valid quantity', 'error');
        }

        const submitBtn = document.getElementById('book-submit-btn');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Submitting Booking...';

        try {
            const res = await window.bizHelpers.apiRequest('/api/bookings', {
                method: 'POST',
                body: { product_type, quantity }
            });
            window.bizHelpers.createFlash(`Booking #${res.bookingId} placed successfully!`, 'success');
            document.getElementById('book-qty').value = '';
            updateBookingCalculations();
            await loadBookings();
        } catch (err) {
            window.bizHelpers.createFlash(err.message || 'Failed to place booking', 'error');
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = '🛒 Submit Purchase Booking';
        }
    });

    await loadRates();
    await loadBookings();
}

/**
 * Render Authentication & Public Buyer Registration Panel with Public "About Us" Section
 */
function renderAuthModal(container) {
    // Hide top internal navigation header during public unauthenticated view
    const appHeader = document.getElementById('app-header') || document.querySelector('header');
    if (appHeader) appHeader.style.display = 'none';

    container.innerHTML = `
    <div class="public-landing-wrapper">
        <!-- Public Navigation Header -->
        <nav class="public-top-nav">
            <a href="#" class="public-brand" id="brand-link">
                <img src="/assets/logo.png" alt="Harit Mangal Industries" onerror="this.onerror=null;this.src='/logo.png';">
                <div>
                    <div style="font-weight:800;letter-spacing:-0.01em;font-size:1.05rem;line-height:1.2;">HARIT MANGAL</div>
                    <div style="font-size:0.72rem;color:#10b981;font-weight:700;letter-spacing:0.04em;line-height:1.2;">BIO FUELS</div>
                    <div style="font-size:0.65rem;color:var(--text-dim);line-height:1.2;">Tyre Pyrolysis Recycling | Oil • Carbon Black • Steel Wire</div>
                </div>
            </a>
            <div class="public-nav-links">
                <button type="button" id="public-btn-auth" class="public-nav-btn">🔑 Portal Login</button>
                <button type="button" id="public-btn-about" class="public-nav-btn active-green">ℹ️ About Us</button>
            </div>
        </nav>

        <!-- Public Dynamic Content Area -->
        <div class="public-content-area">
            <!-- 1. Authentication Card View -->
            <div id="public-auth-section" class="auth-card" style="display: none;">
                <div class="auth-logo-wrap">
                    <img src="/assets/logo.png" alt="Harit Mangal Bio Fuels Logo" class="auth-logo" onerror="this.onerror=null;this.src='/logo.png';">
                    <h1 class="auth-title">HARIT MANGAL INDUSTRIES</h1>
                    <p class="auth-subtitle">Pyrolysis Plant ERP & Commodity Procurement Portal</p>
                </div>

                <div class="auth-tabs">
                    <button type="button" id="tab-login" class="auth-tab active">🔑 Sign In</button>
                    <button type="button" id="tab-register" class="auth-tab">📝 Register as Buyer</button>
                </div>

                <!-- Sign In Form -->
                <form id="auth-login-form">
                    <div class="auth-field">
                        <label for="login-email">Email Address</label>
                        <input type="email" id="login-email" required placeholder="name@company.com" autocomplete="username">
                    </div>
                    <div class="auth-field" style="margin-bottom: 24px;">
                        <label for="login-password">Password</label>
                        <input type="password" id="login-password" required placeholder="••••••••" autocomplete="current-password">
                    </div>
                    <button type="submit" id="login-submit-btn" class="auth-btn-primary">
                        Sign In
                    </button>
                </form>

                <!-- Buyer Registration Form -->
                <form id="auth-register-form" style="display: none;">
                    <div class="auth-field">
                        <label for="reg-name">Full Name / Organization</label>
                        <input type="text" id="reg-name" required placeholder="e.g. Apex Fuels & Commodities">
                    </div>
                    <div class="auth-field">
                        <label for="reg-email">Email Address</label>
                        <input type="email" id="reg-email" required placeholder="procurement@company.com" autocomplete="email">
                    </div>
                    <div class="auth-field" style="margin-bottom: 20px;">
                        <label for="reg-password">Password (min 6 characters)</label>
                        <input type="password" id="reg-password" required minlength="6" placeholder="••••••••" autocomplete="new-password">
                    </div>
                    <button type="submit" id="reg-submit-btn" class="auth-btn-primary auth-btn-register">
                        Create Buyer Account
                    </button>
                    <div style="margin-top: 14px; text-align: center; font-size: 0.78rem; color: var(--text-dim); line-height: 1.4;">
                        🛡️ Public registration activates instant Buyer access to view commodity rates and place purchase bookings.
                    </div>
                </form>

                <div style="margin-top: 20px; text-align: center; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 14px;">
                    <a href="#" id="link-to-about" style="color: #10b981; font-size: 0.85rem; text-decoration: none; font-weight: 600;">
                        ← Learn about our plant, story & founders
                    </a>
                </div>
            </div>

            <!-- 2. About Us Public Section (Default Open) -->
            <div id="public-about-section" class="about-container">
                <!-- Section 1: About Harit Mangal Hero Card -->
                <div class="about-card-hero">
                    <div>
                        <span class="about-hero-badge">Tyre Pyrolysis & Resource Recovery</span>
                        <h1>ABOUT HARIT MANGAL</h1>
                        <p>
                            Harit Mangal Industries is a tyre recycling and pyrolysis enterprise based in Antri, Gwalior, Madhya Pradesh. We transform waste tyres into valuable recovered resources including pyrolysis oil, carbon black, and steel wire.
                        </p>
                    </div>
                    <div class="plant-banner-box">
                        <div class="plant-banner-overlay"></div>
                        <img src="/assets/logo.png" alt="Harit Mangal Logo" style="height: 48px; object-fit: contain; margin-bottom: 10px; z-index: 1; background: #ffffff; padding: 3px 8px; border-radius: 8px;">
                        <div style="font-weight: 800; font-size: 1.15rem; color: #ffffff; z-index: 1; letter-spacing: 0.02em;">HARIT MANGAL INDUSTRIES</div>
                        <div style="font-size: 0.75rem; color: #10b981; font-weight: 700; z-index: 1; letter-spacing: 0.05em; margin-top: 2px;">TYRE PYROLYSIS & RESOURCE RECOVERY PLANT</div>
                        <div style="font-size: 0.72rem; color: var(--text-dim); z-index: 1; margin-top: 4px;">ANTRI, GWALIOR, MADHYA PRADESH</div>
                    </div>
                </div>

                <!-- Section 2: Our Story 2-Column Card -->
                <div class="about-card-hero">
                    <div>
                        <h2 class="about-section-title"><span style="color:#10b981;font-size:1.25rem;">📖</span> OUR STORY — FROM TYRE TRADE TO TYRE RECYCLING</h2>
                        <p class="story-text">
                            Harit Mangal was founded by brothers Dheeraj Chopra and Rakesh Chopra. Before entering recycling, both brothers built their businesses in Gwalior's tyre trade through MRF dealerships.
                        </p>
                        <p class="story-text">
                            Dheeraj operates in Achleshwar, Gwalior, while Rakesh operates in Transport Nagar, Gwalior. Their years of hands-on experience with tyres, customers, suppliers, and the tyre market naturally led them toward recycling and resource recovery.
                        </p>
                        <p class="story-text">
                            Harit Mangal grew from that experience, combining practical tyre-industry knowledge with modern recycling operations.
                        </p>
                    </div>
                    <div class="plant-banner-box" style="background: linear-gradient(145deg, #132238 0%, #0a1120 100%);">
                        <div class="plant-banner-overlay" style="background: radial-gradient(circle at center, rgba(59, 130, 246, 0.08) 0%, rgba(15, 23, 42, 0.8) 100%);"></div>
                        <div style="font-size: 2.8rem; margin-bottom: 8px; z-index: 1;">🏭 ♻️</div>
                        <div style="font-weight: 700; font-size: 1.05rem; color: #ffffff; z-index: 1;">Industrial Circular Economy</div>
                        <div style="font-size: 0.78rem; color: var(--text-dim); z-index: 1; max-width: 240px; margin-top: 4px;">From Tyre Distribution to Sustainable High-Efficiency Pyrolysis</div>
                    </div>
                </div>

                <!-- Section 3: Our Products (3-Column Grid) -->
                <h2 class="about-section-title"><span style="color:#10b981;">📦</span> OUR PRODUCTS</h2>
                <div class="products-3col-grid" id="public-products-grid">
                    <!-- Product 1: Pyrolysis Oil -->
                    <div class="product-box-card">
                        <div class="product-thumb">🛢️</div>
                        <div class="product-content">
                            <h3>Pyrolysis Oil</h3>
                            <p>High-calorific recovered fuel oil extracted from tyre processing for industrial heating, kilns, and energy applications.</p>
                            <div class="green-accent-line"></div>
                        </div>
                    </div>

                    <!-- Product 2: Carbon Black -->
                    <div class="product-box-card">
                        <div class="product-thumb">⚫</div>
                        <div class="product-content">
                            <h3>Carbon Black</h3>
                            <p>High-grade recovered carbon black used in rubber compounding, masterbatches, and industrial manufacturing.</p>
                            <div class="green-accent-line"></div>
                        </div>
                    </div>

                    <!-- Product 3: Recovered Steel Wire -->
                    <div class="product-box-card">
                        <div class="product-thumb">⚙️</div>
                        <div class="product-content">
                            <h3>Recovered Steel Wire</h3>
                            <p>High-tensile recovered steel wire extracted from tyre radial reinforcement for steel re-melting and manufacturing.</p>
                            <div class="green-accent-line"></div>
                        </div>
                    </div>
                </div>

                <!-- Section 4: Our Founders (Dheeraj Chopra first, then Rakesh Chopra) -->
                <h2 class="about-section-title"><span style="color:#10b981;">👥</span> OUR FOUNDERS</h2>
                <div class="founders-2col-grid">
                    <!-- Founder 1: Dheeraj Chopra -->
                    <div class="founder-card-horizontal">
                        <div class="founder-photo-box">
                            <img src="/assets/dheeraj_chopra.png" alt="Dheeraj Chopra — Co-Founder" class="founder-photo-img">
                        </div>
                        <div class="founder-details-box">
                            <h3>Dheeraj Chopra</h3>
                            <div class="founder-role-text">Co-Founder</div>
                            <div class="green-accent-line" style="margin-bottom: 14px;"></div>
                            <div class="founder-info-row">
                                <span>📍</span> <span>Achleshwar, Gwalior</span>
                            </div>
                            <div class="founder-info-row">
                                <span>📞</span> <a href="tel:+919827347847">+91 98273 47847</a>
                            </div>
                        </div>
                    </div>

                    <!-- Founder 2: Rakesh Chopra -->
                    <div class="founder-card-horizontal">
                        <div class="founder-photo-box">
                            <img src="/assets/rakesh_chopra.png" alt="Rakesh Chopra — Co-Founder" class="founder-photo-img">
                        </div>
                        <div class="founder-details-box">
                            <h3>Rakesh Chopra</h3>
                            <div class="founder-role-text">Co-Founder</div>
                            <div class="green-accent-line" style="margin-bottom: 14px;"></div>
                            <div class="founder-info-row">
                                <span>📍</span> <span>Transport Nagar, Gwalior</span>
                            </div>
                            <div class="founder-info-row">
                                <span>📞</span> <a href="tel:+919926308444">+91 99263 08444</a>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Section 5: Bottom CTA Card -->
                <div class="about-bottom-cta">
                    <div class="cta-left">
                        <div class="cta-icon-box">🌱</div>
                        <div>
                            <div class="cta-title">Turning Waste Into Value. Building A Better Tomorrow.</div>
                            <div class="cta-subtitle">We are committed to responsible recycling, resource recovery, and a greener future.</div>
                        </div>
                    </div>
                    <div class="cta-buttons">
                        <button type="button" id="btn-cta-products" class="btn-cta-green">
                            ♻️ Explore Our Products
                        </button>
                        <button type="button" id="btn-cta-auth" class="btn-cta-dark">
                            🔑 Proceed to Portal Login / Register
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <!-- Public Footer -->
        <footer class="public-footer">
            © 2026 Harit Mangal Industries. All rights reserved.
        </footer>
    </div>
    `;

    // Navigation & Interaction Wiring
    const btnNavAuth = document.getElementById('public-btn-auth');
    const btnNavAbout = document.getElementById('public-btn-about');
    const authSection = document.getElementById('public-auth-section');
    const aboutSection = document.getElementById('public-about-section');
    const linkToAbout = document.getElementById('link-to-about');
    const btnCtaAuth = document.getElementById('btn-cta-auth');
    const btnCtaProducts = document.getElementById('btn-cta-products');
    const brandLink = document.getElementById('brand-link');

    const showAuthView = () => {
        if (authSection) authSection.style.display = 'block';
        if (aboutSection) aboutSection.style.display = 'none';
        if (btnNavAuth) {
            btnNavAuth.className = 'public-nav-btn active-blue';
        }
        if (btnNavAbout) {
            btnNavAbout.className = 'public-nav-btn';
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const showAboutView = () => {
        if (authSection) authSection.style.display = 'none';
        if (aboutSection) aboutSection.style.display = 'block';
        if (btnNavAbout) {
            btnNavAbout.className = 'public-nav-btn active-green';
        }
        if (btnNavAuth) {
            btnNavAuth.className = 'public-nav-btn';
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    btnNavAuth?.addEventListener('click', (e) => { e.preventDefault(); showAuthView(); });
    btnNavAbout?.addEventListener('click', (e) => { e.preventDefault(); showAboutView(); });
    linkToAbout?.addEventListener('click', (e) => { e.preventDefault(); showAboutView(); });
    btnCtaAuth?.addEventListener('click', (e) => { e.preventDefault(); showAuthView(); });
    brandLink?.addEventListener('click', (e) => { e.preventDefault(); showAboutView(); });

    btnCtaProducts?.addEventListener('click', (e) => {
        e.preventDefault();
        const prodGrid = document.getElementById('public-products-grid');
        if (prodGrid) {
            prodGrid.scrollIntoView({ behavior: 'smooth' });
        }
    });

    // Inner Auth Tabs (Sign In / Buyer Register)
    const tabLogin = document.getElementById('tab-login');
    const tabRegister = document.getElementById('tab-register');
    const formLogin = document.getElementById('auth-login-form');
    const formRegister = document.getElementById('auth-register-form');

    tabLogin?.addEventListener('click', () => {
        tabLogin.className = 'auth-tab active';
        tabRegister.className = 'auth-tab';
        formLogin.style.display = 'block';
        formRegister.style.display = 'none';
    });

    tabRegister?.addEventListener('click', () => {
        tabRegister.className = 'auth-tab active-green';
        tabLogin.className = 'auth-tab';
        formRegister.style.display = 'block';
        formLogin.style.display = 'none';
    });

    formLogin?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('login-email').value.trim();
        const password = document.getElementById('login-password').value;
        const btn = document.getElementById('login-submit-btn');

        btn.disabled = true;
        btn.textContent = 'Authenticating...';

        try {
            const resp = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password })
            });
            const data = await resp.json();

            if (!resp.ok || !data.token) {
                throw new Error(data.message || 'Login failed');
            }

            localStorage.setItem('token', data.token);
            if (data.user) {
                localStorage.setItem('user', JSON.stringify(data.user));
            }
            const role = window.bizHelpers ? window.bizHelpers.getUserRole() : (data.user && data.user.role);
            if (role === 'Production Employee') {
                window.location.replace('/reports.html');
            } else if (role === 'Accountant') {
                window.location.replace('/invoice.html');
            } else {
                window.location.replace('/');
            }
        } catch (err) {
            window.bizHelpers.createFlash(err.message || 'Login failed. Check details.', 'error');
            btn.disabled = false;
            btn.textContent = 'Sign In';
        }
    });

    formRegister?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('reg-name').value.trim();
        const email = document.getElementById('reg-email').value.trim();
        const password = document.getElementById('reg-password').value;
        const btn = document.getElementById('reg-submit-btn');

        btn.disabled = true;
        btn.textContent = 'Creating Account...';

        try {
            const resp = await fetch('/api/auth/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, email, password })
            });
            const data = await resp.json();

            if (!resp.ok || !data.token) {
                throw new Error(data.message || 'Registration failed');
            }

            localStorage.setItem('token', data.token);
            if (data.user) {
                localStorage.setItem('user', JSON.stringify(data.user));
            }
            window.location.replace('/');
        } catch (err) {
            window.bizHelpers.createFlash(err.message || 'Registration failed', 'error');
            btn.disabled = false;
            btn.textContent = 'Create Buyer Account';
        }
    });
}


