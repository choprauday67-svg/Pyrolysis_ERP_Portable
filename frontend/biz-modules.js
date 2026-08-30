/* ──────────────────────────────────────────────────────────────────
   biz-modules.js — Shared ERP utilities
   ────────────────────────────────────────────────────────────────── */

/**
 * Generic API request helper compatible with backend JSON response.
 */
const apiRequest = async (path, options = {}) => {
  const token = localStorage.getItem('token');
  const config = {
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    ...options
  };
  if (token) config.headers.Authorization = `Bearer ${token}`;
  
  // Frontend Supplier Validation Interceptor
  if (path.includes('/api/suppliers') && (config.method === 'POST' || config.method === 'PUT') && config.body) {
    const bodyObj = typeof config.body === 'string' ? JSON.parse(config.body) : config.body;
    if (!bodyObj.name || !bodyObj.name.trim()) {
      throw new Error('Supplier name is required.');
    }
    const phoneRegex = /^\d{10}$/;
    if (!bodyObj.contact || !bodyObj.contact.trim()) {
      throw new Error('Phone number is required.');
    } else if (!phoneRegex.test(bodyObj.contact.trim())) {
      throw new Error('Enter a valid 10-digit phone number.');
    }
  }

  if (config.body && typeof config.body !== 'string') {
    config.body = JSON.stringify(config.body);
  }
  const response = await fetch(path, config);
  let payload = {};
  try { payload = await response.json(); } catch (_) {}
  if (!response.ok) {
    throw new Error(payload.message || `HTTP ${response.status}`);
  }
  return payload;
};

/**
 * Format a number as Indian rupees.
 */
const formatCurrency = (value) => {
  const amount = Number(value || 0);
  return `₹ ${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/**
 * Show a flash notification that auto-dismisses after 5s.
 */
const createFlash = (message, type = 'success') => {
  const container = document.getElementById('flash-container');
  if (!container) return;
  const icon = type === 'error' ? '❌' : '✅';
  const div = document.createElement('div');
  div.className = `flash ${type}`;
  div.innerHTML = `<span>${icon}</span><span>${message}</span>`;
  container.prepend(div);
  setTimeout(() => div.remove(), 5000);
};

/**
 * Extract role from JWT token stored in localStorage.
 */
const getUserRole = () => {
  const token = localStorage.getItem('token');
  if (!token) return null;
  try {
    const payloadBase64 = token.split('.')[1];
    if (!payloadBase64) return null;
    const decodedJson = atob(payloadBase64.replace(/-/g, '+').replace(/_/g, '/'));
    const payload = JSON.parse(decodedJson);
    return payload.role || null;
  } catch (e) {
    return null;
  }
};

/**
 * Client-side Route Guard for Multi-Role ERP
 */
const enforcePageAuth = (allowedRoles = []) => {
  const token = localStorage.getItem('token');
  const role = getUserRole();

  if (!token || !role) {
    window.location.replace('/');
    return false;
  }

  if (allowedRoles.length > 0 && !allowedRoles.includes(role)) {
    if (role === 'Production Employee') {
      window.location.replace('/reports.html');
    } else if (role === 'Accountant') {
      window.location.replace('/invoice.html');
    } else if (role === 'Buyer') {
      window.location.replace('/');
    } else {
      window.location.replace('/');
    }
    return false;
  }
  return true;
};

/**
 * Build the top navigation bar based on current user role.
 */
const buildNav = () => {
  const role = getUserRole();
  const header = document.querySelector('header');
  const nav = document.querySelector('.biz-main-nav');

  if (!role) {
    if (header) header.style.display = 'none';
    if (nav) nav.innerHTML = '';
    return;
  }

  if (header) {
    header.style.display = 'flex';
  }

  if (nav) {
    const cur = window.location.pathname;
    const curHash = window.location.hash;

    let html = '';

    if (role === 'Admin') {
      // Visually organized enterprise navigation
      const navSections = [
        {
          items: [
            { href: '/', label: 'Dashboard' }
          ]
        },
        {
          label: 'Sales & Finance',
          items: [
            { href: '/invoice.html', label: 'Invoices' },
            { href: '/customers.html', label: 'Customers' },
            { href: '/analytics.html', label: 'Analytics' }
          ]
        },
        {
          label: 'Stock & Operations',
          items: [
            { href: '/reports.html#factory-logs', label: 'Factory Logs' },
            { href: '/reports.html#tyre-stock', label: 'Tyre Stock' },
            { href: '/reports.html#sale-records', label: 'Sale Tyre Records' },
            { href: '/reports.html#expenses', label: 'Expenses' },
            { href: '/reports.html', label: 'Reports' }
          ]
        },
        {
          label: 'Admin & Settings',
          items: [
            { href: '/users.html', label: 'Users' },
            { href: 'javascript:window.bizHelpers.openPricingModal();', label: '💰 Pricing' },
            { href: 'javascript:window.bizHelpers.openSettingsModal();', label: '⚙️ Settings' }
          ]
        }
      ];

      html = navSections.map((sec, secIdx) => {
        const itemsHtml = sec.items.map(link => {
          let active = false;
          if (link.href.includes('#') && !link.href.startsWith('javascript:')) {
            const [path, h] = link.href.split('#');
            active = (cur === path || (path === '/' && (cur === '' || cur === '/'))) && curHash === '#' + h;
          } else if (!link.href.startsWith('javascript:')) {
            active = (cur === link.href || (link.href !== '/' && cur.startsWith(link.href))) && (!curHash || link.href.includes(curHash));
          }
          return `<a class="${active ? 'active' : ''}" href="${link.href}">${link.label}</a>`;
        }).join('');

        const divider = secIdx > 0 ? `<span style="width:1px;height:16px;background:rgba(255,255,255,0.12);margin:0 4px;display:inline-block;vertical-align:middle;"></span>` : '';
        return `${divider}${itemsHtml}`;
      }).join('');

    } else if (role === 'Accountant') {
      const links = [
        { href: '/invoice.html',   label: 'Invoices' },
        { href: '/customers.html', label: 'Customers' },
        { href: '/analytics.html', label: 'Analytics' },
        { href: '/reports.html',   label: 'Reports' }
      ];
      html = links.map(link => {
        const active = cur === link.href || (link.href !== '/' && cur.startsWith(link.href));
        return `<a class="${active ? 'active' : ''}" href="${link.href}">${link.label}</a>`;
      }).join('');

    } else if (role === 'Production Employee') {
      const links = [
        { href: '/reports.html',              label: 'Production Logs' },
        { href: '/reports.html#factory-logs', label: 'Factory Logs' },
        { href: '/reports.html#tyre-stock',   label: 'Tyre Stock' },
        { href: '/reports.html#sale-records', label: 'Sale Tyre Records' }
      ];
      html = links.map(link => {
        let active = false;
        if (link.href.includes('#')) {
          const [path, h] = link.href.split('#');
          active = (cur === path || (path === '/' && (cur === '' || cur === '/'))) && curHash === '#' + h;
        } else {
          active = (cur === link.href || (link.href !== '/' && cur.startsWith(link.href))) && !curHash;
        }
        return `<a class="${active ? 'active' : ''}" href="${link.href}">${link.label}</a>`;
      }).join('');

    } else {
      const links = [{ href: '/', label: 'Market Portal' }];
      html = links.map(link => `<a class="active" href="${link.href}">${link.label}</a>`).join('');
    }

    let displayName = role;
    const userStr = localStorage.getItem('user');
    if (userStr) {
      try {
        const u = JSON.parse(userStr);
        if (u && (u.name || u.email)) {
          displayName = u.name || u.email.split('@')[0];
        }
      } catch (_) {}
    }

    const badgeStyle = role === 'Admin' 
      ? 'background:rgba(239,68,68,0.2);color:#fca5a5;border:1px solid rgba(239,68,68,0.4);' 
      : role === 'Accountant'
      ? 'background:rgba(168,85,247,0.2);color:#d8b4fe;border:1px solid rgba(168,85,247,0.4);'
      : role === 'Production Employee' 
      ? 'background:rgba(59,130,246,0.2);color:#93c5fd;border:1px solid rgba(59,130,246,0.4);'
      : 'background:rgba(16,185,129,0.2);color:#6ee7b7;border:1px solid rgba(16,185,129,0.4);';

    html += `<span style="margin-left:auto;padding:4px 12px;border-radius:999px;font-size:0.78rem;font-weight:600;display:inline-flex;align-items:center;gap:6px;${badgeStyle}">🏢 ${displayName} <span style="opacity:0.75;font-weight:400;">(${role})</span></span>`;
    html += `<button onclick="localStorage.removeItem('token');localStorage.removeItem('user');window.location.href='/';" style="margin-left:8px;padding:4px 12px;border-radius:999px;font-size:0.78rem;font-weight:600;background:rgba(255,255,255,0.08);color:var(--text-dim);border:1px solid var(--border);cursor:pointer;display:inline-flex;align-items:center;gap:4px;">🚪 Sign Out</button>`;

    nav.innerHTML = html;
  }

  // Update header branding
  const brandLink = document.querySelector('header div a');
  if (brandLink) {
    brandLink.innerHTML = '<span style="display:inline-flex;align-items:center;gap:10px;"><img src="/assets/logo.png" alt="Logo" style="height:28px;object-fit:contain;vertical-align:middle;background:#fff;padding:2px 6px;border-radius:6px;"> <strong>HARIT MANGAL</strong> <span style="font-weight:400;color:var(--text-dim);">INDUSTRIES</span></span>';
  }
};

/**
 * Dedicated Commodity Pricing / Manage Prices Modal for Admin
 */
const openPricingModal = async () => {
  let modal = document.getElementById('biz-pricing-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'biz-pricing-modal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(6px);animation:authFadeIn 0.2s ease-out;';
    document.body.appendChild(modal);
  }

  modal.style.display = 'flex';
  modal.innerHTML = `
    <div style="background:#0f172a;border:1px solid rgba(255,255,255,0.12);border-radius:14px;max-width:520px;width:100%;padding:24px;box-shadow:0 25px 50px rgba(0,0,0,0.7);position:relative;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;border-bottom:1px solid rgba(255,255,255,0.08);padding-bottom:12px;">
        <h2 style="font-size:1.15rem;font-weight:700;color:#fff;margin:0;display:flex;align-items:center;gap:8px;">
          <span>💰</span> Commodity Pricing &amp; Market Rates
        </h2>
        <button id="close-pricing-modal" style="background:transparent;border:none;color:#94a3b8;font-size:1.4rem;cursor:pointer;line-height:1;">&times;</button>
      </div>
      <p style="color:#94a3b8;font-size:0.8rem;margin:0 0 16px;line-height:1.4;">
        Manage official plant selling rates for Harit Mangal products. Updated prices immediately apply to the Buyer Procurement Portal and invoice calculations.
      </p>
      <div id="pricing-modal-content">
        <div style="text-align:center;padding:24px;color:#94a3b8;">Loading current rates...</div>
      </div>
    </div>
  `;

  document.getElementById('close-pricing-modal').onclick = () => { modal.style.display = 'none'; };
  modal.onclick = (e) => { if (e.target === modal) modal.style.display = 'none'; };

  try {
    const [ratesRes, settingsRes] = await Promise.all([
      apiRequest('/api/rates').catch(() => null),
      apiRequest('/api/settings').catch(() => null)
    ]);

    const liveRates = (ratesRes && ratesRes.data) || [];
    const settings = (settingsRes && settingsRes.data) || {};

    const oilRate = liveRates.find(r => r.product_type === 'Oil')?.unit_price ?? settings.OIL_PRICE ?? 40;
    const carbonRate = liveRates.find(r => r.product_type === 'Carbon Black')?.unit_price ?? settings.CARBON_PRICE ?? 35;
    const steelRate = liveRates.find(r => r.product_type === 'Steel')?.unit_price ?? settings.STEEL_PRICE ?? 25;

    const content = document.getElementById('pricing-modal-content');
    if (!content) return;

    content.innerHTML = `
      <form id="pricing-modal-form">
        <div style="display:flex;flex-direction:column;gap:12px;margin-bottom:20px;">
          <!-- Oil -->
          <div style="background:rgba(0,0,0,0.3);padding:12px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.08);display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div style="display:flex;align-items:center;gap:10px;">
              <span style="font-size:1.4rem;">🛢️</span>
              <div>
                <strong style="color:#fff;font-size:0.88rem;display:block;">Pyrolysis Oil</strong>
                <small style="color:#94a3b8;font-size:0.75rem;">Industrial Fuel Oil (L)</small>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <span style="color:#fbbf24;font-weight:700;font-size:0.9rem;">₹</span>
              <input type="number" id="pm-oil" value="${oilRate}" step="0.5" min="1" required style="width:90px;padding:6px 10px;background:rgba(0,0,0,0.4);border:1px solid rgba(255,255,255,0.15);border-radius:6px;color:#fff;font-size:0.9rem;font-weight:700;text-align:right;margin:0;">
              <span style="color:#94a3b8;font-size:0.8rem;">/ L</span>
            </div>
          </div>

          <!-- Carbon Black -->
          <div style="background:rgba(0,0,0,0.3);padding:12px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.08);display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div style="display:flex;align-items:center;gap:10px;">
              <span style="font-size:1.4rem;">🏭</span>
              <div>
                <strong style="color:#fff;font-size:0.88rem;display:block;">Carbon Black</strong>
                <small style="color:#94a3b8;font-size:0.75rem;">Milled Industrial Grade (kg)</small>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <span style="color:#fbbf24;font-weight:700;font-size:0.9rem;">₹</span>
              <input type="number" id="pm-carbon" value="${carbonRate}" step="0.5" min="1" required style="width:90px;padding:6px 10px;background:rgba(0,0,0,0.4);border:1px solid rgba(255,255,255,0.15);border-radius:6px;color:#fff;font-size:0.9rem;font-weight:700;text-align:right;margin:0;">
              <span style="color:#94a3b8;font-size:0.8rem;">/ kg</span>
            </div>
          </div>

          <!-- Steel Wire -->
          <div style="background:rgba(0,0,0,0.3);padding:12px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.08);display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div style="display:flex;align-items:center;gap:10px;">
              <span style="font-size:1.4rem;">⚙️</span>
              <div>
                <strong style="color:#fff;font-size:0.88rem;display:block;">Recovered Steel Wire</strong>
                <small style="color:#94a3b8;font-size:0.75rem;">High-Tensile Baled Steel (kg)</small>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <span style="color:#fbbf24;font-weight:700;font-size:0.9rem;">₹</span>
              <input type="number" id="pm-steel" value="${steelRate}" step="0.5" min="1" required style="width:90px;padding:6px 10px;background:rgba(0,0,0,0.4);border:1px solid rgba(255,255,255,0.15);border-radius:6px;color:#fff;font-size:0.9rem;font-weight:700;text-align:right;margin:0;">
              <span style="color:#94a3b8;font-size:0.8rem;">/ kg</span>
            </div>
          </div>
        </div>

        <button type="submit" id="save-pricing-btn" style="width:100%;padding:11px;background:linear-gradient(135deg,#f59e0b 0%,#d97706 100%);color:#fff;border:none;border-radius:8px;font-weight:700;font-size:0.9rem;cursor:pointer;">
          💾 Save &amp; Publish Live Rates
        </button>
      </form>
    `;

    document.getElementById('pricing-modal-form').onsubmit = async (e) => {
      e.preventDefault();
      const saveBtn = document.getElementById('save-pricing-btn');
      saveBtn.disabled = true;
      saveBtn.textContent = 'Publishing Rates...';
      try {
        const oil = parseFloat(document.getElementById('pm-oil').value);
        const carbon = parseFloat(document.getElementById('pm-carbon').value);
        const steel = parseFloat(document.getElementById('pm-steel').value);

        await Promise.all([
          apiRequest('/api/rates', { method: 'POST', body: { product_type: 'Oil', unit_price: oil } }),
          apiRequest('/api/rates', { method: 'POST', body: { product_type: 'Carbon Black', unit_price: carbon } }),
          apiRequest('/api/rates', { method: 'POST', body: { product_type: 'Steel', unit_price: steel } }),
          apiRequest('/api/settings/prices', { method: 'POST', body: { oil, carbon, steel } })
        ]);

        createFlash('Commodity rates published successfully!', 'success');
        modal.style.display = 'none';
      } catch (err) {
        createFlash(err.message || 'Failed to update rates', 'error');
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = '💾 Save & Publish Live Rates';
      }
    };
  } catch (err) {
    const content = document.getElementById('pricing-modal-content');
    if (content) content.innerHTML = '<div style="color:var(--danger);padding:20px;text-align:center;">Failed to load commodity rates.</div>';
  }
};

/**
 * System Settings & Plant Limits Modal Helper for Admin
 */
const openSettingsModal = async () => {
  let modal = document.getElementById('biz-settings-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'biz-settings-modal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(6px);animation:authFadeIn 0.2s ease-out;';
    document.body.appendChild(modal);
  }

  modal.style.display = 'flex';
  modal.innerHTML = `
    <div style="background:#0f172a;border:1px solid rgba(255,255,255,0.12);border-radius:14px;max-width:500px;width:100%;padding:24px;box-shadow:0 25px 50px rgba(0,0,0,0.7);position:relative;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;border-bottom:1px solid rgba(255,255,255,0.08);padding-bottom:12px;">
        <h2 style="font-size:1.15rem;font-weight:700;color:#fff;margin:0;display:flex;align-items:center;gap:8px;">
          <span>⚙️</span> Plant Operational Limits &amp; Stock Alerts
        </h2>
        <button id="close-settings-modal" style="background:transparent;border:none;color:#94a3b8;font-size:1.4rem;cursor:pointer;line-height:1;">&times;</button>
      </div>
      <p style="color:#94a3b8;font-size:0.8rem;margin:0 0 16px;line-height:1.4;">
        Configure minimum inventory thresholds. When stock levels fall below these limits, automated warning banners are triggered on the Admin Dashboard.
      </p>

      <div id="settings-modal-content">
        <div style="text-align:center;padding:24px;color:#94a3b8;">Loading settings...</div>
      </div>
    </div>
  `;

  document.getElementById('close-settings-modal').onclick = () => { modal.style.display = 'none'; };
  modal.onclick = (e) => { if (e.target === modal) modal.style.display = 'none'; };

  try {
    const settingsRes = await apiRequest('/api/settings').catch(() => null);
    const settings = (settingsRes && settingsRes.data) || {};

    const content = document.getElementById('settings-modal-content');
    if (!content) return;

    content.innerHTML = `
      <form id="settings-modal-form">
        <div style="display:flex;flex-direction:column;gap:14px;margin-bottom:20px;">
          <div style="background:rgba(0,0,0,0.3);padding:12px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.08);display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div style="display:flex;align-items:center;gap:10px;">
              <span style="font-size:1.3rem;">🚚</span>
              <div>
                <strong style="color:#fff;font-size:0.88rem;display:block;">Tyre Stock Minimum</strong>
                <small style="color:#94a3b8;font-size:0.75rem;">Feedstock buffer limit</small>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <input type="number" id="set-tyre-limit" value="${settings.TYRE_LIMIT || 1000}" min="1" required style="width:90px;padding:6px 10px;background:rgba(0,0,0,0.4);border:1px solid rgba(255,255,255,0.15);border-radius:6px;color:#fff;font-size:0.9rem;font-weight:700;text-align:right;margin:0;">
              <span style="color:#94a3b8;font-size:0.8rem;">kg</span>
            </div>
          </div>

          <div style="background:rgba(0,0,0,0.3);padding:12px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.08);display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div style="display:flex;align-items:center;gap:10px;">
              <span style="font-size:1.3rem;">🛢️</span>
              <div>
                <strong style="color:#fff;font-size:0.88rem;display:block;">Pyrolysis Oil Minimum</strong>
                <small style="color:#94a3b8;font-size:0.75rem;">Finished fuel oil reserve</small>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <input type="number" id="set-oil-limit" value="${settings.OIL_LIMIT || 500}" min="1" required style="width:90px;padding:6px 10px;background:rgba(0,0,0,0.4);border:1px solid rgba(255,255,255,0.15);border-radius:6px;color:#fff;font-size:0.9rem;font-weight:700;text-align:right;margin:0;">
              <span style="color:#94a3b8;font-size:0.8rem;">L</span>
            </div>
          </div>

          <div style="background:rgba(0,0,0,0.3);padding:12px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.08);display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div style="display:flex;align-items:center;gap:10px;">
              <span style="font-size:1.3rem;">🏭</span>
              <div>
                <strong style="color:#fff;font-size:0.88rem;display:block;">Carbon Black Minimum</strong>
                <small style="color:#94a3b8;font-size:0.75rem;">Processed carbon reserve</small>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <input type="number" id="set-carbon-limit" value="${settings.CARBON_LIMIT || 500}" min="1" required style="width:90px;padding:6px 10px;background:rgba(0,0,0,0.4);border:1px solid rgba(255,255,255,0.15);border-radius:6px;color:#fff;font-size:0.9rem;font-weight:700;text-align:right;margin:0;">
              <span style="color:#94a3b8;font-size:0.8rem;">kg</span>
            </div>
          </div>
        </div>

        <button type="submit" id="save-settings-submit-btn" style="width:100%;padding:11px;background:linear-gradient(135deg, #3b82f6 0%, #2563eb 100%);color:#fff;border:none;border-radius:8px;font-weight:700;font-size:0.9rem;cursor:pointer;">
          💾 Save Operational Limits
        </button>
      </form>
    `;

    document.getElementById('settings-modal-form').onsubmit = async (e) => {
      e.preventDefault();
      const saveBtn = document.getElementById('save-settings-submit-btn');
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      try {
        const tyre = parseFloat(document.getElementById('set-tyre-limit').value);
        const oil = parseFloat(document.getElementById('set-oil-limit').value);
        const carbon = parseFloat(document.getElementById('set-carbon-limit').value);

        await apiRequest('/api/settings/limits', { method: 'POST', body: { tyre, oil, carbon } });

        createFlash('Plant operational limits saved successfully!', 'success');
        modal.style.display = 'none';
      } catch (err) {
        createFlash(err.message || 'Failed to save limits', 'error');
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = '💾 Save Operational Limits';
      }
    };
  } catch (err) {
    const content = document.getElementById('settings-modal-content');
    if (content) {
      content.innerHTML = '<div style="color:var(--danger);padding:20px;text-align:center;">Failed to load settings.</div>';
    }
  }
};

/**
 * Returns context-specific action label and URL for alerts.
 */
const getAlertAction = (alert) => {
  if (!alert) return { label: 'View', href: '#' };
  switch (alert.type) {
    case 'DATA_GAP':  return { label: 'Reconcile Inventory', href: '/reports.html' };
    case 'TYRE':      return { label: 'Tyre Stock', href: '/reports.html#tyre-stock' };
    case 'OIL':       return { label: 'Production Logs', href: '/reports.html' };
    case 'CARBON':    return { label: 'Production Logs', href: '/reports.html' };
    case 'ANOMALY':   return { label: 'Factory Logs', href: '/reports.html#factory-logs' };
    case 'PAYMENT':   return { label: 'View Invoices', href: '/invoice.html' };
    case 'INVOICE':   return { label: 'View Invoices', href: '/invoice.html' };
    default:          return { label: 'View', href: '#' };
  }
};

/**
 * Download a file securely passing the JWT token.
 */
const downloadAuthenticatedFile = async (url, defaultFilename = 'download') => {
  const token = localStorage.getItem('token');
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(url, { headers });
  
  if (!response.ok) {
    let errMsg = `HTTP ${response.status}`;
    try {
      const errData = await response.json();
      errMsg = errData.message || errMsg;
    } catch (_) {}
    throw new Error(errMsg);
  }

  let filename = defaultFilename;
  const disposition = response.headers.get('Content-Disposition');
  if (disposition && disposition.includes('filename=')) {
    const filenameMatch = disposition.match(/filename="?([^"]+)"?/);
    if (filenameMatch && filenameMatch.length === 2) {
      filename = filenameMatch[1];
    }
  }

  const blob = await response.blob();
  const downloadUrl = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = downloadUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  
  setTimeout(() => {
    window.URL.revokeObjectURL(downloadUrl);
    a.remove();
  }, 100);
};

window.bizHelpers = { 
  apiRequest, 
  formatCurrency, 
  createFlash, 
  buildNav, 
  downloadAuthenticatedFile, 
  getAlertAction,
  getUserRole,
  enforcePageAuth,
  openPricingModal,
  openSettingsModal
};
