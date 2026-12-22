// warehouse-sync-bridge.js
// Connects Warehouse (Inward / Outward) -> Inventory Management, Transactions Log, Dashboard,
// and Full Stock Report PDF / Excel exports.

const WAREHOUSE_KEY = 'ssv_warehouse_v1';
const INVENTORY_KEY = 'godown:inventory';
const TRANSACTIONS_KEY = 'godown:transactions';
const DASHBOARD_KEY = 'godown:dashboard_stats';
const DEFAULT_COMPANY = 'SHREE SIDHI VINAYAKA WAREHOUSE';

function normalizeKey(name) {
  return String(name || '').trim().toLowerCase();
}

function getWarehouseStorageKey() {
  const email = (window.GODOWN_OTP_VERIFIED_EMAIL || '').trim().toLowerCase();
  if (email) return `${WAREHOUSE_KEY}:${email}`;
  try {
    const sess = JSON.parse(localStorage.getItem('godown:session') || 'null');
    if (sess && sess.email && !sess.demo) return `${WAREHOUSE_KEY}:${sess.email.toLowerCase()}`;
  } catch { /* ignore */ }
  return WAREHOUSE_KEY;
}

function readWarehouseState() {
  try {
    const raw = localStorage.getItem(getWarehouseStorageKey()) || localStorage.getItem(WAREHOUSE_KEY);
    if (!raw) return { companyName: DEFAULT_COMPANY, whatsapp: '', inw: [], out: [] };
    const parsed = JSON.parse(raw);
    return {
      companyName: String(parsed.companyName || DEFAULT_COMPANY).trim() || DEFAULT_COMPANY,
      whatsapp: String(parsed.whatsapp || '').trim(),
      inw: Array.isArray(parsed.inw) ? parsed.inw : [],
      out: Array.isArray(parsed.out) ? parsed.out : []
    };
  } catch {
    return { companyName: DEFAULT_COMPANY, whatsapp: '', inw: [], out: [] };
  }
}

export function buildUnifiedGodownData(overrideData) {
  const source = overrideData || readWarehouseState();
  const inw = Array.isArray(source.inw) ? source.inw : [];
  const out = Array.isArray(source.out) ? source.out : [];
  const itemMap = new Map();
  const transactions = [];

  // 1. Process Material Inward -> Inventory + Transactions Log
  for (const entry of inw) {
    const k = normalizeKey(entry.item);
    if (!k) continue;

    if (!itemMap.has(k)) {
      itemMap.set(k, {
        id: 'wh-item-' + k.replace(/[^a-z0-9]+/g, '_').slice(0, 48),
        name: String(entry.item).trim(),
        inward: 0,
        outward: 0,
        stock: 0,
        lastUpdated: entry.date || ''
      });
    }

    const rec = itemMap.get(k);
    const qty = Number(entry.qty) || 0;
    rec.inward += qty;
    rec.stock = Math.max(0, Math.round((rec.inward - rec.outward) * 1000) / 1000);
    if (entry.date && entry.date > rec.lastUpdated) rec.lastUpdated = entry.date;

    transactions.push({
      id: 'wh-in-' + String(entry.id || '').replace(/[^A-Za-z0-9_-]/g, '-'),
      itemId: rec.id,
      date: entry.date || '',
      type: 'IN',
      item: rec.name,
      qty,
      challanNo: '',
      party: 'Material Inward',
      transport: '',
      lrNo: '',
      description: 'Warehouse Inward'
    });
  }

  // 2. Process Material Outward -> Inventory + Transactions Log
  for (const challan of out) {
    const lines = Array.isArray(challan.lines) ? challan.lines : [];
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const k = normalizeKey(line.item);
      if (!k) continue;

      if (!itemMap.has(k)) {
        itemMap.set(k, {
          id: 'wh-item-' + k.replace(/[^a-z0-9]+/g, '_').slice(0, 48),
          name: String(line.item).trim(),
          inward: 0,
          outward: 0,
          stock: 0,
          lastUpdated: challan.date || ''
        });
      }

      const rec = itemMap.get(k);
      const qty = Number(line.qty) || 0;
      rec.outward += qty;
      rec.stock = Math.max(0, Math.round((rec.inward - rec.outward) * 1000) / 1000);
      if (challan.date && challan.date > rec.lastUpdated) rec.lastUpdated = challan.date;

      transactions.push({
        id: `wh-out-${String(challan.id || '').replace(/[^A-Za-z0-9_-]/g, '-')}-${idx}`,
        itemId: rec.id,
        date: challan.date || '',
        type: 'OUT',
        item: rec.name,
        qty,
        challanNo: challan.no || '',
        party: challan.party || '',
        transport: challan.transport || '',
        lrNo: challan.lr || '',
        description: challan.desc || ''
      });
    }
  }

  const inventory = Array.from(itemMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  transactions.sort((a, b) => String(b.date).localeCompare(String(a.date)));

  const dashboardStats = {
    totalItems: inventory.length,
    totalInward: inventory.reduce((sum, i) => sum + i.inward, 0),
    totalOutward: inventory.reduce((sum, i) => sum + i.outward, 0),
    totalStock: inventory.reduce((sum, i) => sum + i.stock, 0),
    totalChallans: out.length,
    totalTransactions: transactions.length,
    syncedAt: new Date().toISOString()
  };

  return { inventory, transactions, dashboardStats };
}

export function getWarehouseReportData(overrideData) {
  const raw = overrideData || readWarehouseState();
  const unified = buildUnifiedGodownData(raw);
  return {
    companyName: String(raw.companyName || DEFAULT_COMPANY).trim() || DEFAULT_COMPANY,
    whatsapp: String(raw.whatsapp || '').trim(),
    inw: Array.isArray(raw.inw) ? raw.inw : [],
    out: Array.isArray(raw.out) ? raw.out : [],
    stockRegister: unified.inventory.map((i) => ({
      item: i.name,
      inward: i.inward,
      outward: i.outward,
      stock: i.stock
    })),
    stats: unified.dashboardStats
  };
}

export function syncWarehouseToApp(overrideData) {
  const payload = buildUnifiedGodownData(overrideData);

  try {
    localStorage.setItem(INVENTORY_KEY, JSON.stringify(payload.inventory));
    localStorage.setItem(TRANSACTIONS_KEY, JSON.stringify(payload.transactions));
    localStorage.setItem(DASHBOARD_KEY, JSON.stringify(payload.dashboardStats));
  } catch (err) {
    console.warn('Could not persist synced warehouse data:', err);
  }

  window.dispatchEvent(new CustomEvent('godown:warehouse-synced', { detail: payload }));
  return payload;
}

window.syncWarehouseToApp = syncWarehouseToApp;
window.getWarehouseReportData = getWarehouseReportData;
