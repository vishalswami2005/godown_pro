// Warehouse Operations module for Godown Pro
// Integrates Material Inward, Material Outward (Delivery Challan + WhatsApp + A4 Print),
// Live Stock Register, Item Master Ledger, and Warehouse Settings/Backup.

const STORAGE_PREFIX = 'ssv_warehouse_v1';
const DEFAULT_COMPANY = 'SHREE SIDHI VINAYAKA WAREHOUSE';
const DEFAULT_WA = '916376400119';

let activeSubTab = 'inw';
let selectedMasterItem = '';
let draftLines = [];
let draftOutForm = null;
let printState = null;

function byId(id) {
  return document.getElementById(id);
}

function currentStorageKey() {
  const email = (window.GODOWN_OTP_VERIFIED_EMAIL || '').trim().toLowerCase();
  if (email) return `${STORAGE_PREFIX}:${email}`;
  try {
    const sess = JSON.parse(localStorage.getItem('godown:session') || 'null');
    if (sess && sess.email && !sess.demo) return `${STORAGE_PREFIX}:${sess.email.toLowerCase()}`;
  } catch { /* ignore */ }
  return STORAGE_PREFIX;
}

function defaultTheme() {
  try {
    return localStorage.getItem('godown:theme') === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function defaultData() {
  return {
    companyName: DEFAULT_COMPANY,
    whatsapp: DEFAULT_WA,
    theme: defaultTheme(),
    inw: [],
    out: []
  };
}

function loadData() {
  const base = defaultData();
  try {
    const raw = localStorage.getItem(currentStorageKey()) || localStorage.getItem(STORAGE_PREFIX);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    return {
      companyName: String(parsed.companyName || DEFAULT_COMPANY).trim() || DEFAULT_COMPANY,
      whatsapp: String(parsed.whatsapp || DEFAULT_WA).replace(/[^\d]/g, '') || DEFAULT_WA,
      theme: parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : defaultTheme(),
      inw: Array.isArray(parsed.inw) ? parsed.inw : [],
      out: Array.isArray(parsed.out) ? parsed.out : []
    };
  } catch {
    return base;
  }
}

function saveData(data) {
  try {
    localStorage.setItem(currentStorageKey(), JSON.stringify(data));
    if (typeof window.syncWarehouseToApp === 'function') {
      window.syncWarehouseToApp(data);
    }
  } catch {
    notify('Could not save warehouse data to browser storage.', true);
  }
}

function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  if (typeof window.applyGlobalTheme === 'function') {
    window.applyGlobalTheme(t);
  } else {
    document.documentElement.setAttribute('data-theme', t);
    document.documentElement.setAttribute('data-wh-theme', t);
  }
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function todayISO() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  const local = new Date(d.getTime() - off * 60000);
  return local.toISOString().slice(0, 10);
}

function formatDateIN(iso) {
  if (!iso || typeof iso !== 'string') return '—';
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function roundQty(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 1000) / 1000;
}

function fmtQty(val) {
  return Number(val || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
}

function normKey(name) {
  return String(name || '').trim().toLowerCase();
}

function getAllItems(data) {
  const map = {};
  data.inw.forEach((e) => {
    const k = normKey(e.item);
    if (k && !map[k]) map[k] = e.item.trim();
  });
  return Object.keys(map).sort().map((k) => map[k]);
}

function totalIn(data, itemName) {
  const k = normKey(itemName);
  return roundQty(
    data.inw.reduce((sum, e) => sum + (normKey(e.item) === k ? Number(e.qty || 0) : 0), 0)
  );
}

function totalOut(data, itemName) {
  const k = normKey(itemName);
  let sum = 0;
  data.out.forEach((c) => {
    (c.lines || []).forEach((l) => {
      if (normKey(l.item) === k) sum += Number(l.qty || 0);
    });
  });
  return roundQty(sum);
}

function liveStock(data, itemName) {
  const diff = totalIn(data, itemName) - totalOut(data, itemName);
  return Math.round(diff * 1000) / 1000;
}

function nextChallanNo(data) {
  let max = 0;
  data.out.forEach((c) => {
    const n = parseInt(c.no, 10);
    if (Number.isFinite(n) && n > max) max = n;
  });
  return String(max + 1);
}

function buildLedger(data, itemName) {
  const k = normKey(itemName);
  const rows = [];
  data.inw.forEach((e) => {
    if (normKey(e.item) === k) {
      rows.push({
        date: e.date || todayISO(),
        id: String(e.id || ''),
        type: 'Inward',
        details: 'Material Received',
        qty: Number(e.qty || 0)
      });
    }
  });
  data.out.forEach((c) => {
    (c.lines || []).forEach((l) => {
      if (normKey(l.item) === k) {
        const extra = [
          `Challan ${c.no || '-'}`,
          c.party || '',
          c.transport || '',
          c.lr ? `LR ${c.lr}` : ''
        ].filter(Boolean).join(', ');
        rows.push({
          date: c.date || todayISO(),
          id: String(c.id || ''),
          type: 'Outward',
          details: extra || 'Dispatched',
          qty: -Number(l.qty || 0)
        });
      }
    });
  });
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id.localeCompare(b.id)));
  let bal = 0;
  rows.forEach((r) => {
    bal = Math.round((bal + r.qty) * 1000) / 1000;
    r.balance = bal;
  });
  return rows;
}

function notify(message, isError = false) {
  if (typeof window.showToast === 'function') {
    window.showToast(message, isError ? 'error' : 'success');
    return;
  }
  const toast = byId('toast');
  const inner = byId('toastInner');
  const msg = byId('toastMessage');
  const undoBtn = byId('toastUndoBtn');
  if (toast && inner && msg) {
    msg.textContent = message;
    inner.className = 'px-4 py-3 rounded-xl shadow-lg text-sm font-medium text-white flex items-center justify-between sm:justify-start gap-3 ' +
      (isError ? 'bg-rose-600' : 'bg-emerald-600');
    if (undoBtn) undoBtn.classList.add('hidden');
    toast.classList.remove('translate-y-24', 'opacity-0');
    clearTimeout(notify._t);
    notify._t = setTimeout(() => toast.classList.add('translate-y-24', 'opacity-0'), 3000);
    return;
  }
  alert(message);
}

function captureOutwardForm() {
  const d = byId('whOutDate');
  if (!d) return;
  draftOutForm = {
    date: d.value || todayISO(),
    no: (byId('whOutNo')?.value || '').trim(),
    party: (byId('whOutParty')?.value || '').trim(),
    transport: (byId('whOutTransport')?.value || '').trim(),
    lr: (byId('whOutLr')?.value || '').trim(),
    desc: (byId('whOutDesc')?.value || '').trim()
  };
}

function renderSubTabs() {
  const tabs = [
    ['inw', 'Material Inward'],
    ['out', 'Material Outward'],
    ['stk', 'Stock Register'],
    ['mas', 'Item Master'],
    ['set', 'Settings']
  ];
  return `
    <div class="wh-subtabs bg-white rounded-2xl p-1.5 border border-slate-200/80 shadow-sm flex gap-1 overflow-x-auto no-print">
      ${tabs.map(([id, label]) => `
        <button type="button" data-action="subtab" data-tab="${id}"
          class="flex-1 min-w-max px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition ${
            activeSubTab === id
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }">${label}</button>
      `).join('')}
    </div>`;
}

function renderInward(data) {
  const itemList = getAllItems(data);
  const recent = data.inw.slice().reverse().slice(0, 50);
  return `
    <div class="bg-white rounded-2xl p-4 sm:p-6 border border-slate-200/80 shadow-sm space-y-4">
      <div>
        <h2 class="text-base font-bold text-slate-900">Material Inward Entry</h2>
        <p class="text-xs text-slate-500">Add incoming stock by item name and quantity</p>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label for="whInDate" class="block text-xs font-semibold text-slate-600 mb-1">Date</label>
          <input id="whInDate" type="date" value="${todayISO()}" class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div>
          <label for="whInItem" class="block text-xs font-semibold text-slate-600 mb-1">Item Name (pick or type new)</label>
          <input id="whInItem" type="text" list="whInItemList" autocomplete="off" placeholder="e.g. Cement 50kg" class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
          <datalist id="whInItemList">
            ${itemList.map((i) => `<option value="${esc(i)}"></option>`).join('')}
          </datalist>
        </div>
        <div>
          <label for="whInQty" class="block text-xs font-semibold text-slate-600 mb-1">Quantity</label>
          <input id="whInQty" type="number" min="0.001" step="any" inputmode="decimal" placeholder="Enter qty" class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
      </div>
      <div>
        <button type="button" data-action="add-inward" class="px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition">
          + Add Inward
        </button>
      </div>
    </div>

    <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
      <div class="px-5 py-4 border-b border-slate-100">
        <h3 class="font-semibold text-slate-900 text-sm">Recent Inward Entries</h3>
      </div>
      ${recent.length === 0
        ? '<p class="p-6 text-center text-sm text-slate-400">No inward entries yet. Add your first item above.</p>'
        : `<div class="overflow-x-auto">
            <table class="w-full text-left border-collapse text-sm">
              <thead>
                <tr class="bg-slate-50 text-slate-500 text-xs border-b border-slate-200">
                  <th class="py-3 px-4 font-semibold">Date</th>
                  <th class="py-3 px-4 font-semibold">Item</th>
                  <th class="py-3 px-4 font-semibold text-right">Qty</th>
                  <th class="py-3 px-4 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${recent.map((e) => `
                  <tr class="hover:bg-slate-50/70">
                    <td class="py-3 px-4 text-xs text-slate-500 whitespace-nowrap">${formatDateIN(e.date)}</td>
                    <td class="py-3 px-4 font-medium text-slate-900">${esc(e.item)}</td>
                    <td class="py-3 px-4 text-right font-bold text-emerald-700">${fmtQty(e.qty)}</td>
                    <td class="py-3 px-4 text-right">
                      <button type="button" data-action="del-inward" data-id="${esc(e.id)}" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-50 text-rose-700 hover:bg-rose-100">Delete</button>
                    </td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>`}
    </div>`;
}

function renderOutward(data) {
  const available = getAllItems(data).filter((item) => liveStock(data, item) > 0);
  const f = draftOutForm || {
    date: todayISO(),
    no: nextChallanNo(data),
    party: '',
    transport: '',
    lr: '',
    desc: ''
  };
  const saved = data.out.slice().reverse();

  return `
    <div class="bg-white rounded-2xl p-4 sm:p-6 border border-slate-200/80 shadow-sm space-y-4">
      <div>
        <h2 class="text-base font-bold text-slate-900">Material Outward / Delivery Challan</h2>
        <p class="text-xs text-slate-500">Select items from inward stock, add transport details, then print on A4 or share on WhatsApp</p>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label for="whOutDate" class="block text-xs font-semibold text-slate-600 mb-1">Date</label>
          <input id="whOutDate" type="date" value="${esc(f.date)}" class="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div>
          <label for="whOutNo" class="block text-xs font-semibold text-slate-600 mb-1">Challan Number *</label>
          <input id="whOutNo" type="text" value="${esc(f.no)}" class="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div>
          <label for="whOutParty" class="block text-xs font-semibold text-slate-600 mb-1">Party Name *</label>
          <input id="whOutParty" type="text" value="${esc(f.party)}" placeholder="Receiver / Party name" class="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div>
          <label for="whOutTransport" class="block text-xs font-semibold text-slate-600 mb-1">Transport Name</label>
          <input id="whOutTransport" type="text" value="${esc(f.transport)}" placeholder="Transport / Vehicle" class="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div>
          <label for="whOutLr" class="block text-xs font-semibold text-slate-600 mb-1">LR Number</label>
          <input id="whOutLr" type="text" value="${esc(f.lr)}" placeholder="LR No." class="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div>
          <label for="whOutDesc" class="block text-xs font-semibold text-slate-600 mb-1">Description</label>
          <input id="whOutDesc" type="text" value="${esc(f.desc)}" placeholder="Remarks / Description" class="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
      </div>

      <div class="pt-2 border-t border-slate-100 space-y-2">
        <label class="block text-xs font-semibold text-slate-600">Add Item from Live Stock</label>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <select id="whOutItem" class="sm:col-span-2 px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl bg-white outline-none focus:ring-2 focus:ring-indigo-500">
            <option value="">${available.length ? 'Select item from stock...' : 'No stock available'}</option>
            ${available.map((i) => `<option value="${esc(i)}">${esc(i)} (In stock: ${fmtQty(liveStock(data, i))})</option>`).join('')}
          </select>
          <input id="whOutQty" type="number" min="0.001" step="any" inputmode="decimal" placeholder="Quantity" class="px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <button type="button" data-action="add-line" class="px-4 py-2 rounded-xl text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition">
          + Add Item to Challan
        </button>
      </div>

      ${draftLines.length > 0 ? `
        <div class="overflow-x-auto border border-slate-200 rounded-xl">
          <table class="w-full text-left border-collapse text-sm">
            <thead>
              <tr class="bg-slate-50 text-slate-500 text-xs border-b border-slate-200">
                <th class="py-2.5 px-4 font-semibold">Item</th>
                <th class="py-2.5 px-4 font-semibold text-right">Qty</th>
                <th class="py-2.5 px-4 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${draftLines.map((l, idx) => `
                <tr>
                  <td class="py-2.5 px-4 font-medium text-slate-900">${esc(l.item)}</td>
                  <td class="py-2.5 px-4 text-right font-semibold">${fmtQty(l.qty)}</td>
                  <td class="py-2.5 px-4 text-right">
                    <button type="button" data-action="remove-line" data-index="${idx}" class="text-xs font-semibold text-rose-600 hover:underline">Remove</button>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : ''}

      <div class="pt-1">
        <button type="button" data-action="save-challan" class="px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition">
          Save Challan &amp; Open A4 Print
        </button>
      </div>
    </div>

    <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
      <div class="px-5 py-4 border-b border-slate-100">
        <h3 class="font-semibold text-slate-900 text-sm">Saved Delivery Challans</h3>
      </div>
      ${saved.length === 0
        ? '<p class="p-6 text-center text-sm text-slate-400">No challans saved yet.</p>'
        : `<div class="overflow-x-auto">
            <table class="w-full text-left border-collapse text-sm">
              <thead>
                <tr class="bg-slate-50 text-slate-500 text-xs border-b border-slate-200">
                  <th class="py-3 px-4 font-semibold">No.</th>
                  <th class="py-3 px-4 font-semibold">Date</th>
                  <th class="py-3 px-4 font-semibold">Party</th>
                  <th class="py-3 px-4 font-semibold text-right">Total Qty</th>
                  <th class="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${saved.map((c) => {
                  const total = (c.lines || []).reduce((s, l) => s + Number(l.qty || 0), 0);
                  return `
                    <tr class="hover:bg-slate-50/70">
                      <td class="py-3 px-4 font-mono text-xs font-bold text-indigo-700">${esc(c.no)}</td>
                      <td class="py-3 px-4 text-xs text-slate-500 whitespace-nowrap">${formatDateIN(c.date)}</td>
                      <td class="py-3 px-4 font-medium text-slate-900">${esc(c.party)}</td>
                      <td class="py-3 px-4 text-right font-bold text-slate-800">${fmtQty(total)}</td>
                      <td class="py-3 px-4 text-right whitespace-nowrap space-x-1">
                        <button type="button" data-action="print-challan" data-id="${esc(c.id)}" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100">A4 Print</button>
                        <button type="button" data-action="wa-challan" data-id="${esc(c.id)}" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100">WhatsApp</button>
                        <button type="button" data-action="del-challan" data-id="${esc(c.id)}" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-50 text-rose-700 hover:bg-rose-100">Delete</button>
                      </td>
                    </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>`}
    </div>`;
}

function renderStockRegister(data) {
  const items = getAllItems(data);
  return `
    <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
      <div class="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
        <div>
          <h2 class="font-bold text-slate-900 text-base">Live Stock Register</h2>
          <p class="text-xs text-slate-500">Auto-calculated from inward and outward entries</p>
        </div>
        ${items.length > 0 ? `
          <button type="button" data-action="print-stock" class="px-4 py-2 rounded-xl text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition">
            A4 Print View
          </button>` : ''}
      </div>
      ${items.length === 0
        ? '<p class="p-6 text-center text-sm text-slate-400">No stock yet. Add material in Material Inward.</p>'
        : `<div class="overflow-x-auto">
            <table class="w-full text-left border-collapse text-sm">
              <thead>
                <tr class="bg-slate-50 text-slate-500 text-xs border-b border-slate-200">
                  <th class="py-3 px-4 font-semibold">Item</th>
                  <th class="py-3 px-4 font-semibold text-right">Inward</th>
                  <th class="py-3 px-4 font-semibold text-right">Outward</th>
                  <th class="py-3 px-4 font-semibold text-right">In Stock</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${items.map((item) => `
                  <tr class="hover:bg-slate-50/70">
                    <td class="py-3 px-4 font-medium text-slate-900">${esc(item)}</td>
                    <td class="py-3 px-4 text-right text-emerald-700 font-semibold">${fmtQty(totalIn(data, item))}</td>
                    <td class="py-3 px-4 text-right text-orange-600 font-semibold">${fmtQty(totalOut(data, item))}</td>
                    <td class="py-3 px-4 text-right font-bold text-slate-900">${fmtQty(liveStock(data, item))}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>`}
    </div>`;
}

function renderItemMaster(data) {
  const items = getAllItems(data);
  if (!selectedMasterItem || !items.includes(selectedMasterItem)) {
    selectedMasterItem = items[0] || '';
  }
  if (!selectedMasterItem) {
    return `
      <div class="bg-white rounded-2xl p-6 border border-slate-200/80 shadow-sm">
        <h2 class="font-bold text-slate-900 text-base mb-1">Item Master Ledger</h2>
        <p class="text-sm text-slate-400">No items yet. Add material in Material Inward.</p>
      </div>`;
  }
  const rows = buildLedger(data, selectedMasterItem);
  return `
    <div class="bg-white rounded-2xl p-4 sm:p-6 border border-slate-200/80 shadow-sm space-y-4">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 class="font-bold text-slate-900 text-base">Item Master Ledger</h2>
          <p class="text-xs text-slate-500">Full history of when stock arrived and where it went</p>
        </div>
        <button type="button" data-action="print-item" class="px-4 py-2 rounded-xl text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition">
          A4 Print View
        </button>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
        <div>
          <label for="whMasterSelect" class="block text-xs font-semibold text-slate-600 mb-1">Select Item</label>
          <select id="whMasterSelect" data-action="select-master" class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl bg-white outline-none focus:ring-2 focus:ring-indigo-500">
            ${items.map((i) => `<option value="${esc(i)}" ${i === selectedMasterItem ? 'selected' : ''}>${esc(i)}</option>`).join('')}
          </select>
        </div>
        <div class="grid grid-cols-3 gap-2 text-center bg-slate-50 p-2.5 rounded-xl border border-slate-200">
          <div><div class="text-[11px] text-slate-500">Inward</div><div class="font-bold text-emerald-700">${fmtQty(totalIn(data, selectedMasterItem))}</div></div>
          <div><div class="text-[11px] text-slate-500">Outward</div><div class="font-bold text-orange-600">${fmtQty(totalOut(data, selectedMasterItem))}</div></div>
          <div><div class="text-[11px] text-slate-500">In Stock</div><div class="font-bold text-slate-900">${fmtQty(liveStock(data, selectedMasterItem))}</div></div>
        </div>
      </div>

      <div class="overflow-x-auto border border-slate-200 rounded-xl">
        <table class="w-full text-left border-collapse text-sm">
          <thead>
            <tr class="bg-slate-50 text-slate-500 text-xs border-b border-slate-200">
              <th class="py-3 px-4 font-semibold">Date</th>
              <th class="py-3 px-4 font-semibold">Type</th>
              <th class="py-3 px-4 font-semibold">Details</th>
              <th class="py-3 px-4 font-semibold text-right">Qty</th>
              <th class="py-3 px-4 font-semibold text-right">Balance</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            ${rows.map((r) => `
              <tr>
                <td class="py-2.5 px-4 text-xs text-slate-500 whitespace-nowrap">${formatDateIN(r.date)}</td>
                <td class="py-2.5 px-4 font-semibold text-xs ${r.qty > 0 ? 'text-emerald-700' : 'text-orange-600'}">${r.type}</td>
                <td class="py-2.5 px-4 text-slate-700">${esc(r.details)}</td>
                <td class="py-2.5 px-4 text-right font-semibold">${fmtQty(Math.abs(r.qty))}</td>
                <td class="py-2.5 px-4 text-right font-bold text-slate-900">${fmtQty(r.balance)}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

function renderSettings(data) {
  const backupJson = JSON.stringify({ inw: data.inw, out: data.out });
  const currentTheme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  return `
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div class="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm space-y-4">
        <div>
          <h2 class="font-bold text-slate-900 text-base">Warehouse Profile &amp; Theme</h2>
          <p class="text-xs text-slate-500">Shown on A4 Delivery Challans and WhatsApp messages</p>
        </div>
        <div>
          <label for="whSetCompany" class="block text-xs font-semibold text-slate-600 mb-1">Warehouse / Company Name</label>
          <input id="whSetCompany" type="text" value="${esc(data.companyName)}" class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div>
          <label for="whSetWa" class="block text-xs font-semibold text-slate-600 mb-1">WhatsApp Number (with country code)</label>
          <input id="whSetWa" type="text" value="${esc(data.whatsapp)}" placeholder="916376400119" class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        <div>
          <label for="whSetTheme" class="block text-xs font-semibold text-slate-600 mb-1">Display Theme</label>
          <select id="whSetTheme" class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl bg-white outline-none focus:ring-2 focus:ring-indigo-500">
            <option value="dark" ${currentTheme === 'dark' ? 'selected' : ''}>Dark Mode (Arctic Glass)</option>
            <option value="light" ${currentTheme === 'light' ? 'selected' : ''}>Light Mode (Frosted Ice)</option>
          </select>
        </div>
        <button type="button" data-action="save-settings" class="px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition">
          Save Settings
        </button>
      </div>

      <div class="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm space-y-4">
        <div>
          <h2 class="font-bold text-slate-900 text-base">Warehouse Backup &amp; Restore</h2>
          <p class="text-xs text-slate-500">Copy or paste JSON backup (compatible with Shree Sidhi Vinayaka Warehouse)</p>
        </div>
        <textarea id="whBackupText" rows="5" class="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500">${esc(backupJson)}</textarea>
        <div class="flex flex-wrap gap-2">
          <button type="button" data-action="copy-backup" class="px-4 py-2 rounded-xl text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition">Copy Backup Text</button>
          <button type="button" data-action="restore-backup" class="px-4 py-2 rounded-xl text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 transition">Restore from Text</button>
        </div>
      </div>
    </div>`;
}

function renderWarehouseView() {
  const host = byId('view-warehouse');
  if (!host) return;
  const data = loadData();

  let body = '';
  if (activeSubTab === 'inw') body = renderInward(data);
  else if (activeSubTab === 'out') body = renderOutward(data);
  else if (activeSubTab === 'stk') body = renderStockRegister(data);
  else if (activeSubTab === 'mas') body = renderItemMaster(data);
  else body = renderSettings(data);

  host.innerHTML = renderSubTabs() + body;
}

function openPrintPreview(mode, id = null) {
  const data = loadData();
  const overlay = byId('whPrintOverlay');
  if (!overlay) return;

  let sheetHtml = `<div class="wh-sheet-head"><h1>${esc(data.companyName)}</h1>`;
  if (mode === 'ch') {
    const c = data.out.find((x) => String(x.id) === String(id));
    if (!c) return notify('Challan not found.', true);
    let total = 0;
    const rows = (c.lines || []).map((l, idx) => {
      total += Number(l.qty || 0);
      return `<tr><td>${idx + 1}</td><td>${esc(l.item)}</td><td class="num">${fmtQty(l.qty)}</td></tr>`;
    }).join('');
    sheetHtml += `
      <div class="wh-sheet-sub">DELIVERY CHALLAN</div></div>
      <div class="wh-sheet-meta">
        <div>Challan No: <strong>${esc(c.no)}</strong></div>
        <div>Date: <strong>${formatDateIN(c.date)}</strong></div>
        <div>Party: <strong>${esc(c.party)}</strong></div>
        <div>Transport: <strong>${esc(c.transport || '—')}</strong></div>
        <div>LR No: <strong>${esc(c.lr || '—')}</strong></div>
        <div>Description: <strong>${esc(c.desc || '—')}</strong></div>
      </div>
      <table>
        <thead><tr><th style="width:60px">Sr.</th><th>Item</th><th class="num" style="width:120px">Quantity</th></tr></thead>
        <tbody>
          ${rows}
          <tr><td colspan="2"><strong>Total Quantity</strong></td><td class="num"><strong>${fmtQty(total)}</strong></td></tr>
        </tbody>
      </table>
      <div class="wh-sheet-sign"><span>Receiver Sign</span><span>Authorised Sign</span></div>`;
  } else if (mode === 'st') {
    const items = getAllItems(data);
    let sumIn = 0, sumOut = 0, sumStk = 0;
    const rows = items.map((item, idx) => {
      const i = totalIn(data, item);
      const o = totalOut(data, item);
      const s = liveStock(data, item);
      sumIn += i; sumOut += o; sumStk += s;
      return `<tr><td>${idx + 1}</td><td>${esc(item)}</td><td class="num">${fmtQty(i)}</td><td class="num">${fmtQty(o)}</td><td class="num"><strong>${fmtQty(s)}</strong></td></tr>`;
    }).join('');
    sheetHtml += `
      <div class="wh-sheet-sub">STOCK REGISTER — As on ${formatDateIN(todayISO())}</div></div>
      <table>
        <thead><tr><th style="width:60px">Sr.</th><th>Item</th><th class="num">Inward</th><th class="num">Outward</th><th class="num">In Stock</th></tr></thead>
        <tbody>
          ${rows}
          <tr><td colspan="2"><strong>Total</strong></td><td class="num"><strong>${fmtQty(sumIn)}</strong></td><td class="num"><strong>${fmtQty(sumOut)}</strong></td><td class="num"><strong>${fmtQty(sumStk)}</strong></td></tr>
        </tbody>
      </table>`;
  } else {
    const rows = buildLedger(data, selectedMasterItem).map((r) =>
      `<tr><td>${formatDateIN(r.date)}</td><td>${r.type}</td><td>${esc(r.details)}</td><td class="num">${fmtQty(Math.abs(r.qty))}</td><td class="num">${fmtQty(r.balance)}</td></tr>`
    ).join('');
    sheetHtml += `
      <div class="wh-sheet-sub">ITEM LEDGER: ${esc(selectedMasterItem)} — As on ${formatDateIN(todayISO())}</div></div>
      <table>
        <thead><tr><th>Date</th><th>Type</th><th>Details</th><th class="num">Qty</th><th class="num">Balance</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  printState = { mode, id };
  byId('whPrintSheet').innerHTML = sheetHtml;
  overlay.classList.remove('hidden');
  document.body.classList.add('wh-printing');
}

function closePrintPreview() {
  printState = null;
  byId('whPrintOverlay')?.classList.add('hidden');
  document.body.classList.remove('wh-printing');
}

function shareWhatsApp(id) {
  const data = loadData();
  const c = data.out.find((x) => String(x.id) === String(id));
  if (!c) return notify('Challan not found.', true);
  let total = 0;
  let text = `*${data.companyName}*\nDelivery Challan No: ${c.no}\nDate: ${formatDateIN(c.date)}\nParty: ${c.party}`;
  if (c.transport) text += `\nTransport: ${c.transport}`;
  if (c.lr) text += `\nLR No: ${c.lr}`;
  if (c.desc) text += `\nDescription: ${c.desc}`;
  text += '\n\nItems:\n';
  (c.lines || []).forEach((l) => {
    total += Number(l.qty || 0);
    text += `- ${l.item}: ${fmtQty(l.qty)}\n`;
  });
  text += `\nTotal quantity: ${fmtQty(total)}`;
  const waNum = (data.whatsapp || DEFAULT_WA).replace(/[^\d]/g, '');
  window.open(`https://wa.me/${waNum}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
}

function handleAction(event) {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;
  const data = loadData();

  if (action === 'subtab') {
    if (activeSubTab === 'out') captureOutwardForm();
    activeSubTab = target.dataset.tab;
    renderWarehouseView();
    return;
  }

  if (action === 'add-inward') {
    const itemInput = (byId('whInItem')?.value || '').trim();
    const qty = roundQty(byId('whInQty')?.value);
    const date = byId('whInDate')?.value || todayISO();
    if (!itemInput) return notify('Enter the item name.', true);
    if (qty <= 0) return notify('Enter a quantity greater than 0.', true);
    const existing = getAllItems(data).find((i) => normKey(i) === normKey(itemInput));
    data.inw.push({ id: uid(), date, item: existing || itemInput, qty });
    saveData(data);
    notify('Material inward added.');
    renderWarehouseView();
    return;
  }

  if (action === 'del-inward') {
    const id = target.dataset.id;
    const entry = data.inw.find((x) => String(x.id) === String(id));
    if (!entry) return;
    if (liveStock(data, entry.item) - Number(entry.qty || 0) < 0) {
      return notify('Cannot delete: stock would go below 0.', true);
    }
    data.inw = data.inw.filter((x) => String(x.id) !== String(id));
    saveData(data);
    notify('Inward entry deleted.');
    renderWarehouseView();
    return;
  }

  if (action === 'add-line') {
    captureOutwardForm();
    const item = (byId('whOutItem')?.value || '').trim();
    const qty = roundQty(byId('whOutQty')?.value);
    if (!item) return notify('Select an item from stock.', true);
    if (qty <= 0) return notify('Enter a quantity greater than 0.', true);
    const alreadyInDraft = draftLines.reduce((s, l) => s + (normKey(l.item) === normKey(item) ? l.qty : 0), 0);
    const available = liveStock(data, item);
    if (alreadyInDraft + qty > available) {
      return notify(`Only ${fmtQty(Math.max(0, available - alreadyInDraft))} left in stock.`, true);
    }
    const found = draftLines.find((l) => normKey(l.item) === normKey(item));
    if (found) found.qty = roundQty(found.qty + qty);
    else draftLines.push({ item, qty });
    renderWarehouseView();
    return;
  }

  if (action === 'remove-line') {
    captureOutwardForm();
    const idx = Number(target.dataset.index);
    if (Number.isInteger(idx) && idx >= 0 && idx < draftLines.length) {
      draftLines.splice(idx, 1);
      renderWarehouseView();
    }
    return;
  }

  if (action === 'save-challan') {
    captureOutwardForm();
    const f = draftOutForm;
    if (!draftLines.length) return notify('Add at least one item to the challan.', true);
    if (!f.party) return notify('Enter the party name.', true);
    if (!f.no) return notify('Enter the challan number.', true);
    if (data.out.some((c) => String(c.no).trim().toLowerCase() === f.no.toLowerCase())) {
      return notify('Challan number already exists.', true);
    }
    const newChallan = {
      id: uid(),
      date: f.date || todayISO(),
      no: f.no,
      party: f.party,
      transport: f.transport,
      lr: f.lr,
      desc: f.desc,
      lines: draftLines.map((l) => ({ item: l.item, qty: l.qty }))
    };
    data.out.push(newChallan);
    saveData(data);
    draftLines = [];
    draftOutForm = null;
    notify(`Challan #${newChallan.no} saved.`);
    renderWarehouseView();
    openPrintPreview('ch', newChallan.id);
    return;
  }

  if (action === 'del-challan') {
    const id = target.dataset.id;
    data.out = data.out.filter((c) => String(c.id) !== String(id));
    saveData(data);
    notify('Challan deleted.');
    renderWarehouseView();
    return;
  }

  if (action === 'print-challan') return openPrintPreview('ch', target.dataset.id);
  if (action === 'wa-challan') return shareWhatsApp(target.dataset.id);
  if (action === 'print-stock') return openPrintPreview('st');
  if (action === 'print-item') return openPrintPreview('it');

  if (action === 'save-settings') {
    const companyName = (byId('whSetCompany')?.value || '').trim() || DEFAULT_COMPANY;
    const whatsapp = (byId('whSetWa')?.value || '').replace(/[^\d]/g, '') || DEFAULT_WA;
    const theme = byId('whSetTheme')?.value === 'light' ? 'light' : 'dark';
    data.companyName = companyName;
    data.whatsapp = whatsapp;
    data.theme = theme;
    saveData(data);
    applyTheme(theme);
    notify('Warehouse settings saved.');
    return;
  }

  if (action === 'copy-backup') {
    const text = byId('whBackupText')?.value || '';
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(() => notify('Backup JSON copied!')).catch(() => notify('Copy failed.', true));
    } else {
      const ta = byId('whBackupText');
      if (ta) { ta.select(); document.execCommand('copy'); notify('Backup JSON copied!'); }
    }
    return;
  }

  if (action === 'restore-backup') {
    try {
      const parsed = JSON.parse(byId('whBackupText')?.value || '');
      if (!Array.isArray(parsed.inw) || !Array.isArray(parsed.out)) throw new Error('Invalid format');
      data.inw = parsed.inw;
      data.out = parsed.out;
      saveData(data);
      notify('Warehouse data restored.');
      renderWarehouseView();
    } catch {
      notify('Backup text is not valid JSON.', true);
    }
  }
}

function installWarehouseModule() {
  const main = document.querySelector('#appShell main');
  const sidebarNav = document.querySelector('#sidebar nav');
  const mobileNavGrid = document.querySelector('nav[aria-label="Mobile navigation"] > div');
  if (!main || !sidebarNav || byId('view-warehouse')) return;

  const section = document.createElement('section');
  section.id = 'view-warehouse';
  section.className = 'hidden space-y-4 sm:space-y-5';
  section.addEventListener('click', handleAction);
  section.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'whMasterSelect') {
      selectedMasterItem = e.target.value;
      renderWarehouseView();
    }
  });
  main.appendChild(section);

  const navBtn = document.createElement('button');
  navBtn.type = 'button';
  navBtn.id = 'nav-warehouse';
  navBtn.title = 'Warehouse';
  navBtn.className = 'w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition text-slate-300 hover:bg-slate-800 hover:text-white';
  navBtn.innerHTML = `
    <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
      <path stroke-linecap="round" stroke-linejoin="round" d="M3 10l9-6 9 6v10a1 1 0 01-1 1H4a1 1 0 01-1-1V10zm5 11v-6h8v6" />
    </svg>
    <span>Warehouse</span>`;
  navBtn.addEventListener('click', () => window.switchView && window.switchView('warehouse'));
  sidebarNav.appendChild(navBtn);

  if (mobileNavGrid) {
    mobileNavGrid.classList.remove('grid-cols-4');
    mobileNavGrid.classList.add('grid-cols-5');
    const mBtn = document.createElement('button');
    mBtn.type = 'button';
    mBtn.id = 'mnav-warehouse';
    mBtn.className = 'mnav-btn flex flex-col items-center justify-center gap-1 text-[11px] font-semibold transition text-slate-500';
    mBtn.innerHTML = `
      <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" d="M3 10l9-6 9 6v10a1 1 0 01-1 1H4a1 1 0 01-1-1V10zm5 11v-6h8v6" />
      </svg>
      <span>Warehouse</span>`;
    mBtn.addEventListener('click', () => window.switchView && window.switchView('warehouse'));
    mobileNavGrid.appendChild(mBtn);
  }

  const overlay = document.createElement('div');
  overlay.id = 'whPrintOverlay';
  overlay.className = 'hidden fixed inset-0 z-[80] bg-slate-950/80 backdrop-blur-sm overflow-y-auto p-4';
  overlay.innerHTML = `
    <div class="no-print max-w-[794px] mx-auto mb-3 flex items-center justify-between gap-2">
      <button type="button" id="whPrintBack" class="px-4 py-2 rounded-xl text-sm font-semibold bg-slate-800 border border-white/15 text-white hover:bg-slate-700">← Back</button>
      <button type="button" id="whPrintNow" class="px-5 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm">Print A4</button>
    </div>
    <div id="whPrintSheet" class="wh-print-sheet"></div>`;
  document.body.appendChild(overlay);
  byId('whPrintBack').addEventListener('click', closePrintPreview);
  byId('whPrintNow').addEventListener('click', () => window.print());

  const originalSwitchView = window.switchView;
  if (typeof originalSwitchView === 'function') {
    window.switchView = function (viewName) {
      const isWh = viewName === 'warehouse';
      if (isWh) {
        ['dashboard', 'inventory', 'transactions', 'reports'].forEach((v) => {
          byId('view-' + v)?.classList.add('hidden');
          const b = byId('nav-' + v);
          if (b) {
            b.classList.remove('bg-indigo-600', 'text-white', 'shadow-sm');
            b.classList.add('text-slate-300', 'hover:bg-slate-800', 'hover:text-white');
          }
          const m = byId('mnav-' + v);
          if (m) { m.classList.remove('text-indigo-600'); m.classList.add('text-slate-500'); }
        });
        section.classList.remove('hidden');
        navBtn.classList.add('bg-indigo-600', 'text-white', 'shadow-sm');
        navBtn.classList.remove('text-slate-300', 'hover:bg-slate-800', 'hover:text-white');
        const mWh = byId('mnav-warehouse');
        if (mWh) { mWh.classList.add('text-indigo-600'); mWh.classList.remove('text-slate-500'); }
        const title = byId('pageTitle');
        if (title) title.textContent = 'Warehouse Operations';
        if (typeof window.toggleSidebar === 'function') window.toggleSidebar(false);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        renderWarehouseView();
      } else {
        section.classList.add('hidden');
        navBtn.classList.remove('bg-indigo-600', 'text-white', 'shadow-sm');
        navBtn.classList.add('text-slate-300', 'hover:bg-slate-800', 'hover:text-white');
        const mWh = byId('mnav-warehouse');
        if (mWh) { mWh.classList.remove('text-indigo-600'); mWh.classList.add('text-slate-500'); }
        originalSwitchView.call(this, viewName);
      }
    };
  }

  window.addEventListener('godown:otp-verified', () => {
    if (!section.classList.contains('hidden')) renderWarehouseView();
  });
  window.addEventListener('godown:logout', () => {
    draftLines = [];
    draftOutForm = null;
    closePrintPreview();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && printState) closePrintPreview();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', installWarehouseModule);
} else {
  installWarehouseModule();
}
