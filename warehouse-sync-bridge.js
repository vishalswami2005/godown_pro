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

function round3(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1000) / 1000;
}

function safeQty(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 1000) / 1000;
}

function safeMoney(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100) / 100;
}

function shortHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function itemIdFromKey(k) {
  const slug = k.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  // Keep legacy ASCII slugs intact for compatibility; add hash suffix when truncated or non-ASCII
  if (slug && slug.length === k.length && /^[a-z0-9_]+$/.test(slug)) {
    return 'wh-item-' + slug;
  }
  return 'wh-item-' + (slug ? slug.slice(0, 38) + '-' : '') + shortHash(k);
}

function safeDateStr(val) {
  const s = String(val || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function getWarehouseStorageKey() {
  const email = (window.GODOWN_OTP_VERIFIED_EMAIL || '').trim().toLowerCase();
  if (email) return `${WAREHOUSE_KEY}:${email}`;
  try {
    const sess = JSON.parse(localStorage.getItem('godown:session') || 'null');
    if (sess && sess.demo) return `${WAREHOUSE_KEY}:__demo__`;
    if (sess && sess.email) return `${WAREHOUSE_KEY}:${String(sess.email).trim().toLowerCase()}`;
  } catch { /* ignore */ }
  return WAREHOUSE_KEY;
}

function readWarehouseState() {
  try {
    const key = getWarehouseStorageKey();
    // Never fall back to unscoped WAREHOUSE_KEY for authenticated or demo sessions (prevents cross-user leakage)
    const raw = localStorage.getItem(key);
    if (!raw) return { companyName: DEFAULT_COMPANY, whatsapp: '', inw: [], out: [] };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { companyName: DEFAULT_COMPANY, whatsapp: '', inw: [], out: [] };
    }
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
    if (!entry || typeof entry !== 'object') continue;
    const k = normalizeKey(entry.item);
    if (!k) continue;
    const entryDate = safeDateStr(entry.date);

    if (!itemMap.has(k)) {
      itemMap.set(k, {
        id: itemIdFromKey(k),
        name: String(entry.item).trim(),
        inward: 0,
        outward: 0,
        stock: 0,
        lastUpdated: entryDate
      });
    }

    const rec = itemMap.get(k);
    const qty = safeQty(entry.qty);
    rec.inward = round3(rec.inward + qty);
    rec.stock = round3(rec.inward - rec.outward);
    if (entryDate && entryDate > rec.lastUpdated) rec.lastUpdated = entryDate;

    transactions.push({
      id: 'wh-in-' + String(entry.id || shortHash(`${k}-${entryDate}-${qty}-${transactions.length}`)).replace(/[^A-Za-z0-9_-]/g, '-'),
      itemId: rec.id,
      date: entryDate,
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

  let totalDeliveryCharge = 0;
  let totalLabourCharge = 0;

  // 2. Process Material Outward -> Inventory + Transactions Log
  for (const challan of out) {
    if (!challan || typeof challan !== 'object') continue;
    const deliveryCharge = safeMoney(challan.deliveryCharge);
    const labourCharge = safeMoney(challan.labourCharge);
    totalDeliveryCharge = safeMoney(totalDeliveryCharge + deliveryCharge);
    totalLabourCharge = safeMoney(totalLabourCharge + labourCharge);
    const lines = Array.isArray(challan.lines) ? challan.lines : [];
    const challanDate = safeDateStr(challan.date);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (!line || typeof line !== 'object') continue;
      const k = normalizeKey(line.item);
      if (!k) continue;

      if (!itemMap.has(k)) {
        itemMap.set(k, {
          id: itemIdFromKey(k),
          name: String(line.item).trim(),
          inward: 0,
          outward: 0,
          stock: 0,
          lastUpdated: challanDate
        });
      }

      const rec = itemMap.get(k);
      const qty = safeQty(line.qty);
      rec.outward = round3(rec.outward + qty);
      rec.stock = round3(rec.inward - rec.outward);
      if (challanDate && challanDate > rec.lastUpdated) rec.lastUpdated = challanDate;

      transactions.push({
        id: `wh-out-${String(challan.id || shortHash(`${challan.no || ''}-${challanDate}-${transactions.length}`)).replace(/[^A-Za-z0-9_-]/g, '-')}-${idx}`,
        itemId: rec.id,
        date: challanDate,
        type: 'OUT',
        item: rec.name,
        qty,
        challanNo: String(challan.no || ''),
        party: String(challan.party || ''),
        transport: String(challan.transport || ''),
        lrNo: String(challan.lr || ''),
        description: String(challan.desc || ''),
        deliveryCharge,
        labourCharge,
        totalCharge: safeMoney(deliveryCharge + labourCharge)
      });
    }
  }

  const inventory = Array.from(itemMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  transactions.sort((a, b) => String(b.date).localeCompare(String(a.date)));

  const dashboardStats = {
    totalItems: inventory.length,
    totalInward: round3(inventory.reduce((sum, i) => sum + i.inward, 0)),
    totalOutward: round3(inventory.reduce((sum, i) => sum + i.outward, 0)),
    totalStock: round3(inventory.reduce((sum, i) => sum + i.stock, 0)),
    totalChallans: out.length,
    totalDeliveryCharge,
    totalLabourCharge,
    totalCharges: safeMoney(totalDeliveryCharge + totalLabourCharge),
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
