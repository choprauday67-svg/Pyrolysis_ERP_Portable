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
    dashboardContainer.style.width = '100%';
    dashboardContainer.style.maxWidth = '100%';
    dashboardContainer.innerHTML = `
    <div class="page-container" style="width: min(94vw, 1620px); max-width: 1620px; margin: 0 auto; padding: 4px 10px 14px;">

        <!-- Header Controls Bar -->
        <div class="page-header" style="margin-bottom: 6px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;">
            <div style="display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap;">
                <h1 style="font-size: 1.05rem; font-weight: 700; margin: 0; color: #f8fafc; display: flex; align-items: center; gap: 6px;">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#1FAA6B" stroke-width="2" style="vertical-align: middle;"><path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/></svg>
                    Plant Operations &amp; Financial Telemetry
                </h1>
                <span style="color: var(--text-dim); font-size: 0.72rem;">Real-time production telemetry, commodity stock, and verified accounting.</span>
            </div>

            <div style="display: flex; gap: 5px; align-items: center;">
                <div style="position: relative;" id="search-container">
                    <input type="text" id="erp-search" placeholder="Search invoices, stock, batches..." style="margin: 0; min-width: 210px; padding: 3px 8px; background: rgba(0,0,0,0.4); border: 1px solid var(--border); border-radius: 5px; color: #fff; font-size: 0.76rem; height: 26px;">
                    <div id="search-results" class="glass-panel" style="display: none; position: absolute; top: 100%; left: 0; width: 100%; z-index: 1000; max-height: 260px; overflow-y: auto; margin-top: 4px;"></div>
                </div>
                <div style="position: relative;">
                    <button id="notif-btn" class="btn secondary" style="position: relative; padding: 2px 8px; height: 26px; background: rgba(0,0,0,0.4); border: 1px solid var(--border); cursor: pointer; border-radius: 5px; font-size: 0.76rem; display: flex; align-items: center;">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
                        <span id="notif-count" style="position: absolute; top: -3px; right: -3px; background: var(--danger); color: white; font-size: 0.6rem; padding: 1px 4px; border-radius: 8px; display: none; font-weight: 700;">0</span>
                    </button>
                    <div id="notif-panel" class="glass-panel" style="display: none; position: absolute; top: 100%; right: 0; width: 300px; z-index: 1000; margin-top: 4px; max-height: 350px; overflow-y: auto;"></div>
                </div>
                <div style="position: relative;">
                    <button id="settings-btn" class="btn secondary" style="padding: 2px 10px; height: 26px; background: rgba(0,0,0,0.4); border: 1px solid var(--border); cursor: pointer; border-radius: 5px; font-weight: 600; font-size: 0.75rem; display: flex; align-items: center; gap: 4px;">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                        Quick Actions
                    </button>
                    <div id="settings-panel" class="glass-panel" style="display: none; position: absolute; top: 100%; right: 0; width: 200px; z-index: 1000; margin-top: 4px; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
                        <a href="javascript:window.bizHelpers.openPricingModal();" style="display: block; padding: 6px 10px; color: var(--brand-amber); text-decoration: none; border-bottom: 1px solid var(--border); font-size: 0.78rem; font-weight: 600;">Commodity Pricing</a>
                        <a href="javascript:window.bizHelpers.openSettingsModal();" style="display: block; padding: 6px 10px; color: var(--text); text-decoration: none; border-bottom: 1px solid var(--border); font-size: 0.78rem;">Plant Stock Limits</a>
                        <a href="/reports.html" style="display: block; padding: 6px 10px; color: var(--text); text-decoration: none; border-bottom: 1px solid var(--border); font-size: 0.78rem;">Export Reports</a>
                        <a href="/analytics.html" style="display: block; padding: 6px 10px; color: var(--text); text-decoration: none; border-bottom: 1px solid var(--border); font-size: 0.78rem;">Margins Analytics</a>
                        <a href="/users.html" style="display: block; padding: 6px 10px; color: var(--text); text-decoration: none; border-bottom: 1px solid var(--border); font-size: 0.78rem;">User Management</a>
                        <a href="/invoice.html" style="display: block; padding: 6px 10px; color: var(--text); text-decoration: none; font-size: 0.78rem;">Invoices</a>
                    </div>
                </div>
            </div>
        </div>

        <!-- Compact Alerts Strip -->
        <div id="alerts-container" style="margin-bottom: 6px; display: none; flex-direction: column; gap: 4px;"></div>

        <!-- Top Telemetry & Performance Row (4 Cards) -->
        <div class="grid grid-4" style="gap: 6px; margin-bottom: 6px;">
            <div class="erp-kpi-card">
                <div class="erp-kpi-title">
                    <span>Production Today</span>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#1FAA6B" stroke-width="2"><path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/></svg>
                </div>
                <div id="production-today" class="erp-kpi-value" style="color: #fff;">Loading...</div>
                <div class="erp-kpi-sub">Daily batch processing volume</div>
            </div>
            <div class="erp-kpi-card">
                <div class="erp-kpi-title">
                    <span>Average Yield Efficiency</span>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#1FAA6B" stroke-width="2"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>
                </div>
                <div id="avg-yield" class="erp-kpi-value" style="color: #34d399;">Loading...</div>
                <div class="erp-kpi-sub">All-time batch output ratio</div>
            </div>
            <div class="erp-kpi-card">
                <div class="erp-kpi-title">
                    <span>Net Sales (excl. GST)</span>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#D98C2B" stroke-width="2"><rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/></svg>
                </div>
                <div id="kpi-revenue" class="erp-kpi-value" style="color: #fbbf24;">Loading...</div>
                <div id="kpi-revenue-sub" class="erp-kpi-sub">Issued invoices, paid or not</div>
            </div>
            <div class="erp-kpi-card">
                <div class="erp-kpi-title">
                    <span>Net Profit</span>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#1FAA6B" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
                </div>
                <div id="kpi-profit" class="erp-kpi-value" style="color: #34d399;">Loading...</div>
                <div class="erp-kpi-sub">Operating net margin</div>
            </div>
        </div>

        <!-- Material Stock KPI Grid (4 Cards) -->
        <div class="grid grid-4" id="kpi-grid" style="gap: 6px; margin-bottom: 6px;">
            <div class="erp-kpi-card" style="text-align: center; color: var(--text-dim); padding: 8px;">Loading Stock KPIs...</div>
        </div>

        <!-- Incoming Buyer Procurement Orders Management (Enterprise Order Lifecycle) -->
        <div class="erp-table-section" id="admin-orders-section">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; flex-wrap: nowrap; gap: 8px;">
                <div style="display: flex; align-items: center; gap: 6px;">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#D98C2B" stroke-width="2"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>
                    <h3 style="margin: 0; color: #ffffff; font-size: 0.86rem; font-weight: 700; display: flex; align-items: center; gap: 6px;">
                        Incoming Buyer Procurement Orders
                        <span id="admin-orders-badge" style="display: none; padding: 1px 6px; border-radius: 8px; font-size: 0.66rem; font-weight: 700; background: rgba(217, 140, 43, 0.2); color: #fbbf24; border: 1px solid rgba(217, 140, 43, 0.4);">0 Actions Required</span>
                    </h3>
                </div>
                <div style="display: flex; gap: 5px; align-items: center; flex-wrap: nowrap;">
                    <label for="admin-orders-filter" style="font-size: 0.7rem; color: #94a3b8; font-weight: 600; margin: 0;">Filter:</label>
                    <select id="admin-orders-filter" class="form-control" style="padding: 2px 6px; font-size: 0.7rem; height: 24px; background: rgba(0,0,0,0.4); color: #fff; border: 1px solid rgba(255,255,255,0.15); border-radius: 4px; cursor: pointer;">
                        <option value="ALL">All Orders</option>
                        <option value="ACTION_REQUIRED">Action Required</option>
                        <option value="PENDING_PAYMENT">Pending Payment</option>
                        <option value="PAYMENT_VERIFICATION">Payment Verification</option>
                        <option value="PENDING_APPROVAL">Pending Approval</option>
                        <option value="ACCEPTED_PROCESSING">Accepted / Processing</option>
                        <option value="SHIPPED">Shipped</option>
                        <option value="COMPLETED">Completed</option>
                        <option value="REJECTED">Rejected</option>
                    </select>
                    <button type="button" id="refresh-admin-orders-btn" class="btn small" style="background: rgba(255,255,255,0.06); color: #cbd5e1; border: 1px solid rgba(255,255,255,0.12); border-radius: 4px; font-size: 0.7rem; padding: 2px 7px; height: 24px; cursor: pointer; display: flex; align-items: center; gap: 3px;">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>
                        Refresh
                    </button>
                </div>
            </div>

            <div style="overflow-x: auto; margin: 0;">
                <table class="erp-dense-table" style="min-width: 900px;">
                    <thead>
                        <tr>
                            <th style="width: 12%;">Order Ref</th>
                            <th style="width: 18%;">Buyer / Organization</th>
                            <th style="width: 15%;">Commodity &amp; Qty</th>
                            <th style="width: 15%;">Amount (₹)</th>
                            <th style="width: 11%;">Payment</th>
                            <th style="width: 10%;">Status</th>
                            <th style="text-align: right; width: 19%;">Actions</th>
                        </tr>
                    </thead>
                    <tbody id="admin-orders-tbody">
                        <tr class="loading-row"><td colspan="7" style="text-align: center; padding: 12px; color: #94a3b8; font-size: 0.76rem;">Loading procurement orders...</td></tr>
                    </tbody>
                </table>
            </div>
        </div>

        <!-- Admin Order Details Modal -->
        <div id="admin-order-modal-wrap" style="display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.8); z-index: 9999; justify-content: center; align-items: center; padding: 16px; backdrop-filter: blur(4px);">
            <div style="background: #0f172a; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; width: 100%; max-width: 740px; max-height: 90vh; overflow-y: auto; padding: 16px; box-shadow: 0 25px 50px rgba(0,0,0,0.7); position: relative;">
                <!-- Header -->
                <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 12px; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 8px;">
                    <div>
                        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                            <h2 id="aom-order-ref" style="margin: 0; color: #fff; font-size: 1.1rem; font-weight: 700; letter-spacing: -0.01em;">Order Details</h2>
                            <span id="aom-order-status-badge"></span>
                            <span id="aom-payment-status-badge"></span>
                        </div>
                        <div id="aom-placed-date" style="font-size: 0.72rem; color: #94a3b8; margin-top: 2px;"></div>
                    </div>
                    <button type="button" id="close-admin-order-modal" style="background: none; border: none; color: #94a3b8; font-size: 1.2rem; cursor: pointer; padding: 0 4px; line-height: 1;">✕</button>
                </div>

                <!-- Stepper Lifecycle Timeline -->
                <div id="aom-stepper-container" style="margin-bottom: 12px; background: rgba(0,0,0,0.25); padding: 10px 12px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.06);">
                </div>

                <!-- 2-Column Info Grid -->
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 10px; margin-bottom: 12px;">
                    <!-- Left: Buyer & Commodity -->
                    <div style="background: rgba(0,0,0,0.2); padding: 10px 12px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.06);">
                        <h4 style="margin: 0 0 6px; font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-dim); font-weight: 700;">Buyer Information</h4>
                        <div id="aom-buyer-info" style="font-size: 0.78rem; line-height: 1.45; margin-bottom: 10px;"></div>

                        <h4 style="margin: 10px 0 6px; font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-dim); font-weight: 700;">Commodity &amp; GST Breakdown</h4>
                        <div id="aom-commodity-info" style="font-size: 0.78rem; line-height: 1.45;"></div>
                    </div>

                    <!-- Right: Payment & Invoicing -->
                    <div style="background: rgba(0,0,0,0.2); padding: 10px 12px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.06);">
                        <h4 style="margin: 0 0 6px; font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-dim); font-weight: 700;">Payment Verification</h4>
                        <div id="aom-payment-info" style="font-size: 0.78rem; line-height: 1.45; margin-bottom: 10px;"></div>

                        <h4 style="margin: 10px 0 6px; font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-dim); font-weight: 700;">Official GST Tax Invoice</h4>
                        <div id="aom-invoice-info" style="font-size: 0.78rem; line-height: 1.45;"></div>
                    </div>
                </div>

                <!-- Modal Action Footer -->
                <div id="aom-action-footer" style="display: flex; justify-content: flex-end; align-items: center; gap: 6px; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 10px; flex-wrap: wrap;">
                </div>
            </div>
        </div>

        <!-- Bottom Data Panels: Top Customers, Inventory Summary, Recent Activity (Content-Driven Height) -->
        <div class="grid grid-3" style="gap: 8px; margin-bottom: 0; align-items: start;">
            <div class="erp-bottom-panel">
                <h3 style="margin-bottom: 6px; color: var(--text-secondary); font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 700;">Top Customers</h3>
                <div id="top-customers-list">Loading...</div>
            </div>
            <div class="erp-bottom-panel" id="tyre-stock">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                    <h3 style="margin: 0; color: var(--text-secondary); font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 700;">Material Inventory Summary</h3>
                    <button id="toggle-stock-form-btn" style="padding: 2px 6px; font-size: 0.68rem; background: var(--brand-green-subtle); color: var(--brand-green); border: 1px solid var(--brand-green-border); border-radius: 4px; cursor: pointer; font-weight: 600;">➕ Add Stock</button>
                </div>
                <div id="stock-intake-form-wrap" style="display: none; margin-bottom: 8px; padding: 10px; background: rgba(0,0,0,0.3); border-radius: 6px; border: 1px solid var(--border);">
                    <form id="stock-intake-form">
                        <div style="margin-bottom: 6px;">
                            <label style="font-size: 0.7rem; color: var(--text-dim); display: block; margin-bottom: 2px;">Material Type</label>
                            <input type="text" id="si-type" value="Tyres" required style="width: 100%; padding: 5px 8px; background: rgba(0,0,0,0.4); border: 1px solid var(--border); color: #fff; border-radius: 4px; box-sizing: border-box; font-size: 0.76rem; margin-bottom: 0;">
                        </div>
                        <div style="margin-bottom: 6px;">
                            <label style="font-size: 0.7rem; color: var(--text-dim); display: block; margin-bottom: 2px;">Weight Received (kg)</label>
                            <input type="number" id="si-weight" placeholder="e.g. 5000" min="1" required style="width: 100%; padding: 5px 8px; background: rgba(0,0,0,0.4); border: 1px solid var(--border); color: #fff; border-radius: 4px; box-sizing: border-box; font-size: 0.76rem; margin-bottom: 0;">
                        </div>
                        <div style="margin-bottom: 8px;">
                            <label style="font-size: 0.7rem; color: var(--text-dim); display: block; margin-bottom: 2px;">Receipt Date</label>
                            <input type="date" id="si-date" required style="width: 100%; padding: 5px 8px; background: rgba(0,0,0,0.4); border: 1px solid var(--border); color: #fff; border-radius: 4px; box-sizing: border-box; font-size: 0.76rem; margin-bottom: 0;">
                        </div>
                        <button type="submit" id="si-submit-btn" style="width: 100%; padding: 6px; font-size: 0.74rem; font-weight: 600; background: var(--brand-green); color: white; border: none; border-radius: 4px; cursor: pointer;">Record Tyre Intake</button>
                    </form>
                </div>
                <div id="inventory-summary">Loading...</div>
            </div>
            <div class="erp-bottom-panel">
                <h3 style="margin-bottom: 6px; color: var(--text-secondary); font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 700;">Recent Activity</h3>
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
    const refreshAdminOrdersBtn = document.getElementById('refresh-admin-orders-btn');

    if (refreshAdminOrdersBtn) {
        refreshAdminOrdersBtn.onclick = () => {
            loadAdminOrders();
        };
    }

    const adminOrdersFilter = document.getElementById('admin-orders-filter');
    if (adminOrdersFilter) {
        adminOrdersFilter.onchange = () => {
            renderAdminOrdersTable();
        };
    }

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
                                <a href="/invoice.html" style="display: flex; justify-content: space-between; padding: 6px 10px; border-bottom: 1px solid var(--border); color: var(--text); text-decoration: none; font-size: 0.76rem;">
                                    <span><strong>${escapeHtml(i.invoice_number)}</strong> <small style="color: var(--text-dim)">(${escapeHtml(i.customer_name || 'Client')})</small></span>
                                    <strong style="color: var(--brand-amber)">₹${Number(i.total_amount || 0).toLocaleString('en-IN')}</strong>
                                </a>
                            `;
                        });
                        batchList.slice(0, 4).forEach(b => {
                            html += `
                                <a href="/reports.html#factory-logs" style="display: flex; justify-content: space-between; padding: 6px 10px; border-bottom: 1px solid var(--border); color: var(--text); text-decoration: none; font-size: 0.76rem;">
                                    <span><strong>${escapeHtml(b.batch_number)}</strong> <small style="color: var(--text-dim)">(${escapeHtml(b.status)})</small></span>
                                    <strong style="color: var(--brand-green);">${escapeHtml(b.input_tyres)} kg</strong>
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

    // Admin Order Details Modal Close Handling
    const adminOrderModalWrap = document.getElementById('admin-order-modal-wrap');
    const closeAdminOrderModalBtn = document.getElementById('close-admin-order-modal');
    if (closeAdminOrderModalBtn && adminOrderModalWrap) {
        closeAdminOrderModalBtn.onclick = () => {
            adminOrderModalWrap.style.display = 'none';
        };
        adminOrderModalWrap.onclick = (e) => {
            if (e.target === adminOrderModalWrap) {
                adminOrderModalWrap.style.display = 'none';
            }
        };
    }
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && adminOrderModalWrap && adminOrderModalWrap.style.display !== 'none') {
            adminOrderModalWrap.style.display = 'none';
        }
    });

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
                alertsContainer.innerHTML = stats.alerts.list.slice(0, 1).map(a => `
                    <div style="background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.25); border-radius: 6px; padding: 6px 12px; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <span style="font-size: 0.95rem;">⚠️</span>
                            <span style="background: rgba(239, 68, 68, 0.2); color: #fca5a5; font-size: 0.68rem; font-weight: 700; padding: 1px 5px; border-radius: 3px; text-transform: uppercase;">${escapeHtml(a.type)}</span>
                            <span style="font-size: 0.78rem; color: #f1f5f9; font-weight: 500;">${escapeHtml(a.message)}</span>
                        </div>
                        <a href="${window.bizHelpers.getAlertAction(a).href}" class="btn small" style="background: rgba(255,255,255,0.08); color: #fff; border: 1px solid rgba(255,255,255,0.15); text-decoration: none; font-size: 0.72rem; padding: 2px 8px; border-radius: 4px; font-weight: 600; display: inline-flex; align-items: center; gap: 3px;">
                            ${window.bizHelpers.getAlertAction(a).label} &rarr;
                        </a>
                    </div>
                `).join('');
            }

            if (notifPanel) {
                notifPanel.innerHTML = stats.alerts.list.map(a => `
                    <div style="padding: 8px 10px; border-bottom: 1px solid var(--border);">
                        <div style="margin-bottom: 4px; font-size: 0.78rem;"><strong style="color: var(--danger);">${escapeHtml(a.type)}</strong>: ${escapeHtml(a.message)}</div>
                        <a href="${window.bizHelpers.getAlertAction(a).href}" style="padding: 2px 8px; font-size: 0.72rem; text-decoration: none; background: var(--accent); color: white; border-radius: 4px;">${window.bizHelpers.getAlertAction(a).label}</a>
                    </div>
                `).join('');
            }
        } else {
            if (alertsContainer) alertsContainer.style.display = 'none';
            if (notifPanel) notifPanel.innerHTML = '<div style="padding: 10px; color: var(--text-dim); font-size: 0.78rem;">No active notifications.</div>';
        }

        // 2. Production Today & Yield & Revenue & Profit
        const ptEl = document.getElementById('production-today');
        const ayEl = document.getElementById('avg-yield');
        const revEl = document.getElementById('kpi-revenue');
        const profEl = document.getElementById('kpi-profit');

        const batchesToday = kpis?.today?.batches || 0;
        if (ptEl) ptEl.textContent = `${batchesToday} Batches`;
        if (ayEl) ayEl.textContent = `${kpis?.allTime?.avgYield || 0}%`;
        if (revEl) revEl.textContent = `₹ ${Number(stats?.summary?.totalRevenue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const revSubEl = document.getElementById('kpi-revenue-sub');
        if (revSubEl && stats?.summary?.grossBilled !== undefined) {
            const inr = (v) => `₹ ${Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            revSubEl.textContent = `Gross billed (incl. GST) ${inr(stats.summary.grossBilled)} · Receivables ${inr(stats.summary.receivables)}`;
        }
        if (profEl) profEl.textContent = `₹ ${Number(stats?.summary?.netProfit || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

        // 3. Material Stock KPI Cards (4 Cards)
        const kpiGrid = document.getElementById('kpi-grid');
        if (kpiGrid) {
            const truckSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2"><path d="M10 17h4V5H2v12h3"/><polygon points="14 5 19 8 19 17 14 17 14 5"/><circle cx="7.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="17.5" r="2.5"/></svg>`;
            const oilSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#D98C2B" stroke-width="2"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>`;
            const carbonSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`;
            const steelSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;

            kpiGrid.innerHTML = `
                ${renderKPICard('Tyres in Hand',               stats?.summary?.currentStock ?? kpis?.stock?.tyres,       kpis?.thisMonth?.tyres,   'kg', truckSvg)}
                ${renderKPICard('Pyrolysis Oil Stock',         stats?.summary?.currentOilStock ?? kpis?.stock?.oil,      kpis?.thisMonth?.oil,     'L',  oilSvg)}
                ${renderKPICard('Carbon Black Stock',          stats?.summary?.currentCarbonStock ?? kpis?.stock?.carbon, kpis?.thisMonth?.carbon,  'kg', carbonSvg)}
                ${renderKPICard('Recovered Steel Wire Stock',  stats?.summary?.currentSteelStock ?? kpis?.stock?.steel,   kpis?.thisMonth?.steel,   'kg', steelSvg)}
            `;
        }

        // 4. Top Customers
        const custContainer = document.getElementById('top-customers-list');
        if (custContainer) {
            if (stats && stats.strategy && stats.strategy.topBuyers && stats.strategy.topBuyers.length > 0) {
                custContainer.innerHTML = stats.strategy.topBuyers.slice(0, 4).map(b => `
                    <div style="display: flex; justify-content: space-between; padding: 3px 0; border-bottom: 1px solid rgba(255,255,255,0.04); font-size: 0.76rem;">
                        <span style="color: #e2e8f0; font-weight: 500;">${escapeHtml(b.buyer)}</span>
                        <strong style="color: var(--success);">₹${Number(b.total_profit || 0).toLocaleString('en-IN')}</strong>
                    </div>
                `).join('');
            } else {
                custContainer.innerHTML = '<div style="color: var(--text-dim); font-size: 0.72rem; padding: 4px 0;">No sales data available.</div>';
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
                <div style="display: flex; flex-direction: column; gap: 3px;">
                    <div style="display: flex; justify-content: space-between; padding: 2px 0; border-bottom: 1px solid rgba(255,255,255,0.04); font-size: 0.76rem;">
                        <span style="color: var(--text-secondary);">Tyres in Hand</span>
                        <strong style="color: #fff;">${Number(tyreVal || 0).toLocaleString('en-IN')} kg</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between; padding: 2px 0; border-bottom: 1px solid rgba(255,255,255,0.04); font-size: 0.76rem;">
                        <span style="color: var(--text-secondary);">Pyrolysis Oil Stock</span>
                        <strong style="color: #fff;">${Number(oilVal || 0).toLocaleString('en-IN')} L</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between; padding: 2px 0; border-bottom: 1px solid rgba(255,255,255,0.04); font-size: 0.76rem;">
                        <span style="color: var(--text-secondary);">Carbon Black Stock</span>
                        <strong style="color: #fff;">${Number(carbonVal || 0).toLocaleString('en-IN')} kg</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between; padding: 2px 0; font-size: 0.76rem;">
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
                    ...batches.map(b  => ({ tag: 'BATCH', text: `${b.batch_number} (${b.status})`, date: b.date || b.created_at, color: '#1FAA6B' })),
                    ...invoices.map(i => ({ tag: 'INV', text: `${i.invoice_number} (${i.payment_status})`, date: i.invoice_date || i.created_at, color: '#D98C2B' })),
                    ...expenses.map(e => ({ tag: 'EXP', text: `${e.type} (₹${Number(e.amount || 0).toLocaleString('en-IN')})`, date: e.date || e.created_at, color: '#f87171' })),
                    ...stock.map(s    => ({ tag: 'STOCK', text: `${Number(s.weight || 0).toLocaleString('en-IN')} kg`, date: s.date || s.created_at, color: '#94a3b8' })),
                    ...sales.map(s   => ({ tag: 'SALE', text: `${s.product_type} (${Number(s.quantity || 0).toLocaleString('en-IN')} to ${s.buyer})`, date: s.date || s.created_at, color: '#34d399' })),
                ].sort((a, b) => new Date(b.date || Date.now()) - new Date(a.date || Date.now())).slice(0, 4);

                if (activities.length === 0) {
                    recentContainer.innerHTML = '<div style="color: var(--text-secondary); font-size: 0.72rem; padding: 4px 0;">No recent activity found.</div>';
                } else {
                    recentContainer.innerHTML = activities.map(a => `
                        <div style="padding: 3px 0; border-bottom: 1px solid rgba(255,255,255,0.04); display: flex; align-items: center; gap: 6px; font-size: 0.74rem;">
                            <span style="font-size: 0.64rem; font-weight: 700; padding: 1px 4px; border-radius: 3px; background: rgba(255,255,255,0.06); color: ${a.color};">${escapeHtml(a.tag)}</span>
                            <div style="flex: 1; min-width: 0;">
                                <div style="color: #e2e8f0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(a.text)}</div>
                                <div style="font-size: 0.66rem; color: var(--text-secondary);">${escapeHtml(a.date)}</div>
                            </div>
                        </div>
                    `).join('');
                }
            } catch (e) {
                console.error('Recent Activity error:', e);
                recentContainer.innerHTML = '<div style="color: var(--text-secondary); font-size: 0.72rem;">Could not load activity.</div>';
            }
        }

        // 7. Load Incoming Procurement Orders
        await loadAdminOrders();

    } catch (e) {
        console.error("Dashboard Load Error", e);
        window.bizHelpers.createFlash("Failed to load dashboard data", "error");
    }
}

let cachedAdminOrders = [];

function getAdminOrderPriority(o) {
    if (!o) return 8;
    // 1. Payment verification needed
    if (o.payment_status === 'Pending Verification') return 1;
    // 2. Paid but awaiting acceptance & invoicing
    if ((o.payment_status === 'Paid' || o.payment_status === 'Success') && (o.status === 'Pending Approval' || o.status === 'Pending Payment')) return 2;
    // 3. Accepted / Processing (Active)
    if (o.status === 'Accepted' || o.status === 'Processing') return 3;
    // 4. Shipped / Dispatched (Active)
    if (o.status === 'Shipped') return 4;
    // 5. Pending payment from buyer
    if (o.payment_status === 'Pending' || o.status === 'Pending Payment') return 5;
    // 6. Completed
    if (o.status === 'Completed') return 6;
    // 7. Terminal / Rejected / Cancelled / Failed
    if (o.status === 'Rejected' || o.status === 'Cancelled' || o.payment_status === 'Failed' || o.payment_status === 'Refunded') return 7;
    return 8;
}

function sortAdminOrders(orders) {
    return [...orders].sort((a, b) => {
        const pA = getAdminOrderPriority(a);
        const pB = getAdminOrderPriority(b);
        if (pA !== pB) return pA - pB;
        const timeA = new Date(a.created_at || 0).getTime();
        const timeB = new Date(b.created_at || 0).getTime();
        if (timeB !== timeA) return timeB - timeA;
        return (Number(b.id) || 0) - (Number(a.id) || 0);
    });
}

function filterAdminOrders(orders, filterVal) {
    if (!filterVal || filterVal === 'ALL') return orders;
    return orders.filter(o => {
        const p = getAdminOrderPriority(o);
        switch (filterVal) {
            case 'ACTION_REQUIRED':
                return p === 1 || p === 2;
            case 'PENDING_PAYMENT':
                return o.payment_status === 'Pending' || o.status === 'Pending Payment';
            case 'PAYMENT_VERIFICATION':
                return o.payment_status === 'Pending Verification';
            case 'PENDING_APPROVAL':
                return o.status === 'Pending Approval';
            case 'ACCEPTED_PROCESSING':
                return o.status === 'Accepted' || o.status === 'Processing';
            case 'SHIPPED':
                return o.status === 'Shipped';
            case 'COMPLETED':
                return o.status === 'Completed';
            case 'REJECTED':
                return o.status === 'Rejected' || o.status === 'Cancelled';
            default:
                return true;
        }
    });
}

function renderAdminOrdersTable() {
    const tbody = document.getElementById('admin-orders-tbody');
    const badge = document.getElementById('admin-orders-badge');
    const filterSelect = document.getElementById('admin-orders-filter');
    if (!tbody) return;

    // Calculate action-required badge count across all orders
    let pendingActionCount = 0;
    cachedAdminOrders.forEach(o => {
        const p = getAdminOrderPriority(o);
        if (p === 1 || p === 2) pendingActionCount++;
    });

    if (badge) {
        if (pendingActionCount > 0) {
            badge.textContent = `⚡ ${pendingActionCount} Action${pendingActionCount > 1 ? 's' : ''} Required`;
            badge.style.display = 'inline-block';
        } else {
            badge.style.display = 'none';
        }
    }

    if (cachedAdminOrders.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 24px; color: #94a3b8;">No buyer procurement orders recorded yet.</td></tr>';
        return;
    }

    const currentFilter = filterSelect ? filterSelect.value : 'ALL';
    const sortedOrders = sortAdminOrders(cachedAdminOrders);
    const displayedOrders = filterAdminOrders(sortedOrders, currentFilter);

    if (displayedOrders.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 24px; color: #94a3b8;">No orders match the selected filter (${filterSelect ? filterSelect.options[filterSelect.selectedIndex].text : currentFilter}).</td></tr>`;
        return;
    }

    const unitMap = { 'Oil': 'L', 'Carbon Black': 'kg', 'Steel': 'kg' };

    tbody.innerHTML = displayedOrders.map(o => {
        const unit = unitMap[o.product_type] || 'units';
        const orderRef = o.order_ref || `#BK-${String(o.id).padStart(4, '0')}`;
        const taxable = Number(o.taxable_amount || (o.unit_price * o.quantity) || 0);
        const gst = Number(o.tax_amount || (taxable * 0.18) || 0);
        const total = Number(o.grand_total || o.total_price || (taxable + gst) || 0);
        const placedDateStr = new Date(o.created_at || Date.now()).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

        // Payment badge
        let payBadge = `<span style="padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; font-weight: 700; background: rgba(217,140,43,0.15); color: #fbbf24; border: 1px solid rgba(217,140,43,0.3); white-space: nowrap;">Pending</span>`;
        if (o.payment_status === 'Pending Verification') {
            payBadge = `<span style="padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; font-weight: 700; background: rgba(217,140,43,0.25); color: #f59e0b; border: 1px solid rgba(217,140,43,0.5); white-space: nowrap;">UTR Verification</span>`;
        } else if (o.payment_status === 'Paid' || o.payment_status === 'Success') {
            payBadge = `<span style="padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; font-weight: 700; background: rgba(31,170,107,0.18); color: #34d399; border: 1px solid rgba(31,170,107,0.4); white-space: nowrap;">Paid</span>`;
        } else if (o.payment_status === 'Failed' || o.payment_status === 'Refunded') {
            payBadge = `<span style="padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; font-weight: 700; background: rgba(239,68,68,0.15); color: #fca5a5; border: 1px solid rgba(239,68,68,0.3); white-space: nowrap;">${escapeHtml(o.payment_status)}</span>`;
        }

        // Order status badge
        let statusBadge = `<span style="padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; font-weight: 600; background: rgba(148,163,184,0.15); color: #cbd5e1; border: 1px solid rgba(148,163,184,0.3); white-space: nowrap;">${escapeHtml(o.status)}</span>`;
        if (o.status === 'Accepted' || o.status === 'Processing') {
            statusBadge = `<span style="padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; font-weight: 700; background: rgba(31,170,107,0.15); color: #34d399; border: 1px solid rgba(31,170,107,0.3); white-space: nowrap;">Accepted</span>`;
        } else if (o.status === 'Shipped') {
            statusBadge = `<span style="padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; font-weight: 700; background: rgba(31,170,107,0.25); color: #6ee7b7; border: 1px solid rgba(31,170,107,0.5); white-space: nowrap;">Shipped</span>`;
        } else if (o.status === 'Completed') {
            statusBadge = `<span style="padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; font-weight: 700; background: rgba(31,170,107,0.3); color: #a7f3d0; border: 1px solid rgba(31,170,107,0.6); white-space: nowrap;">Completed</span>`;
        } else if (o.status === 'Rejected' || o.status === 'Cancelled') {
            statusBadge = `<span style="padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; font-weight: 700; background: rgba(239,68,68,0.15); color: #fca5a5; border: 1px solid rgba(239,68,68,0.3); white-space: nowrap;">${escapeHtml(o.status)}</span>`;
        }

        // Action buttons
        let actionBtns = [];

        // 1. Primary contextual action button
        if (o.payment_status === 'Pending Verification') {
            actionBtns.push(`<button class="btn small btn-verify-pay" data-id="${escapeHtml(o.id)}" data-ref="${escapeHtml(orderRef)}" data-utr="${escapeHtml(o.payment_reference || '')}" style="background: var(--brand-amber); color: #000; font-weight: 700; border: none; padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; cursor: pointer; white-space: nowrap; line-height: 1.2;">✓ Verify</button>`);
        } else if ((o.payment_status === 'Paid' || o.payment_status === 'Success') && (o.status === 'Pending Approval' || o.status === 'Pending Payment')) {
            actionBtns.push(`<button class="btn small btn-accept-order" data-id="${escapeHtml(o.id)}" data-ref="${escapeHtml(orderRef)}" style="background: var(--brand-green); color: #fff; font-weight: 700; border: none; padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; cursor: pointer; white-space: nowrap; line-height: 1.2;">✓ Accept</button>`);
        } else if (o.status === 'Accepted' || o.status === 'Processing') {
            actionBtns.push(`<button class="btn small btn-ship-order" data-id="${escapeHtml(o.id)}" style="background: rgba(31,170,107,0.2); color: #34d399; border: 1px solid rgba(31,170,107,0.4); padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; cursor: pointer; white-space: nowrap; line-height: 1.2;">Ship</button>`);
        } else if (o.status === 'Shipped') {
            actionBtns.push(`<button class="btn small btn-complete-order" data-id="${escapeHtml(o.id)}" style="background: rgba(31,170,107,0.3); color: #a7f3d0; border: 1px solid rgba(31,170,107,0.6); padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; cursor: pointer; white-space: nowrap; line-height: 1.2;">✓ Complete</button>`);
        }

        if (o.payment_status === 'Pending Verification') {
            actionBtns.push(`<button class="btn small btn-reject-pay" data-id="${escapeHtml(o.id)}" data-ref="${escapeHtml(orderRef)}" title="Payment not received: ask the buyer to pay again" style="background: rgba(239,68,68,0.12); color: #fca5a5; border: 1px solid rgba(239,68,68,0.25); padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; cursor: pointer; white-space: nowrap; line-height: 1.2;">✕ Payment</button>`);
        }

        // 2. Details button (opens modal)
        actionBtns.push(`<button class="btn small btn-view-order-details" data-id="${escapeHtml(o.id)}" style="background: rgba(255,255,255,0.08); color: #cbd5e1; border: 1px solid rgba(255,255,255,0.15); padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; cursor: pointer; white-space: nowrap; line-height: 1.2;">Details</button>`);

        // 3. Download PDF invoice button
        if (o.invoice_id) {
            actionBtns.push(`<button class="btn small btn-download-inv" data-id="${escapeHtml(o.id)}" data-num="${escapeHtml(o.invoice_number || 'INV')}" style="background: rgba(255,255,255,0.06); color: #fff; border: 1px solid rgba(255,255,255,0.12); padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; cursor: pointer; white-space: nowrap; line-height: 1.2;" title="Download GST Tax Invoice PDF">PDF</button>`);
        }

        // 4. Reject button
        // Orders can be rejected / cancelled only before they ship (Phase 3 / C5).
        if (['Pending Payment', 'Pending Approval', 'Accepted', 'Processing'].includes(o.status)) {
            actionBtns.push(`<button class="btn small btn-reject-order" data-id="${escapeHtml(o.id)}" data-ref="${escapeHtml(orderRef)}" style="background: rgba(239,68,68,0.12); color: #fca5a5; border: 1px solid rgba(239,68,68,0.25); padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; cursor: pointer; white-space: nowrap; line-height: 1.2;">Reject</button>`);
        }

        return `
            <tr>
                <td>
                    <a href="javascript:void(0);" class="order-ref-link" data-id="${escapeHtml(o.id)}" style="color: var(--brand-amber); font-weight: 700; text-decoration: none; border-bottom: 1px dashed rgba(217,140,43,0.4); display: inline-block;">${escapeHtml(orderRef)}</a>
                    <div style="font-size: 0.68rem; color: #94a3b8; margin-top: 1px;">${escapeHtml(placedDateStr)}</div>
                    ${o.invoice_number ? `<div style="font-size: 0.68rem; color: #34d399; margin-top: 1px;">Inv: ${escapeHtml(o.invoice_number)}</div>` : ''}
                </td>
                <td>
                    <strong style="color: #ffffff; display: block; font-size: 0.82rem;">${escapeHtml(o.customer_name || 'Buyer')}</strong>
                    <span style="font-size: 0.72rem; color: #94a3b8;">${escapeHtml(o.buyer_email || o.customer_email || '')}</span>
                    ${o.delivery_address ? `<div style="font-size: 0.68rem; color: #64748b; margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 170px;">📍 ${escapeHtml(o.delivery_address)}</div>` : ''}
                </td>
                <td>
                    <strong style="color: #fff; font-size: 0.8rem;">${escapeHtml(o.product_type)}</strong>
                    <div style="font-size: 0.72rem; color: #cbd5e1; margin-top: 1px;">${Number(o.quantity).toLocaleString('en-IN')} ${escapeHtml(unit)} @ ₹${Number(o.unit_price || 0).toFixed(2)}</div>
                </td>
                <td>
                    <div style="font-size: 0.7rem; color: #94a3b8;">Taxable: ₹${taxable.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
                    <div style="font-size: 0.7rem; color: #94a3b8;">GST 18%: ₹${gst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
                    <strong style="color: #ffffff; font-size: 0.8rem; display: block; margin-top: 1px;">Total: ₹${total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong>
                </td>
                <td>
                    ${payBadge}
                    ${o.payment_reference ? `<div style="font-size: 0.68rem; color: #cbd5e1; margin-top: 2px;">Ref: <code>${escapeHtml(o.payment_reference)}</code></div>` : ''}
                </td>
                <td>
                    ${statusBadge}
                    ${Number(o.refund_due) ? `<div style="margin-top: 2px;"><span style="padding: 1px 5px; border-radius: 4px; font-size: 0.66rem; font-weight: 700; background: rgba(251,191,36,0.15); color: #fbbf24; border: 1px solid rgba(251,191,36,0.35);">Refund due</span></div>` : ''}
                    ${o.rejection_reason ? `<div style="font-size: 0.68rem; color: #fca5a5; margin-top: 1px;">Reason: ${escapeHtml(o.rejection_reason)}</div>` : ''}
                </td>
                <td style="text-align: right;">
                    <div style="display: flex; gap: 3px; justify-content: flex-end; align-items: center; white-space: nowrap; flex-wrap: nowrap;">
                        ${actionBtns.join('')}
                    </div>
                </td>
            </tr>
        `;
    }).join('');

    // Wire event handlers for table buttons & links
    tbody.querySelectorAll('.order-ref-link, .btn-view-order-details').forEach(el => {
        el.addEventListener('click', () => {
            const id = el.dataset.id;
            openAdminOrderModal(id);
        });
    });

    tbody.querySelectorAll('.btn-verify-pay').forEach(btn => {
        btn.addEventListener('click', () => handleVerifyPayment(btn.dataset.id, btn.dataset.ref, btn.dataset.utr));
    });

    tbody.querySelectorAll('.btn-reject-pay').forEach(btn => {
        btn.addEventListener('click', () => handleRejectPayment(btn.dataset.id, btn.dataset.ref));
    });

    tbody.querySelectorAll('.btn-accept-order').forEach(btn => {
        btn.addEventListener('click', () => handleAcceptOrder(btn.dataset.id, btn.dataset.ref));
    });

    tbody.querySelectorAll('.btn-ship-order').forEach(btn => {
        btn.addEventListener('click', () => handleShipOrder(btn.dataset.id));
    });

    tbody.querySelectorAll('.btn-complete-order').forEach(btn => {
        btn.addEventListener('click', () => handleCompleteOrder(btn.dataset.id));
    });

    tbody.querySelectorAll('.btn-reject-order').forEach(btn => {
        btn.addEventListener('click', () => handleRejectOrder(btn.dataset.id, btn.dataset.ref));
    });

    tbody.querySelectorAll('.btn-download-inv').forEach(btn => {
        btn.addEventListener('click', () => handleDownloadInvoice(btn.dataset.id, btn.dataset.num));
    });
}

function openAdminOrderModal(orderId) {
    const order = cachedAdminOrders.find(o => String(o.id) === String(orderId));
    const modalWrap = document.getElementById('admin-order-modal-wrap');
    if (!order || !modalWrap) return;

    const iconMap = { 'Oil': '🛢️', 'Carbon Black': '⚫', 'Steel': '⚙️' };
    const unitMap = { 'Oil': 'L', 'Carbon Black': 'kg', 'Steel': 'kg' };
    const prodIcon = iconMap[order.product_type] || '📦';
    const unit = unitMap[order.product_type] || 'units';
    const orderRef = order.order_ref || `#BK-${String(order.id).padStart(4, '0')}`;
    const taxable = Number(order.taxable_amount || (order.unit_price * order.quantity) || 0);
    const gst = Number(order.tax_amount || (taxable * 0.18) || 0);
    const cgst = gst / 2;
    const sgst = gst / 2;
    const total = Number(order.grand_total || order.total_price || (taxable + gst) || 0);
    const placedDateStr = new Date(order.created_at || Date.now()).toLocaleString('en-IN', {
        day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });

    // 1. Header
    const titleEl = document.getElementById('aom-order-ref');
    const placedDateEl = document.getElementById('aom-placed-date');
    const orderStatusBadgeEl = document.getElementById('aom-order-status-badge');
    const payStatusBadgeEl = document.getElementById('aom-payment-status-badge');

    if (titleEl) titleEl.textContent = `Procurement Order ${orderRef}`;
    if (placedDateEl) placedDateEl.textContent = `Placed on: ${placedDateStr}`;

    // Order status badge
    let statusBadgeHtml = `<span style="padding: 3px 8px; border-radius: 6px; font-size: 0.72rem; font-weight: 600; background: rgba(148,163,184,0.15); color: #cbd5e1; border: 1px solid rgba(148,163,184,0.3);">${escapeHtml(order.status)}</span>`;
    if (order.status === 'Accepted' || order.status === 'Processing') {
        statusBadgeHtml = `<span style="padding: 3px 8px; border-radius: 6px; font-size: 0.72rem; font-weight: 700; background: rgba(31,170,107,0.15); color: #34d399; border: 1px solid rgba(31,170,107,0.3);">✓ Accepted &amp; Invoiced</span>`;
    } else if (order.status === 'Shipped') {
        statusBadgeHtml = `<span style="padding: 3px 8px; border-radius: 6px; font-size: 0.72rem; font-weight: 700; background: rgba(31,170,107,0.25); color: #6ee7b7; border: 1px solid rgba(31,170,107,0.5);">🚚 Shipped</span>`;
    } else if (order.status === 'Completed') {
        statusBadgeHtml = `<span style="padding: 3px 8px; border-radius: 6px; font-size: 0.72rem; font-weight: 700; background: rgba(31,170,107,0.3); color: #a7f3d0; border: 1px solid rgba(31,170,107,0.6);">✅ Completed</span>`;
    } else if (order.status === 'Rejected' || order.status === 'Cancelled') {
        statusBadgeHtml = `<span style="padding: 3px 8px; border-radius: 6px; font-size: 0.72rem; font-weight: 700; background: rgba(239,68,68,0.15); color: #fca5a5; border: 1px solid rgba(239,68,68,0.3);">${escapeHtml(order.status)}</span>`;
    }
    if (orderStatusBadgeEl) orderStatusBadgeEl.innerHTML = statusBadgeHtml;

    // Payment status badge
    let payBadgeHtml = `<span style="padding: 3px 8px; border-radius: 6px; font-size: 0.72rem; font-weight: 700; background: rgba(217,140,43,0.15); color: #fbbf24; border: 1px solid rgba(217,140,43,0.3);">⏳ ${escapeHtml(order.payment_status || 'Pending')}</span>`;
    if (order.payment_status === 'Pending Verification') {
        payBadgeHtml = `<span style="padding: 3px 8px; border-radius: 6px; font-size: 0.72rem; font-weight: 700; background: rgba(217,140,43,0.25); color: #f59e0b; border: 1px solid rgba(217,140,43,0.5);">🔍 UTR Pending Verification</span>`;
    } else if (order.payment_status === 'Paid' || order.payment_status === 'Success') {
        payBadgeHtml = `<span style="padding: 3px 8px; border-radius: 6px; font-size: 0.72rem; font-weight: 700; background: rgba(31,170,107,0.18); color: #34d399; border: 1px solid rgba(31,170,107,0.4);">✓ Paid</span>`;
    } else if (order.payment_status === 'Failed' || order.payment_status === 'Refunded') {
        payBadgeHtml = `<span style="padding: 3px 8px; border-radius: 6px; font-size: 0.72rem; font-weight: 700; background: rgba(239,68,68,0.15); color: #fca5a5; border: 1px solid rgba(239,68,68,0.3);">${escapeHtml(order.payment_status)}</span>`;
    }
    if (payStatusBadgeEl) payStatusBadgeEl.innerHTML = payBadgeHtml;

    // 2. Lifecycle Stepper Timeline
    const stepperContainer = document.getElementById('aom-stepper-container');
    if (stepperContainer) {
        if (order.status === 'Rejected' || order.status === 'Cancelled') {
            stepperContainer.innerHTML = `
                <div style="background: rgba(239,68,68,0.15); border: 1px solid rgba(239,68,68,0.35); border-radius: 6px; padding: 10px 14px; color: #fca5a5; font-size: 0.83rem;">
                    <strong>✕ Order ${escapeHtml(order.status)}:</strong> ${escapeHtml(order.rejection_reason || 'Order rejected by administration.')}
                </div>
            `;
        } else {
            const isStep1Done = true;
            const isStep2Done = order.payment_status === 'Paid' || order.payment_status === 'Success';
            const isStep2Active = order.payment_status === 'Pending Verification';
            const isStep3Done = order.status === 'Accepted' || order.status === 'Processing' || order.status === 'Shipped' || order.status === 'Completed' || Boolean(order.invoice_id);
            const isStep3Active = isStep2Done && (order.status === 'Pending Approval' || order.status === 'Pending Payment');
            const isStep4Done = order.status === 'Shipped' || order.status === 'Completed';
            const isStep4Active = isStep3Done && (order.status === 'Accepted' || order.status === 'Processing');
            const isStep5Done = order.status === 'Completed';

            const renderStep = (num, label, isDone, isActive) => {
                let circleStyle = 'background: rgba(255,255,255,0.06); color: #64748b; border: 1px solid rgba(255,255,255,0.15);';
                let labelStyle = 'color: #64748b;';
                if (isDone) {
                    circleStyle = 'background: #1FAA6B; color: #fff; border: 1px solid #1FAA6B;';
                    labelStyle = 'color: #34d399; font-weight: 700;';
                } else if (isActive) {
                    circleStyle = 'background: #D98C2B; color: #000; border: 1px solid #D98C2B; font-weight: 800;';
                    labelStyle = 'color: #fbbf24; font-weight: 700;';
                }
                return `
                    <div style="display: flex; flex-direction: column; align-items: center; text-align: center; flex: 1; min-width: 80px;">
                        <div style="width: 26px; height: 26px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 0.75rem; margin-bottom: 4px; ${circleStyle}">
                            ${isDone ? '✓' : num}
                        </div>
                        <span style="font-size: 0.7rem; line-height: 1.2; ${labelStyle}">${label}</span>
                    </div>
                `;
            };

            stepperContainer.innerHTML = `
                <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 4px; position: relative;">
                    ${renderStep(1, '1. Placed', isStep1Done, false)}
                    <div style="flex: 1; height: 2px; background: ${isStep2Done ? '#1FAA6B' : 'rgba(255,255,255,0.1)'}; margin-top: 13px;"></div>
                    ${renderStep(2, '2. Payment Check', isStep2Done, isStep2Active)}
                    <div style="flex: 1; height: 2px; background: ${isStep3Done ? '#1FAA6B' : 'rgba(255,255,255,0.1)'}; margin-top: 13px;"></div>
                    ${renderStep(3, '3. Accept &amp; Invoice', isStep3Done, isStep3Active)}
                    <div style="flex: 1; height: 2px; background: ${isStep4Done ? '#1FAA6B' : 'rgba(255,255,255,0.1)'}; margin-top: 13px;"></div>
                    ${renderStep(4, '4. Dispatch', isStep4Done, isStep4Active)}
                    <div style="flex: 1; height: 2px; background: ${isStep5Done ? '#1FAA6B' : 'rgba(255,255,255,0.1)'}; margin-top: 13px;"></div>
                    ${renderStep(5, '5. Completed', isStep5Done, false)}
                </div>
            `;
        }
    }

    // 3. Buyer Info
    const buyerInfoEl = document.getElementById('aom-buyer-info');
    if (buyerInfoEl) {
        buyerInfoEl.innerHTML = `
            <div style="margin-bottom: 4px;"><span style="color: var(--text-dim);">Customer / Buyer:</span> <strong style="color: #fff;">${escapeHtml(order.customer_name || 'Buyer')}</strong></div>
            <div style="margin-bottom: 4px;"><span style="color: var(--text-dim);">Email:</span> <span style="color: #e2e8f0;">${escapeHtml(order.buyer_email || order.customer_email || '—')}</span></div>
            <div><span style="color: var(--text-dim);">Delivery Destination:</span> <span style="color: #e2e8f0;">${escapeHtml(order.delivery_address || 'Plant-gate Delivery / Self-Arranged')}</span></div>
        `;
    }

    // 4. Commodity & GST Breakdown
    const commodityInfoEl = document.getElementById('aom-commodity-info');
    if (commodityInfoEl) {
        commodityInfoEl.innerHTML = `
            <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                <span style="color: var(--text-dim);">Product:</span>
                <strong style="color: #fff;">${prodIcon} ${escapeHtml(order.product_type)}</strong>
            </div>
            <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                <span style="color: var(--text-dim);">Order Quantity:</span>
                <span style="color: #e2e8f0; font-weight: 600;">${Number(order.quantity).toLocaleString('en-IN')} ${escapeHtml(unit)}</span>
            </div>
            <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                <span style="color: var(--text-dim);">Unit Price Rate:</span>
                <span style="color: #e2e8f0;">₹${Number(order.unit_price || 0).toFixed(2)} / ${escapeHtml(unit)}</span>
            </div>
            <div style="border-top: 1px dashed rgba(255,255,255,0.08); margin: 6px 0;"></div>
            <div style="display: flex; justify-content: space-between; margin-bottom: 3px; font-size: 0.78rem;">
                <span style="color: var(--text-dim);">Taxable Value:</span>
                <span>₹${taxable.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
            </div>
            <div style="display: flex; justify-content: space-between; margin-bottom: 3px; font-size: 0.78rem;">
                <span style="color: var(--text-dim);">CGST (9.0%):</span>
                <span>₹${cgst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
            </div>
            <div style="display: flex; justify-content: space-between; margin-bottom: 3px; font-size: 0.78rem;">
                <span style="color: var(--text-dim);">SGST (9.0%):</span>
                <span>₹${sgst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
            </div>
            <div style="display: flex; justify-content: space-between; margin-top: 6px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.1); font-size: 0.92rem;">
                <strong style="color: var(--brand-amber);">Grand Total (incl. 18% GST):</strong>
                <strong style="color: #ffffff;">₹${total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong>
            </div>
        `;
    }

    // 5. Payment Info
    const paymentInfoEl = document.getElementById('aom-payment-info');
    if (paymentInfoEl) {
        paymentInfoEl.innerHTML = `
            <div style="margin-bottom: 6px;"><span style="color: var(--text-dim);">Payment Status:</span> ${payBadgeHtml}</div>
            <div style="margin-bottom: 6px;"><span style="color: var(--text-dim);">Payment Method:</span> <span style="color: #e2e8f0; font-weight: 500;">${escapeHtml(order.payment_method || 'Bank Transfer')}</span></div>
            <div style="margin-bottom: 6px;">
                <span style="color: var(--text-dim);">UTR / Reference:</span>
                ${order.payment_reference ? 
                    `<code style="background: rgba(0,0,0,0.5); padding: 3px 8px; border-radius: 4px; color: #fbbf24; font-size: 0.88rem; font-weight: 700; border: 1px solid rgba(217,140,43,0.3); display: inline-block; margin-top: 2px;">${escapeHtml(order.payment_reference)}</code>` 
                    : '<span style="color: #94a3b8; font-style: italic;">Not submitted yet</span>'}
            </div>
        `;
    }

    // 6. Invoice Info
    const invoiceInfoEl = document.getElementById('aom-invoice-info');
    if (invoiceInfoEl) {
        if (order.invoice_id) {
            invoiceInfoEl.innerHTML = `
                <div style="margin-bottom: 6px;"><span style="color: var(--text-dim);">Invoice Number:</span> <strong style="color: #34d399; font-size: 0.95rem;">${escapeHtml(order.invoice_number || 'INV')}</strong></div>
                <div style="margin-bottom: 8px;"><span style="color: var(--text-dim);">Invoice Status:</span> <span style="color: #34d399; font-weight: 600;">✓ Generated &amp; Registered</span></div>
                <button type="button" id="aom-btn-download-inv" class="btn small" style="background: rgba(31,170,107,0.2); color: #34d399; border: 1px solid rgba(31,170,107,0.4); padding: 6px 12px; border-radius: 6px; font-size: 0.78rem; font-weight: 600; cursor: pointer; display: flex; align-items: center; gap: 6px;">
                    📄 Download Official GST Tax Invoice (PDF)
                </button>
            `;
            const dlBtn = document.getElementById('aom-btn-download-inv');
            if (dlBtn) dlBtn.onclick = () => handleDownloadInvoice(order.id, order.invoice_number || 'INV');
        } else {
            invoiceInfoEl.innerHTML = `
                <div style="color: #94a3b8; font-style: italic; padding: 6px 0;">
                    Tax invoice has not been generated yet. It will automatically be generated in accordance with statutory 18% GST once Admin verifies payment and clicks Accept.
                </div>
            `;
        }
    }

    // 7. Modal Action Footer
    const footerEl = document.getElementById('aom-action-footer');
    if (footerEl) {
        let footerBtns = [];

        // Close button
        footerBtns.push(`<button type="button" id="aom-close-btn" class="btn secondary" style="padding: 7px 14px; font-size: 0.8rem; cursor: pointer; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); color: #cbd5e1; border-radius: 6px;">Close</button>`);

        // Verify Payment button
        if (order.payment_status === 'Pending Verification') {
            footerBtns.push(`<button type="button" id="aom-verify-pay-btn" class="btn" style="background: var(--brand-amber); color: #000; font-weight: 700; border: none; padding: 7px 16px; border-radius: 6px; font-size: 0.8rem; cursor: pointer;">✓ Verify Payment (Mark Paid)</button>`);
        }

        // Accept & Invoice button
        if ((order.payment_status === 'Paid' || order.payment_status === 'Success') && (order.status === 'Pending Approval' || order.status === 'Pending Payment')) {
            footerBtns.push(`<button type="button" id="aom-accept-btn" class="btn" style="background: var(--brand-green); color: #fff; font-weight: 700; border: none; padding: 7px 16px; border-radius: 6px; font-size: 0.8rem; cursor: pointer;">✓ Accept Order &amp; Generate GST Invoice</button>`);
        }

        // Ship button
        if (order.status === 'Accepted' || order.status === 'Processing') {
            footerBtns.push(`<button type="button" id="aom-ship-btn" class="btn" style="background: rgba(31,170,107,0.25); color: #34d399; border: 1px solid rgba(31,170,107,0.5); padding: 7px 16px; border-radius: 6px; font-size: 0.8rem; font-weight: 700; cursor: pointer;">🚚 Mark Shipped (Deduct Finished Goods Stock)</button>`);
        }

        // Complete button
        if (order.status === 'Shipped') {
            footerBtns.push(`<button type="button" id="aom-complete-btn" class="btn" style="background: rgba(31,170,107,0.35); color: #a7f3d0; border: 1px solid rgba(31,170,107,0.7); padding: 7px 16px; border-radius: 6px; font-size: 0.8rem; font-weight: 700; cursor: pointer;">✅ Mark Order as Completed</button>`);
        }

        // Reject Payment button
        if (order.payment_status === 'Pending Verification') {
            footerBtns.push(`<button type="button" id="aom-reject-pay-btn" class="btn" style="background: rgba(239,68,68,0.15); color: #fca5a5; border: 1px solid rgba(239,68,68,0.3); padding: 7px 14px; border-radius: 6px; font-size: 0.8rem; cursor: pointer;">✕ Payment Not Received</button>`);
        }

        // Reject button (only before shipping)
        if (['Pending Payment', 'Pending Approval', 'Accepted', 'Processing'].includes(order.status)) {
            footerBtns.push(`<button type="button" id="aom-reject-btn" class="btn" style="background: rgba(239,68,68,0.15); color: #fca5a5; border: 1px solid rgba(239,68,68,0.3); padding: 7px 14px; border-radius: 6px; font-size: 0.8rem; cursor: pointer;">✕ Reject Order</button>`);
        }

        footerEl.innerHTML = footerBtns.join('');

        // Wire modal action footer events
        const aomCloseBtn = document.getElementById('aom-close-btn');
        if (aomCloseBtn) aomCloseBtn.onclick = () => { modalWrap.style.display = 'none'; };

        const aomVerifyBtn = document.getElementById('aom-verify-pay-btn');
        if (aomVerifyBtn) aomVerifyBtn.onclick = () => handleVerifyPayment(order.id, orderRef, order.payment_reference);

        const aomRejectPayBtn = document.getElementById('aom-reject-pay-btn');
        if (aomRejectPayBtn) aomRejectPayBtn.onclick = () => handleRejectPayment(order.id, orderRef);

        const aomAcceptBtn = document.getElementById('aom-accept-btn');
        if (aomAcceptBtn) aomAcceptBtn.onclick = () => handleAcceptOrder(order.id, orderRef);

        const aomShipBtn = document.getElementById('aom-ship-btn');
        if (aomShipBtn) aomShipBtn.onclick = () => handleShipOrder(order.id);

        const aomCompleteBtn = document.getElementById('aom-complete-btn');
        if (aomCompleteBtn) aomCompleteBtn.onclick = () => handleCompleteOrder(order.id);

        const aomRejectBtn = document.getElementById('aom-reject-btn');
        if (aomRejectBtn) aomRejectBtn.onclick = () => handleRejectOrder(order.id, orderRef);
    }

    modalWrap.style.display = 'flex';
}

// ── Shared Action Handlers ─────────────────────────────────────────────────────

// A 409 means the order changed (someone else acted on it) or the action is not
// allowed in its current state: show the server's message and refresh the view.
async function reportOrderError(err, fallback, id) {
    window.bizHelpers.createFlash(err.message || fallback, 'error');
    if (err && err.status === 409) {
        try {
            await loadAdminOrders();
            const modalWrap = document.getElementById('admin-order-modal-wrap');
            if (id && modalWrap && modalWrap.style.display === 'flex') openAdminOrderModal(id);
        } catch (_) { /* the flash already explains the problem */ }
    }
}

async function handleRejectPayment(id, ref) {
    const reason = prompt(`Payment for order ${ref} was not received?\n\nThe order goes back to "Pending Payment" so the buyer can pay again.\n\nNote for the buyer:`, 'Payment not received against this reference');
    if (reason === null) return;
    try {
        await window.bizHelpers.apiRequest(`/api/bookings/${id}/reject-payment`, { method: 'POST', body: { reason } });
        window.bizHelpers.createFlash(`Payment for order ${ref} marked as not received`, 'success');
        await loadAdminOrders();
        const modalWrap = document.getElementById('admin-order-modal-wrap');
        if (modalWrap && modalWrap.style.display === 'flex') openAdminOrderModal(id);
    } catch (err) {
        await reportOrderError(err, 'Failed to reject payment', id);
    }
}

async function handleVerifyPayment(id, ref, utr) {
    if (!confirm(`Verify payment for Order ${ref}?\nPayment Reference / UTR: ${utr || 'Not specified'}\n\nClick OK to mark this payment as Paid.`)) return;
    try {
        await window.bizHelpers.apiRequest(`/api/bookings/${id}/verify-payment`, { method: 'POST' });
        window.bizHelpers.createFlash(`Payment verified as Paid for order ${ref}`, 'success');
        await loadAdminOrders();
        await loadDashboardData();
        const modalWrap = document.getElementById('admin-order-modal-wrap');
        if (modalWrap && modalWrap.style.display === 'flex') {
            openAdminOrderModal(id);
        }
    } catch (err) {
        await reportOrderError(err, 'Failed to verify payment', id);
    }
}

async function handleAcceptOrder(id, ref) {
    if (!confirm(`Accept order ${ref} and generate official GST Tax Invoice?`)) return;
    try {
        const res = await window.bizHelpers.apiRequest(`/api/bookings/${id}/accept`, { method: 'POST' });
        window.bizHelpers.createFlash(`Order ${ref} accepted! Invoice #${res.invoice?.invoice_number || ''} generated.`, 'success');
        await loadAdminOrders();
        await loadDashboardData();
        const modalWrap = document.getElementById('admin-order-modal-wrap');
        if (modalWrap && modalWrap.style.display === 'flex') {
            openAdminOrderModal(id);
        }
    } catch (err) {
        await reportOrderError(err, 'Failed to accept order', id);
    }
}

async function handleShipOrder(id) {
    if (!confirm('Mark this procurement order as Shipped / Dispatched from plant? This will deduct the ordered quantity from plant inventory.')) return;
    try {
        const res = await window.bizHelpers.apiRequest(`/api/bookings/${id}/status`, {
            method: 'PATCH',
            body: { status: 'Shipped' }
        });
        window.bizHelpers.createFlash(res.message || 'Order marked as Shipped and stock deducted.', 'success');
        await loadAdminOrders();
        await loadDashboardData();
        const modalWrap = document.getElementById('admin-order-modal-wrap');
        if (modalWrap && modalWrap.style.display === 'flex') {
            openAdminOrderModal(id);
        }
    } catch (err) {
        await reportOrderError(err, 'Status update failed', id);
    }
}

async function handleCompleteOrder(id) {
    if (!confirm('Mark this order as Completed (Delivery received & finalized)?')) return;
    try {
        const res = await window.bizHelpers.apiRequest(`/api/bookings/${id}/status`, {
            method: 'PATCH',
            body: { status: 'Completed' }
        });
        window.bizHelpers.createFlash(res.message || 'Order marked as Completed', 'success');
        await loadAdminOrders();
        await loadDashboardData();
        const modalWrap = document.getElementById('admin-order-modal-wrap');
        if (modalWrap && modalWrap.style.display === 'flex') {
            openAdminOrderModal(id);
        }
    } catch (err) {
        await reportOrderError(err, 'Status update failed', id);
    }
}

async function handleRejectOrder(id, ref) {
    const reason = prompt(`Enter reason for rejecting order ${ref}:`, 'Material stock allocation unavailable');
    if (reason === null) return;
    try {
        const res = await window.bizHelpers.apiRequest(`/api/bookings/${id}/reject`, {
            method: 'POST',
            body: { reason }
        });
        window.bizHelpers.createFlash(`Order ${ref} rejected`, 'success');
        if (res && res.booking && Number(res.booking.refund_due)) window.bizHelpers.createFlash(`Order ${ref} was already paid: a refund is due to the buyer.`, 'warning');
        await loadAdminOrders();
        const modalWrap = document.getElementById('admin-order-modal-wrap');
        if (modalWrap && modalWrap.style.display === 'flex') {
            modalWrap.style.display = 'none';
        }
    } catch (err) {
        await reportOrderError(err, 'Failed to reject order', id);
    }
}

async function handleDownloadInvoice(id, num) {
    try {
        window.bizHelpers.createFlash(`Generating & downloading Invoice ${num}.pdf...`, 'info');
        await window.bizHelpers.downloadAuthenticatedFile(`/api/bookings/${id}/invoice`, `${num}.pdf`);
        window.bizHelpers.createFlash(`Downloaded Invoice ${num}.pdf`, 'success');
    } catch (err) {
        window.bizHelpers.createFlash(err.message || 'Failed to download invoice PDF', 'error');
    }
}

async function loadAdminOrders() {
    const tbody = document.getElementById('admin-orders-tbody');
    if (!tbody) return;

    try {
        const resp = await window.bizHelpers.apiRequest('/api/bookings/all');
        cachedAdminOrders = resp.data || [];
        renderAdminOrdersTable();
    } catch (err) {
        console.error('Failed to load admin orders:', err);
        tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; color: var(--danger); padding: 20px;">Failed to load procurement orders.</td></tr>';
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
    const valColor = isNegative ? '#f87171' : (isRevenueOrProfit ? (title === 'Net Profit' ? '#34d399' : '#fbbf24') : '#f8fafc');

    return `
        <div class="erp-kpi-card" style="background: ${isNegative ? 'rgba(239, 68, 68, 0.08)' : 'rgba(15, 23, 42, 0.65)'}; border: 1px solid ${isNegative ? 'rgba(239, 68, 68, 0.35)' : 'rgba(255,255,255,0.08)'};">
            <div class="erp-kpi-title">
                <span>${title}</span>
                <span style="font-size: 0.95rem; opacity: 0.85;">${icon}</span>
            </div>
            <div class="erp-kpi-value" style="color: ${valColor};">
                ${unit === '₹' ? '₹ ' : ''}${formattedTotal} <span style="font-size: 0.82rem; font-weight: 500; opacity: 0.8;">${unit !== '₹' ? unit : ''}</span>
            </div>
            ${isNegative ? 
              `<div class="erp-kpi-sub" style="color: #fca5a5; font-weight: 600;">Deficit / Unrecorded</div>` 
              : (thisMonthValue !== undefined && !isRevenueOrProfit ? 
                `<div class="erp-kpi-sub" style="color: var(--success); font-weight: 500;">+${formattedSub} ${escapeHtml(unit)} this month</div>` 
                : `<div class="erp-kpi-sub" style="color: var(--text-dim);">${isRevenueOrProfit ? 'Financial position' : 'Live stock volume'}</div>`)}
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
                <h1 class="buyer-hero-title">Welcome, ${escapeHtml(buyerName)}</h1>
                <p class="buyer-hero-desc">
                    Source premium <strong>Pyrolysis Oil</strong>, <strong>Carbon Black</strong>, and <strong>Recovered Steel Wire</strong> directly from Harit Mangal Industries (Antri, Gwalior). Benefit from certified computerized weighbridge slips, transparent live market rates, and direct plant-gate dispatch.
                </p>
            </div>
            <div style="min-width: 220px; background: rgba(0,0,0,0.3); padding: 16px 20px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.08);">
                <div style="font-size: 0.72rem; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 700;">Plant Supply Status</div>
                <div style="font-size: 1.05rem; font-weight: 700; color: #34d399; margin: 4px 0 6px; display: flex; align-items: center; gap: 6px;">
                    <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #1FAA6B;"></span> Operational &amp; Shipping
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
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#D98C2B" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -2px; display: inline-block;"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg> HOW IT WORKS
                </h2>
                <p style="font-size: 0.8rem; color: #94a3b8; margin: 0;">Sequential procurement workflow from product selection to certified plant-gate weighment and dispatch.</p>
            </div>
            <div class="buyer-pipeline-grid">
                <div class="pipeline-step-card">
                    <div class="step-num-badge">01</div>
                    <div class="step-title"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#D98C2B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -2px; display: inline-block; margin-right: 4px;"><path d="m7.5 4.27 9 5.15M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/></svg>Select Commodity</div>
                    <p class="step-desc">Choose Pyrolysis Oil, Carbon Black, or Recovered Steel from the live plant catalog.</p>
                </div>
                <div class="pipeline-step-card">
                    <div class="step-num-badge">02</div>
                    <div class="step-title"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#D98C2B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -2px; display: inline-block; margin-right: 4px;"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/><path d="M9 14h6M9 18h4"/></svg>Place Booking</div>
                    <p class="step-desc">Enter required quantity with instant live rate calculation and indicative GST.</p>
                </div>
                <div class="pipeline-step-card">
                    <div class="step-num-badge">03</div>
                    <div class="step-title"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#1FAA6B" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -2px; display: inline-block; margin-right: 4px;"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>Plant Confirmation</div>
                    <p class="step-desc">Harit Mangal dispatch team validates inventory and queues vehicle loading.</p>
                </div>
                <div class="pipeline-step-card">
                    <div class="step-num-badge">04</div>
                    <div class="step-title"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#D98C2B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -2px; display: inline-block; margin-right: 4px;"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>Dispatch &amp; Invoice</div>
                    <p class="step-desc">Tanker / truck loading with computerized weighbridge slip and GST tax invoice.</p>
                </div>
            </div>
        </div>

        <!-- 4. Live Commodity Marketplace (Visual Centerpiece) -->
        <div style="margin-bottom: 36px;">
            <div style="display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 16px; flex-wrap: wrap; gap: 10px;">
                <div>
                    <h2 style="font-size: 1.3rem; font-weight: 800; color: #ffffff; margin: 0 0 4px; display: flex; align-items: center; gap: 8px;">
                        <span style="color: #D98C2B;">📊</span> Live Commodity Catalog
                    </h2>
                    <p style="font-size: 0.84rem; color: #94a3b8; margin: 0;">Select any product card below to configure the purchase booking form.</p>
                </div>
                <div style="padding: 4px 12px; background: rgba(217, 140, 43, 0.12); border: 1px solid rgba(217, 140, 43, 0.3); border-radius: 6px; font-size: 0.74rem; color: #fbbf24; font-weight: 700; display: inline-flex; align-items: center; gap: 6px; letter-spacing: 0.04em;">
                    <span style="display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #D98C2B;"></span> LIVE PLANT PRICING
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
                            <span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#1FAA6B;"></span> Ready for Tanker Loading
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
                            <span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#1FAA6B;"></span> In Stock for Bagging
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
                            <span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#1FAA6B;"></span> Bundles Ready for Dispatch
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
                    <span style="color: #D98C2B;">📦</span> Place Purchase Booking
                </h3>
                <form id="buyer-booking-form">
                    <div style="margin-bottom: 14px;">
                        <label for="book-product" style="font-size: 0.8rem; font-weight: 600; color: #94a3b8; display: block; margin-bottom: 6px;">Selected Commodity</label>
                        <select id="book-product" class="form-control" style="width: 100%; padding: 11px 14px; border-radius: 8px; background: rgba(0,0,0,0.35); color: #fff; border: 1px solid rgba(255,255,255,0.12); font-size: 0.95rem;">
                            <option value="Oil">🛢️ Pyrolysis Oil (₹/L)</option>
                            <option value="Carbon Black">⚫ Carbon Black (₹/kg)</option>
                            <option value="Steel">⚙️ Recovered Steel Wire (₹/kg)</option>
                        </select>
                    </div>

                    <div style="margin-bottom: 16px;">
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

                    <div style="margin-bottom: 16px;">
                        <label for="book-address" style="font-size: 0.8rem; font-weight: 600; color: #94a3b8; display: block; margin-bottom: 6px;">Delivery / Dispatch Address</label>
                        <input type="text" id="book-address" placeholder="e.g. Industrial Area, Malanpur (or 'Plant Gate Pickup')" class="form-control" style="width: 100%; padding: 10px 12px; border-radius: 8px; background: rgba(0,0,0,0.35); color: #fff; border: 1px solid rgba(255,255,255,0.12); font-size: 0.9rem;">
                    </div>

                    <!-- Billing details for the GST invoice (Phase 3 / H5) -->
                    <div style="margin-bottom: 16px; padding: 12px; border: 1px solid rgba(255,255,255,0.08); border-radius: 8px;">
                        <div style="font-size: 0.8rem; font-weight: 700; color: #cbd5e1; margin-bottom: 10px;">Billing details for the GST invoice</div>
                        <label for="book-billing-name" style="font-size: 0.8rem; font-weight: 600; color: #94a3b8; display: block; margin-bottom: 6px;">Legal / business name</label>
                        <input type="text" id="book-billing-name" maxlength="120" placeholder="As registered for GST (leave blank to use your account name)" class="form-control" style="width: 100%; padding: 10px 12px; border-radius: 8px; background: rgba(0,0,0,0.35); color: #fff; border: 1px solid rgba(255,255,255,0.12); font-size: 0.9rem; margin-bottom: 10px;">
                        <label for="book-billing-gstin" style="font-size: 0.8rem; font-weight: 600; color: #94a3b8; display: block; margin-bottom: 6px;">GSTIN (optional)</label>
                        <input type="text" id="book-billing-gstin" maxlength="15" placeholder="e.g. 23ABCDE1234F1Z5 — leave blank if unregistered" class="form-control" style="width: 100%; padding: 10px 12px; border-radius: 8px; background: rgba(0,0,0,0.35); color: #fff; border: 1px solid rgba(255,255,255,0.12); font-size: 0.9rem; text-transform: uppercase; margin-bottom: 10px;">
                        <label for="book-billing-address" style="font-size: 0.8rem; font-weight: 600; color: #94a3b8; display: block; margin-bottom: 6px;">Billing address</label>
                        <input type="text" id="book-billing-address" maxlength="500" placeholder="Leave blank to use the delivery address" class="form-control" style="width: 100%; padding: 10px 12px; border-radius: 8px; background: rgba(0,0,0,0.35); color: #fff; border: 1px solid rgba(255,255,255,0.12); font-size: 0.9rem; margin-bottom: 10px;">
                        <label for="book-billing-state" style="font-size: 0.8rem; font-weight: 600; color: #94a3b8; display: block; margin-bottom: 6px;">State (place of supply)</label>
                        <select id="book-billing-state" class="form-control" style="width: 100%; padding: 10px 12px; border-radius: 8px; background: rgba(0,0,0,0.35); color: #fff; border: 1px solid rgba(255,255,255,0.12); font-size: 0.9rem;"><option value="35">Andaman and Nicobar Islands (35)</option><option value="37">Andhra Pradesh (37)</option><option value="12">Arunachal Pradesh (12)</option><option value="18">Assam (18)</option><option value="10">Bihar (10)</option><option value="04">Chandigarh (04)</option><option value="22">Chhattisgarh (22)</option><option value="26">Dadra and Nagar Haveli and Daman and Diu (26)</option><option value="07">Delhi (07)</option><option value="30">Goa (30)</option><option value="24">Gujarat (24)</option><option value="06">Haryana (06)</option><option value="02">Himachal Pradesh (02)</option><option value="01">Jammu and Kashmir (01)</option><option value="20">Jharkhand (20)</option><option value="29">Karnataka (29)</option><option value="32">Kerala (32)</option><option value="38">Ladakh (38)</option><option value="31">Lakshadweep (31)</option><option value="23" selected>Madhya Pradesh (23)</option><option value="27">Maharashtra (27)</option><option value="14">Manipur (14)</option><option value="17">Meghalaya (17)</option><option value="15">Mizoram (15)</option><option value="13">Nagaland (13)</option><option value="21">Odisha (21)</option><option value="34">Puducherry (34)</option><option value="03">Punjab (03)</option><option value="08">Rajasthan (08)</option><option value="11">Sikkim (11)</option><option value="33">Tamil Nadu (33)</option><option value="36">Telangana (36)</option><option value="16">Tripura (16)</option><option value="09">Uttar Pradesh (09)</option><option value="05">Uttarakhand (05)</option><option value="19">West Bengal (19)</option></select>
                        <div id="book-gst-type" style="font-size: 0.72rem; color: #94a3b8; margin-top: 6px;">Same state as the plant: CGST 9% + SGST 9%.</div>
                    </div>

                    <!-- Live Breakdown Panel -->
                    <div class="price-summary-panel">
                        <div class="summary-line">
                            <span>Current Unit Rate:</span>
                            <strong id="book-rate-display" style="color: #fbbf24;">₹40.00 / Litre</strong>
                        </div>
                        <div class="summary-line">
                            <span>Base Commodity Subtotal (Taxable):</span>
                            <strong id="book-subtotal-display" style="color: #cbd5e1;">₹0.00</strong>
                        </div>
                        <div class="summary-line">
                            <span>GST (18% Statutory Rate):</span>
                            <strong id="book-gst-display" style="color: #94a3b8;">₹0.00</strong>
                        </div>
                        <div class="summary-line grand-total">
                            <span>Grand Total Amount (Incl. GST):</span>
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
                        <span style="color: #D98C2B;">📋</span> Commercial &amp; Dispatch Information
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
                            <p class="terms-mini-desc">Formal GST Tax Invoice issued with statutory HSN code upon payment verification and order acceptance.</p>
                        </div>
                        <div class="terms-mini-block">
                            <div class="terms-mini-title">Plant Dispatch Logistics</div>
                            <p class="terms-mini-desc">Dedicated tanker bays and crane-assisted bundle loading at Antri, Gwalior.</p>
                        </div>
                    </div>
                </div>

                <div style="background: rgba(0,0,0,0.3); padding: 14px 16px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.06); margin-top: 10px;">
                    <div style="font-size: 0.76rem; font-weight: 700; color: #fbbf24; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 8px; display: flex; align-items: center; gap: 5px;">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg> Direct Plant Contacts
                    </div>
                    <div class="direct-contacts-grid">
                        <div class="contact-card">
                            <div class="contact-name">Rakesh Chopra</div>
                            <div class="contact-role">Co-Founder • Transport Nagar, Gwalior</div>
                            <a href="tel:+919926308444" class="contact-phone-link"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -1px; margin-right: 4px; display: inline-block;"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>+91 99263 08444</a>
                        </div>
                        <div class="contact-card">
                            <div class="contact-name">Dheeraj Chopra</div>
                            <div class="contact-role">Co-Founder • Achleshwar, Gwalior</div>
                            <a href="tel:+919827347847" class="contact-phone-link"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -1px; margin-right: 4px; display: inline-block;"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>+91 98273 47847</a>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- 6. My Purchase Bookings (Order History) -->
        <div class="buyer-orders-card">
            <div class="orders-header-bar">
                <h2 class="orders-title">
                    <span style="color: #D98C2B;">📦</span> My Purchase Bookings
                </h2>
                <button type="button" id="refresh-buyer-bookings" class="btn-refresh-history">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#D98C2B" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -1px; margin-right: 4px; display: inline-block;"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>Refresh Orders
                </button>
            </div>
            <div style="overflow-x: auto;">
                <table class="buyer-orders-table" style="min-width: 850px;">
                    <thead>
                        <tr>
                            <th>Order Ref</th>
                            <th>Commodity</th>
                            <th>Quantity &amp; Rate</th>
                            <th>Taxable &amp; GST (18%)</th>
                            <th>Grand Total</th>
                            <th>Payment Status</th>
                            <th>Order Status</th>
                            <th>Date Placed</th>
                            <th style="text-align: right;">GST Tax Invoice</th>
                        </tr>
                    </thead>
                    <tbody id="buyer-bookings-tbody">
                        <tr class="loading-row"><td colspan="9" style="text-align: center; padding: 28px; color: #94a3b8;">Loading your bookings...</td></tr>
                    </tbody>
                </table>
            </div>
        </div>

        <!-- Dynamic Buyer Payment Modal Container -->
        <div id="buyer-pay-modal-wrap" style="display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.75); z-index: 9999; justify-content: center; align-items: center; padding: 20px;">
            <div style="background: #0f172a; border: 1px solid rgba(255,255,255,0.15); border-radius: 12px; width: 100%; max-width: 500px; padding: 24px; box-shadow: 0 20px 40px rgba(0,0,0,0.6);">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px;">
                    <h3 style="margin: 0; color: #fff; font-size: 1.1rem; font-weight: 700; display: flex; align-items: center; gap: 8px;">
                        <span style="color: #fbbf24;">💳</span> Submit Payment Details
                    </h3>
                    <button type="button" id="close-buyer-pay-modal" style="background: none; border: none; color: #94a3b8; font-size: 1.2rem; cursor: pointer;">✕</button>
                </div>

                <div id="buyer-pay-modal-order-info" style="background: rgba(0,0,0,0.3); padding: 12px 14px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08); margin-bottom: 16px; font-size: 0.85rem;">
                </div>

                <div style="background: rgba(31,170,107,0.08); border: 1px solid rgba(31,170,107,0.25); border-radius: 8px; padding: 12px 14px; margin-bottom: 16px; font-size: 0.8rem; color: #cbd5e1;">
                    <div style="font-weight: 700; color: #34d399; margin-bottom: 4px;">Harit Mangal Industries Bank Account</div>
                    <div>Bank: <strong>HDFC Bank / State Bank of India</strong></div>
                    <div>Account No: <strong>50200088921822</strong> | IFSC: <strong>HDFC0001234</strong></div>
                    <div>UPI ID: <strong>haritmangal@upi</strong></div>
                </div>

                <form id="buyer-pay-modal-form">
                    <input type="hidden" id="bpm-booking-id">
                    <div style="margin-bottom: 14px;">
                        <label for="bpm-method" style="font-size: 0.8rem; font-weight: 600; color: #94a3b8; display: block; margin-bottom: 6px;">Payment Method</label>
                        <select id="bpm-method" class="form-control" style="width: 100%; padding: 9px 12px; border-radius: 8px; background: rgba(0,0,0,0.35); color: #fff; border: 1px solid rgba(255,255,255,0.12); font-size: 0.88rem;">
                            <option value="NEFT / RTGS Bank Transfer">🏦 NEFT / RTGS Bank Transfer</option>
                            <option value="UPI / Net Banking">📱 UPI / IMPS Instant Transfer</option>
                            <option value="Company Cheque">📑 Company Cheque</option>
                            <option value="Plant Weighbridge Counter">⚖️ Cash / Pay at Plant Weighbridge</option>
                        </select>
                    </div>
                    <div style="margin-bottom: 20px;">
                        <label for="bpm-ref" style="font-size: 0.8rem; font-weight: 600; color: #94a3b8; display: block; margin-bottom: 6px;">Bank UTR / Transaction Reference Number <span style="color:#f87171;">*</span></label>
                        <input type="text" id="bpm-ref" placeholder="e.g. UTR123456789012" required class="form-control" style="width: 100%; padding: 10px 12px; border-radius: 8px; background: rgba(0,0,0,0.35); color: #fff; border: 1px solid rgba(255,255,255,0.12); font-size: 0.95rem; font-weight: 600;">
                    </div>
                    <div style="display: flex; justify-content: flex-end; gap: 10px;">
                        <button type="button" id="cancel-buyer-pay-modal" class="btn secondary" style="padding: 8px 16px; font-size: 0.84rem; cursor: pointer;">Cancel</button>
                        <button type="submit" id="submit-buyer-pay-modal-btn" class="btn" style="background: var(--brand-green); color: #fff; font-weight: 700; border: none; padding: 8px 20px; border-radius: 6px; font-size: 0.86rem; cursor: pointer;">Submit UTR for Verification</button>
                    </div>
                </form>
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
        tbody.innerHTML = '<tr class="loading-row"><td colspan="9" style="text-align:center;padding:28px;color:#94a3b8;">Refreshing orders...</td></tr>';
        try {
            const resp = await window.bizHelpers.apiRequest('/api/bookings/my');
            const bookings = resp.data || [];
            if (!bookings.length) {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="9" style="text-align:center;padding:48px 20px;">
                            <div style="width: 54px; height: 54px; border-radius: 50%; background: rgba(217,140,43,0.12); border: 1px solid rgba(217,140,43,0.25); display: flex; align-items: center; justify-content: center; font-size: 1.6rem; margin: 0 auto 12px; color: #fbbf24;">📦</div>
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
                const orderRef = b.order_ref || `#BK-${String(b.id).padStart(4, '0')}`;
                const taxable = Number(b.taxable_amount || (b.unit_price * b.quantity) || 0);
                const gst = Number(b.tax_amount || (taxable * 0.18) || 0);
                const total = Number(b.grand_total || b.total_price || (taxable + gst) || 0);

                // Payment Status Badge & Action
                let payHtml = '';
                if (b.payment_status === 'Paid') {
                    payHtml = `<span style="padding:3px 8px;border-radius:6px;font-size:0.72rem;font-weight:700;background:rgba(31,170,107,0.18);color:#34d399;border:1px solid rgba(31,170,107,0.4);">✓ Paid (${escapeHtml(b.payment_method || 'Bank')})</span>`;
                } else if (b.payment_status === 'Pending Verification') {
                    payHtml = `
                        <span style="padding:3px 8px;border-radius:6px;font-size:0.72rem;font-weight:700;background:rgba(217,140,43,0.2);color:#f59e0b;border:1px solid rgba(217,140,43,0.4);">🔍 UTR Pending Verification</span>
                        <div style="font-size:0.7rem;color:#cbd5e1;margin-top:2px;">Ref: <code>${escapeHtml(b.payment_reference || '')}</code></div>
                    `;
                } else {
                    payHtml = `
                        <span style="padding:3px 8px;border-radius:6px;font-size:0.72rem;font-weight:700;background:rgba(217,140,43,0.15);color:#fbbf24;border:1px solid rgba(217,140,43,0.3);">⏳ Payment Pending</span>
                        <button type="button" class="btn-buyer-pay" data-id="${escapeHtml(b.id)}" data-ref="${escapeHtml(orderRef)}" data-product="${escapeHtml(b.product_type)}" data-qty="${escapeHtml(b.quantity)} ${escapeHtml(unit)}" data-total="₹${total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}" style="display:block;margin-top:5px;background:var(--brand-amber);color:#000;font-weight:700;border:none;padding:4px 10px;border-radius:5px;font-size:0.72rem;cursor:pointer;">💳 Pay / Submit UTR</button>
                    `;
                }

                // Order Status Badge
                let statusBadgeStyle = 'background:rgba(217,140,43,0.15);color:#fbbf24;border:1px solid rgba(217,140,43,0.3);';
                if (b.status === 'Accepted' || b.status === 'Processing') {
                    statusBadgeStyle = 'background:rgba(31,170,107,0.15);color:#34d399;border:1px solid rgba(31,170,107,0.3);';
                } else if (b.status === 'Shipped') {
                    statusBadgeStyle = 'background:rgba(31,170,107,0.25);color:#6ee7b7;border:1px solid rgba(31,170,107,0.5);';
                } else if (b.status === 'Completed') {
                    statusBadgeStyle = 'background:rgba(31,170,107,0.3);color:#a7f3d0;border:1px solid rgba(31,170,107,0.6);';
                } else if (b.status === 'Rejected' || b.status === 'Cancelled') {
                    statusBadgeStyle = 'background:rgba(239,68,68,0.15);color:#fca5a5;border:1px solid rgba(239,68,68,0.3);';
                }

                // Invoice Column
                let invoiceHtml = '';
                if (b.invoice_id) {
                    invoiceHtml = `<button type="button" class="btn small btn-buyer-download-inv" data-id="${escapeHtml(b.id)}" data-num="${escapeHtml(b.invoice_number || 'INV')}" style="background:rgba(31,170,107,0.18);color:#34d399;border:1px solid rgba(31,170,107,0.4);padding:4px 9px;border-radius:5px;font-size:0.72rem;cursor:pointer;font-weight:600;">📄 PDF (${escapeHtml(b.invoice_number)})</button>`;
                } else {
                    invoiceHtml = `<span style="font-size:0.72rem;color:#94a3b8;">Issued upon acceptance</span>`;
                }

                return `
                <tr>
                    <td><strong style="color:var(--brand-amber);letter-spacing:0.02em;">${escapeHtml(orderRef)}</strong></td>
                    <td><span style="margin-right:6px;">${prodIcon}</span> <strong>${escapeHtml(b.product_type)}</strong></td>
                    <td><strong>${Number(b.quantity).toLocaleString('en-IN')}</strong> <span style="font-size:0.78rem;color:#94a3b8;">${escapeHtml(unit)} @ ₹${Number(b.unit_price || 0).toFixed(2)}</span></td>
                    <td>
                        <div style="font-size:0.76rem;color:#94a3b8;">Taxable: ₹${taxable.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
                        <div style="font-size:0.76rem;color:#94a3b8;">GST (18%): ₹${gst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
                    </td>
                    <td><strong style="color:#ffffff;font-size:0.9rem;">₹${total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong></td>
                    <td>${payHtml}</td>
                    <td>
                        <span style="display:inline-block;padding:2px 8px;border-radius:6px;font-size:0.74rem;font-weight:600;${statusBadgeStyle}">${escapeHtml(b.status || 'Pending')}</span>
                        ${b.rejection_reason ? `<div style="font-size:0.7rem;color:#fca5a5;margin-top:2px;">Reason: ${escapeHtml(b.rejection_reason)}</div>` : ''}
                        ${Number(b.refund_due) ? `<div style="font-size:0.7rem;color:#fbbf24;margin-top:2px;">Your payment will be refunded.</div>` : ''}
                    </td>
                    <td style="color:#94a3b8;font-size:0.78rem;">${new Date(b.created_at || Date.now()).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                    <td style="text-align:right;">${invoiceHtml}</td>
                </tr>
                `;
            }).join('');

            // Wire pay modal triggers
            tbody.querySelectorAll('.btn-buyer-pay').forEach(btn => {
                btn.addEventListener('click', () => {
                    const id = btn.dataset.id;
                    const ref = btn.dataset.ref;
                    const product = btn.dataset.product;
                    const qty = btn.dataset.qty;
                    const total = btn.dataset.total;

                    const modalWrap = document.getElementById('buyer-pay-modal-wrap');
                    const infoDiv = document.getElementById('buyer-pay-modal-order-info');
                    const bookingIdInp = document.getElementById('bpm-booking-id');

                    if (modalWrap && infoDiv && bookingIdInp) {
                        bookingIdInp.value = id;
                        infoDiv.innerHTML = `
                            <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
                                <span>Order Reference:</span> <strong>${escapeHtml(ref)}</strong>
                            </div>
                            <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
                                <span>Commodity &amp; Quantity:</span> <span>${escapeHtml(product)} (${escapeHtml(qty)})</span>
                            </div>
                            <div style="display:flex;justify-content:space-between;font-size:0.95rem;color:#fff;">
                                <span>Grand Total Payable:</span> <strong style="color:#fbbf24;">${escapeHtml(total)}</strong>
                            </div>
                        `;
                        modalWrap.style.display = 'flex';
                    }
                });
            });

            // Wire invoice download buttons
            tbody.querySelectorAll('.btn-buyer-download-inv').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const id = btn.dataset.id;
                    const num = btn.dataset.num;
                    try {
                        btn.disabled = true;
                        btn.textContent = 'Downloading...';
                        await window.bizHelpers.downloadAuthenticatedFile(`/api/bookings/${id}/invoice`, `${num}.pdf`);
                        window.bizHelpers.createFlash(`Downloaded Tax Invoice ${num}.pdf`, 'success');
                    } catch (err) {
                        window.bizHelpers.createFlash(err.message || 'Failed to download invoice PDF', 'error');
                    } finally {
                        btn.disabled = false;
                        btn.textContent = `📄 PDF (${num})`;
                    }
                });
            });

        } catch (e) {
            tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--danger);padding:24px;">Failed to load order history. Click Refresh to try again.</td></tr>';
        }
    };

    // Modal Close buttons
    const payModalWrap = document.getElementById('buyer-pay-modal-wrap');
    document.getElementById('close-buyer-pay-modal')?.addEventListener('click', () => {
        if (payModalWrap) payModalWrap.style.display = 'none';
    });
    document.getElementById('cancel-buyer-pay-modal')?.addEventListener('click', () => {
        if (payModalWrap) payModalWrap.style.display = 'none';
    });

    // Handle Payment Modal Form Submission
    document.getElementById('buyer-pay-modal-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const bookingId = document.getElementById('bpm-booking-id').value;
        const payment_method = document.getElementById('bpm-method').value;
        const payment_reference = document.getElementById('bpm-ref').value.trim();

        if (!payment_reference) {
            return window.bizHelpers.createFlash('Please enter the bank UTR or transaction reference number', 'error');
        }

        const submitBtn = document.getElementById('submit-buyer-pay-modal-btn');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Submitting UTR...';

        try {
            await window.bizHelpers.apiRequest(`/api/bookings/${bookingId}/payment`, {
                method: 'POST',
                body: { payment_method, payment_reference }
            });
            window.bizHelpers.createFlash('Payment reference submitted successfully! Admin will verify and accept your order.', 'success');
            if (payModalWrap) payModalWrap.style.display = 'none';
            document.getElementById('bpm-ref').value = '';
            await loadBookings();
        } catch (err) {
            window.bizHelpers.createFlash(err.message || 'Failed to submit payment reference', 'error');
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Submit UTR for Verification';
        }
    });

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

    document.querySelectorAll('.btn-select-amber').forEach(btn => {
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

    // GSTIN picks the state; the state decides CGST+SGST vs IGST (the server decides finally).
    const syncBillingState = () => {
        const gstinEl = document.getElementById('book-billing-gstin');
        const stateEl = document.getElementById('book-billing-state');
        const noteEl = document.getElementById('book-gst-type');
        if (!stateEl) return;
        const g = (gstinEl?.value || '').trim().toUpperCase();
        if (/^\d{2}/.test(g) && stateEl.querySelector(`option[value="${g.slice(0, 2)}"]`)) stateEl.value = g.slice(0, 2);
        if (noteEl) noteEl.textContent = stateEl.value === '23'
            ? 'Same state as the plant: CGST 9% + SGST 9%.'
            : 'Different state from the plant (Madhya Pradesh): IGST 18%. The total is the same.';
    };
    document.getElementById('book-billing-gstin')?.addEventListener('input', syncBillingState);
    document.getElementById('book-billing-state')?.addEventListener('change', syncBillingState);
    document.getElementById('refresh-buyer-bookings')?.addEventListener('click', loadBookings);

    document.getElementById('buyer-booking-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const product_type = document.getElementById('book-product').value;
        const quantity = parseFloat(document.getElementById('book-qty').value);
        const delivery_address = document.getElementById('book-address')?.value.trim() || '';
        const billing_name = document.getElementById('book-billing-name')?.value.trim() || '';
        const billing_gstin = (document.getElementById('book-billing-gstin')?.value || '').trim().toUpperCase();
        const billing_address = document.getElementById('book-billing-address')?.value.trim() || delivery_address;
        const billing_state_code = document.getElementById('book-billing-state')?.value || '';

        if (!quantity || quantity <= 0) {
            return window.bizHelpers.createFlash('Please enter a valid quantity', 'error');
        }
        if (billing_gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(billing_gstin)) {
            return window.bizHelpers.createFlash('GSTIN must be 15 characters, e.g. 23ABCDE1234F1Z5', 'error');
        }
        if (billing_gstin && billing_state_code && billing_gstin.slice(0, 2) !== billing_state_code) {
            return window.bizHelpers.createFlash('The GSTIN belongs to a different state than the one selected', 'error');
        }

        const submitBtn = document.getElementById('book-submit-btn');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Submitting Booking...';

        try {
            const res = await window.bizHelpers.apiRequest('/api/bookings', {
                method: 'POST',
                body: { product_type, quantity, delivery_address, billing_name, billing_gstin, billing_address, billing_state_code }
            });
            const orderRef = res.order_ref || `#BK-${res.bookingId}`;
            window.bizHelpers.createFlash(`Order ${orderRef} placed successfully! Please submit payment details below.`, 'success');
            document.getElementById('book-qty').value = '';
            if (document.getElementById('book-address')) document.getElementById('book-address').value = '';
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
                    <div style="font-size:0.72rem;color:#1FAA6B;font-weight:700;letter-spacing:0.04em;line-height:1.2;">BIO FUELS</div>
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
                        <label for="reg-password">Password (min 10 characters)</label>
                        <input type="password" id="reg-password" required minlength="10" placeholder="••••••••" autocomplete="new-password">
                    </div>
                    <button type="submit" id="reg-submit-btn" class="auth-btn-primary auth-btn-register">
                        Create Buyer Account
                    </button>
                    <div style="margin-top: 14px; text-align: center; font-size: 0.78rem; color: var(--text-dim); line-height: 1.4;">
                        🛡️ Public registration activates instant Buyer access to view commodity rates and place purchase bookings.
                    </div>
                </form>

                <div style="margin-top: 20px; text-align: center; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 14px;">
                    <a href="#" id="link-to-about" style="color: #1FAA6B; font-size: 0.85rem; text-decoration: none; font-weight: 600;">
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
                        <div style="font-size: 0.75rem; color: #1FAA6B; font-weight: 700; z-index: 1; letter-spacing: 0.05em; margin-top: 2px;">TYRE PYROLYSIS & RESOURCE RECOVERY PLANT</div>
                        <div style="font-size: 0.72rem; color: var(--text-dim); z-index: 1; margin-top: 4px;">ANTRI, GWALIOR, MADHYA PRADESH</div>
                    </div>
                </div>

                <!-- Section 2: Our Story 2-Column Card -->
                <div class="about-card-hero">
                    <div>
                        <h2 class="about-section-title"><span style="color:#1FAA6B;font-size:1.25rem;">📖</span> OUR STORY — FROM TYRE TRADE TO TYRE RECYCLING</h2>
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
                        <div class="plant-banner-overlay" style="background: radial-gradient(circle at center, rgba(31, 170, 107, 0.08) 0%, rgba(15, 23, 42, 0.8) 100%);"></div>
                        <div style="margin-bottom: 12px; z-index: 1; display: flex; align-items: center; justify-content: center; gap: 14px;">
                            <svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="#D98C2B" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M17 18h1"/><path d="M12 18h1"/><path d="M7 18h1"/></svg>
                            <svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="#1FAA6B" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 19H4.815a1.83 1.83 0 0 1-1.57-.881 1.785 1.785 0 0 1-.004-1.784L7.196 9.5"/><path d="M11 19h8.203a1.83 1.83 0 0 0 1.556-.89 1.784 1.784 0 0 0 0-1.775l-1.226-2.12"/><path d="m14 16-3 3 3 3"/><path d="M8.293 13.596 4.396 6.848a1.83 1.83 0 0 1 .006-1.78A1.783 1.783 0 0 1 5.96 4.185l4.896.004"/><path d="m2 9 3-5-3-5"/><path d="m17 4.185 2.04.004a1.83 1.83 0 0 1 1.57.881 1.785 1.785 0 0 1 .004 1.784L16.65 14"/><path d="m20 9-3-5 3-5"/></svg>
                        </div>
                        <div style="font-weight: 700; font-size: 1.05rem; color: #ffffff; z-index: 1;">Industrial Circular Economy</div>
                        <div style="font-size: 0.78rem; color: var(--text-dim); z-index: 1; max-width: 240px; margin-top: 4px;">From Tyre Distribution to Sustainable High-Efficiency Pyrolysis</div>
                    </div>
                </div>

                <!-- Section 3: Our Products (3-Column Grid) -->
                <h2 class="about-section-title"><span style="color:#1FAA6B;">📦</span> OUR PRODUCTS</h2>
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
                <h2 class="about-section-title"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#1FAA6B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -3px; display: inline-block;"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg> OUR FOUNDERS</h2>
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
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#1FAA6B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -2px; flex-shrink: 0;"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg> <span>Achleshwar, Gwalior</span>
                            </div>
                            <div class="founder-info-row">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#1FAA6B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -2px; flex-shrink: 0;"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg> <a href="tel:+919827347847">+91 98273 47847</a>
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
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#1FAA6B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -2px; flex-shrink: 0;"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg> <span>Transport Nagar, Gwalior</span>
                            </div>
                            <div class="founder-info-row">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#1FAA6B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: -2px; flex-shrink: 0;"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg> <a href="tel:+919926308444">+91 99263 08444</a>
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
            btnNavAuth.className = 'public-nav-btn active-green';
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


