/**
 * Dataset registry. Every table in the UI and every PDF report is backed by one dataset, so
 * searching, filtering, sorting, pagination and PDF export always agree with each other.
 *
 * A dataset runs `sql` as a sub-query, then applies search / filters / sort / paging on its aliases.
 * `build(q)` can be used instead of `sql` when a filter has to be applied *inside* an aggregate.
 */
const { db } = require('./db');
const { HttpError } = require('./util');

const { can } = require('./perms');

const productSql = `
  SELECT p.id, p.sku, p.barcode, p.name, c.name AS category, p.category_id, s.name AS supplier, p.supplier_id,
         p.unit, p.cost, p.price, p.tax_rate, p.stock, p.reorder_level, p.active,
         CASE WHEN p.stock <= 0 THEN 'out' WHEN p.stock <= p.reorder_level THEN 'low' ELSE 'ok' END AS status,
         ROUND(p.stock * p.cost, 2) AS stock_value,
         ROUND(p.stock * p.price, 2) AS retail_value,
         MAX(ROUND(p.reorder_level * 2 - p.stock, 3), 0) AS reorder_qty,
         p.created_at
  FROM products p
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN suppliers s ON s.id = p.supplier_id`;

const productFilters = {
  category_id: (v) => ['category_id = ?', v],
  supplier_id: (v) => ['supplier_id = ?', v],
  status: (v) => ['status = ?', v],
  active: (v) => ['active = ?', v],
};

const dateFilters = (col) => ({
  from: (v) => [`date(${col}) >= date(?)`, v],
  to: (v) => [`date(${col}) <= date(?)`, v],
});

const datasets = {
  products: {
    title: 'Product List', perm: 'products.view', sql: productSql, orderBy: 'name',
    // ?price_list_id=N shows the price those lists give (the POS uses this for the session's list); products missing from the list keep their own price
    build: (q) => {
      const lid = Number(q.price_list_id);
      if (!lid) return { sql: productSql, params: [], consumed: ['price_list_id'] };
      return { sql: productSql.replace('p.unit, p.cost, p.price,', 'p.unit, p.cost, COALESCE((SELECT i.price FROM price_list_items i WHERE i.price_list_id = ? AND i.product_id = p.id), p.price) AS price,'),
        params: [lid], consumed: ['price_list_id'] };
    },
    // named orderings a client can request with ?sort=<name> (the POS lists in-stock items first, then by name)
    presets: { instock_first: 'CASE WHEN stock > 0 THEN 0 ELSE 1 END, name COLLATE NOCASE' },
    search: ['sku', 'barcode', 'name', 'category', 'supplier'],
    filters: productFilters,
    columns: [
      { key: 'sku', label: 'SKU', w: 1.1 }, { key: 'name', label: 'Product', w: 2.6 },
      { key: 'category', label: 'Category', w: 1.4 }, { key: 'supplier', label: 'Supplier', w: 1.4 },
      { key: 'cost', label: 'Cost', type: 'money', w: 1 }, { key: 'price', label: 'Price', type: 'money', w: 1 },
      { key: 'tax_rate', label: 'VAT', type: 'pct', w: 0.7 }, { key: 'stock', label: 'Stock', type: 'num', w: 0.9 },
      { key: 'status', label: 'Status', type: 'status', w: 0.9 },
    ],
  },
  stock_valuation: {
    title: 'Stock Valuation Report', perm: 'reports.view', sql: productSql, orderBy: 'name', baseWhere: 'active = 1',
    search: ['sku', 'barcode', 'name', 'category', 'supplier'],
    filters: productFilters,
    columns: [
      { key: 'sku', label: 'SKU', w: 1.1 }, { key: 'name', label: 'Product', w: 2.6 },
      { key: 'category', label: 'Category', w: 1.4 }, { key: 'stock', label: 'On hand', type: 'num', w: 0.9 },
      { key: 'cost', label: 'Unit cost', type: 'money', w: 1 }, { key: 'price', label: 'Unit price', type: 'money', w: 1 },
      { key: 'stock_value', label: 'Cost value', type: 'money', w: 1.2, sum: true },
      { key: 'retail_value', label: 'Retail value', type: 'money', w: 1.2, sum: true },
    ],
  },
  low_stock: {
    title: 'Low Stock / Reorder Report', perm: 'reports.view', sql: productSql, orderBy: 'stock', baseWhere: "active = 1 AND status IN ('low','out')",
    search: ['sku', 'barcode', 'name', 'category', 'supplier'],
    filters: productFilters,
    columns: [
      { key: 'sku', label: 'SKU', w: 1.1 }, { key: 'name', label: 'Product', w: 2.6 },
      { key: 'category', label: 'Category', w: 1.4 }, { key: 'supplier', label: 'Supplier', w: 1.6 },
      { key: 'stock', label: 'On hand', type: 'num', w: 0.9 }, { key: 'reorder_level', label: 'Reorder lvl', type: 'num', w: 1 },
      { key: 'reorder_qty', label: 'Suggested order', type: 'num', w: 1.2 }, { key: 'status', label: 'Status', type: 'status', w: 0.9 },
    ],
  },
  movements: {
    title: 'Stock Movement Report', perm: 'stock.movements', orderBy: 'id', orderDir: 'DESC',
    sql: `SELECT m.id, m.created_at, p.sku, p.name AS product, m.product_id, m.type, m.qty, m.balance,
                 m.reference, m.note, u.full_name AS user
          FROM stock_movements m JOIN products p ON p.id = m.product_id LEFT JOIN users u ON u.id = m.user_id`,
    search: ['sku', 'product', 'reference', 'note', 'user'],
    filters: { type: (v) => ['type = ?', v], product_id: (v) => ['product_id = ?', v], ...dateFilters('created_at') },
    columns: [
      { key: 'created_at', label: 'Date', type: 'datetime', w: 1.5 }, { key: 'sku', label: 'SKU', w: 1 },
      { key: 'product', label: 'Product', w: 2.4 }, { key: 'type', label: 'Type', type: 'status', w: 1 },
      { key: 'qty', label: 'Qty', type: 'num', w: 0.8 }, { key: 'balance', label: 'Balance', type: 'num', w: 0.9 },
      { key: 'reference', label: 'Reference', w: 1.2 }, { key: 'user', label: 'User', w: 1.2 },
    ],
  },
  price_lists: {
    title: 'Price Lists', perm: 'products.view', orderBy: 'is_default', orderDir: 'DESC',
    sql: `SELECT l.id, l.name, l.source, l.is_default, l.created_at, u.full_name AS created_by,
                 (SELECT COUNT(*) FROM price_list_items i WHERE i.price_list_id = l.id) AS items
          FROM price_lists l LEFT JOIN users u ON u.id = l.created_by`,
    search: ['name', 'source', 'created_by'], filters: {},
    columns: [
      { key: 'name', label: 'Price list', w: 2.4 }, { key: 'source', label: 'Imported from', w: 2.4 }, { key: 'items', label: 'Products', type: 'int', w: 0.9 },
      { key: 'created_at', label: 'Created', type: 'datetime', w: 1.5 }, { key: 'created_by', label: 'By', w: 1.3 }, { key: 'is_default', label: 'Default', type: 'default', w: 0.8 },
    ],
  },
  price_list_items: {
    title: 'Price List Items', perm: 'products.view', orderBy: 'sku',
    build(q) {
      const lid = Number(q.price_list_id) || (db.prepare('SELECT id FROM price_lists WHERE is_default = 1').get() || {}).id || 0;
      return {
        consumed: ['price_list_id'], params: [lid],
        sql: `SELECT p.id, p.sku, p.name AS product, c.name AS category, p.category_id, p.unit, i.cost, i.price, p.tax_rate,
                     CASE WHEN i.price > 0 THEN ROUND((i.price - i.cost) * 100.0 / i.price, 1) END AS margin
              FROM price_list_items i JOIN products p ON p.id = i.product_id LEFT JOIN categories c ON c.id = p.category_id WHERE i.price_list_id = ?`,
      };
    },
    search: ['sku', 'product', 'category'], filters: { category_id: (v) => ['category_id = ?', v] },
    columns: [
      { key: 'sku', label: 'SKU', w: 1.2 }, { key: 'product', label: 'Product', w: 3 }, { key: 'category', label: 'Category', w: 1.4 }, { key: 'unit', label: 'Unit', w: 0.6 },
      { key: 'cost', label: 'Cost', type: 'money', w: 1 }, { key: 'price', label: 'Price', type: 'money', w: 1 }, { key: 'margin', label: 'Margin %', type: 'num', w: 0.8 },
    ],
  },
  categories: {
    title: 'Categories', perm: 'products.view', orderBy: 'name',
    sql: `SELECT c.id, c.name, c.description, COUNT(p.id) AS products FROM categories c LEFT JOIN products p ON p.category_id = c.id GROUP BY c.id`,
    search: ['name', 'description'], filters: {},
    columns: [
      { key: 'name', label: 'Category', w: 2 }, { key: 'description', label: 'Description', w: 3 },
      { key: 'products', label: 'Products', type: 'int', w: 1 },
    ],
  },
  customers: {
    title: 'Customer List', perm: 'customers.view', orderBy: 'name',
    sql: `SELECT c.id, c.name, c.email, c.phone, c.address, c.tin, c.vat_number, c.national_id, c.active, c.created_at,
                 COUNT(s.id) AS orders, COALESCE(SUM(s.total), 0) AS spent,
                 EXISTS (SELECT 1 FROM prepaid_accounts pa WHERE pa.customer_id = c.id AND pa.active = 1) AS has_prepaid,
                 (SELECT ROUND(SUM(t.amount_usd), 2) FROM prepaid_txns t WHERE t.customer_id = c.id
                    AND EXISTS (SELECT 1 FROM prepaid_accounts pa WHERE pa.customer_id = c.id AND pa.active = 1)) AS prepaid_balance
          FROM customers c LEFT JOIN sales s ON s.customer_id = c.id AND s.status = 'completed' GROUP BY c.id`,
    search: ['name', 'email', 'phone', 'tin', 'vat_number', 'address', 'national_id'],
    filters: { active: (v) => ['active = ?', v], prepaid: (v) => ['has_prepaid = ?', v] },
    columns: [
      { key: 'name', label: 'Name', w: 2 }, { key: 'phone', label: 'Phone', w: 1.3 }, { key: 'national_id', label: 'ID / Passport', w: 1.2 }, { key: 'email', label: 'Email', w: 2 },
      { key: 'tin', label: 'TIN', w: 1.1 }, { key: 'orders', label: 'Orders', type: 'int', w: 0.8 }, { key: 'prepaid_balance', label: 'Prepaid bal.', type: 'money', w: 1, sum: true },
      { key: 'spent', label: 'Total spent', type: 'money', w: 1.1, sum: true }, { key: 'active', label: 'Status', type: 'active', w: 0.8 },
    ],
  },
  suppliers: {
    title: 'Supplier List', perm: 'suppliers.view', orderBy: 'name',
    sql: `SELECT s.id, s.name, s.contact_person, s.email, s.phone, s.address, s.tin, s.active, s.created_at,
                 (SELECT COUNT(*) FROM products p WHERE p.supplier_id = s.id) AS products,
                 (SELECT COALESCE(SUM(total),0) FROM purchase_orders o WHERE o.supplier_id = s.id AND o.status IN ('received','partial')) AS purchased
          FROM suppliers s`,
    search: ['name', 'contact_person', 'email', 'phone', 'tin', 'address'],
    filters: { active: (v) => ['active = ?', v] },
    columns: [
      { key: 'name', label: 'Supplier', w: 2 }, { key: 'contact_person', label: 'Contact', w: 1.5 },
      { key: 'phone', label: 'Phone', w: 1.2 }, { key: 'email', label: 'Email', w: 2 },
      { key: 'products', label: 'Products', type: 'int', w: 0.8 },
      { key: 'purchased', label: 'Purchased', type: 'money', w: 1.1, sum: true }, { key: 'active', label: 'Status', type: 'active', w: 0.8 },
    ],
  },
  sales: {
    title: 'Sales Report', perm: 'sales.view', orderBy: 'id', orderDir: 'DESC',
    sql: `SELECT s.id, s.number, s.created_at, COALESCE(c.name, 'Walk-in') AS customer, s.customer_id, u.full_name AS cashier, s.user_id,
                 s.subtotal, s.discount, s.tax, s.total, s.status, f.number AS invoice,
                 (SELECT GROUP_CONCAT(DISTINCT method) FROM payments WHERE sale_id = s.id) AS methods
          FROM sales s LEFT JOIN customers c ON c.id = s.customer_id JOIN users u ON u.id = s.user_id
          LEFT JOIN fiscal_invoices f ON f.sale_id = s.id`,
    search: ['number', 'customer', 'cashier', 'invoice'],
    filters: {
      status: (v) => ['status = ?', v], customer_id: (v) => ['customer_id = ?', v], user_id: (v) => ['user_id = ?', v],
      method: (v) => ['(\',\' || methods || \',\') LIKE ?', `%,${v},%`], ...dateFilters('created_at'),
    },
    cashierScope: 'user_id', scopeAll: 'sales.view_all',
    columns: [
      { key: 'number', label: 'Sale #', w: 1.1 }, { key: 'created_at', label: 'Date', type: 'datetime', w: 1.5 },
      { key: 'customer', label: 'Customer', w: 1.6 }, { key: 'cashier', label: 'Cashier', w: 1.3 },
      { key: 'discount', label: 'Discount', type: 'money', w: 0.9, sum: true }, { key: 'tax', label: 'VAT', type: 'money', w: 0.9, sum: true },
      { key: 'total', label: 'Total', type: 'money', w: 1, sum: true, sumWhere: "status = 'completed'" },
      { key: 'status', label: 'Status', type: 'status', w: 0.9 },
    ],
  },
  kitchen_orders: {
    title: 'Kitchen Orders', perm: 'kitchen.view', orderBy: 'id', orderDir: 'DESC',
    sql: `SELECT k.id, k.number, s.number AS sale, s.work_area, k.created_at, k.status, k.pause_reason,
                 CASE WHEN k.paused_at IS NOT NULL AND k.status IN ('pending','processing') THEN 'paused' ELSE k.status END AS status_key,
                 CASE WHEN k.paused_at IS NOT NULL AND k.status IN ('pending','processing') THEN 'On Hold' ELSE CASE k.status WHEN 'pending' THEN 'Pending' WHEN 'processing' THEN 'Processing' WHEN 'ready' THEN 'Ready for Collection'
                               WHEN 'partial' THEN 'Partially Collected' WHEN 'collected' THEN 'Fully Collected' ELSE 'Cancelled' END END AS status_label,
                 COALESCE(c.name, 'Walk-in') AS customer, u.full_name AS cashier,
                 (SELECT COUNT(*) FROM kitchen_order_items i WHERE i.order_id = k.id) AS items,
                 pu.full_name AS processed_by, k.processing_at, ru.full_name AS ready_by, k.ready_at, cu.full_name AS collected_by, k.collected_at
          FROM kitchen_orders k JOIN sales s ON s.id = k.sale_id JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
          LEFT JOIN users pu ON pu.id = k.processing_by LEFT JOIN users ru ON ru.id = k.ready_by LEFT JOIN users cu ON cu.id = k.collected_by`,
    search: ['number', 'sale', 'work_area', 'customer', 'cashier', 'processed_by', 'ready_by', 'collected_by'],
    filters: { status: (v) => ['status_key = ?', v], work_area: (v) => ['work_area = ?', v], ...dateFilters('created_at') },
    columns: [
      { key: 'number', label: 'Order #', w: 1 }, { key: 'work_area', label: 'Area', w: 1.1 }, { key: 'sale', label: 'Sale #', w: 1 }, { key: 'created_at', label: 'Placed', type: 'datetime', w: 1.4 },
      { key: 'status_label', label: 'Status', w: 1.3 }, { key: 'pause_reason', label: 'Hold reason', w: 1.5 }, { key: 'customer', label: 'Customer', w: 1.3 }, { key: 'cashier', label: 'Cashier', w: 1.1 },
      { key: 'items', label: 'Items', type: 'int', w: 0.6 }, { key: 'processed_by', label: 'Processed by', w: 1.1 }, { key: 'ready_at', label: 'Ready at', type: 'datetime', w: 1.4 },
      { key: 'collected_by', label: 'Collected by', w: 1.1 }, { key: 'collected_at', label: 'Collected at', type: 'datetime', w: 1.4 },
    ],
  },
  voided_sales: {
    title: 'Voided Sales', perm: 'sales.view', orderBy: 'voided_at', orderDir: 'DESC',
    sql: `SELECT s.id, s.number, s.created_at, s.session_id, CAST(s.session_id AS TEXT) AS session_ref, z.z_number,
                 u.full_name AS cashier, s.user_id, COALESCE(c.name, 'Walk-in') AS customer,
                 (SELECT COUNT(*) FROM sale_items i WHERE i.sale_id = s.id) AS items, s.total,
                 s.void_reason, vu.full_name AS voided_by, s.voided_at
          FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
          LEFT JOIN users vu ON vu.id = s.voided_by LEFT JOIN pos_sessions z ON z.id = s.session_id
          WHERE s.status = 'voided'`,
    search: ['number', 'cashier', 'customer', 'void_reason', 'voided_by', 'session_ref', 'z_number'],
    filters: { user_id: (v) => ['user_id = ?', v], session_id: (v) => ['session_id = ?', v], ...dateFilters('voided_at') },
    cashierScope: 'user_id', scopeAll: 'sales.view_all',
    columns: [
      { key: 'number', label: 'Sale #', w: 1.1 }, { key: 'created_at', label: 'Sold', type: 'datetime', w: 1.5 },
      { key: 'session_id', label: 'Session ID', type: 'int', w: 0.8 }, { key: 'cashier', label: 'Cashier', w: 1.3 },
      { key: 'customer', label: 'Customer', w: 1.3 }, { key: 'items', label: 'Items', type: 'int', w: 0.6 },
      { key: 'total', label: 'Total', type: 'money', w: 0.9, sum: true }, { key: 'void_reason', label: 'Reason', w: 1.8 },
      { key: 'voided_by', label: 'Voided by', w: 1.2 }, { key: 'voided_at', label: 'Voided at', type: 'datetime', w: 1.5 },
    ],
  },
  sales_by_product: {
    title: 'Sales by Product Report', perm: 'reports.view', orderBy: 'revenue', orderDir: 'DESC',
    build(q) {
      const where = ["s.status = 'completed'"];
      const params = [];
      if (q.from) { where.push('date(s.created_at) >= date(?)'); params.push(q.from); }
      if (q.to) { where.push('date(s.created_at) <= date(?)'); params.push(q.to); }
      return {
        consumed: ['from', 'to'], params,
        sql: `SELECT p.id, p.sku, i.name AS product, c.name AS category, p.category_id,
                     SUM(i.qty) AS qty, SUM(i.total) AS revenue, SUM(i.tax) AS tax,
                     SUM(i.qty * i.cost) AS cost, SUM(i.total - i.tax - i.qty * i.cost) AS profit
              FROM sale_items i JOIN sales s ON s.id = i.sale_id JOIN products p ON p.id = i.product_id
              LEFT JOIN categories c ON c.id = p.category_id
              WHERE ${where.join(' AND ')} GROUP BY p.id`,
      };
    },
    search: ['sku', 'product', 'category'], filters: { category_id: (v) => ['category_id = ?', v] },
    columns: [
      { key: 'sku', label: 'SKU', w: 1.1 }, { key: 'product', label: 'Product', w: 2.6 }, { key: 'category', label: 'Category', w: 1.4 },
      { key: 'qty', label: 'Qty sold', type: 'num', w: 0.9, sum: true }, { key: 'revenue', label: 'Revenue', type: 'money', w: 1.1, sum: true },
      { key: 'tax', label: 'VAT', type: 'money', w: 0.9, sum: true }, { key: 'cost', label: 'Cost', type: 'money', w: 1, sum: true },
      { key: 'profit', label: 'Profit', type: 'money', w: 1, sum: true },
    ],
  },
  sessions: {
    title: 'POS Sessions / Z Reports', perm: 'sessions.view', orderBy: 'id', orderDir: 'DESC', cashierScope: 'user_id', scopeAll: 'sessions.view_all',
    sql: `SELECT s.id, s.z_number, u.full_name AS cashier, s.user_id, s.status, s.opened_at, s.closed_at, s.close_reason,
                 (SELECT COUNT(*) FROM sales x WHERE x.session_id = s.id AND x.status = 'completed') AS sales_count,
                 (SELECT COALESCE(SUM(total),0) FROM sales x WHERE x.session_id = s.id AND x.status = 'completed') AS total,
                 json_extract(s.report, '$.cash.variance_usd') AS variance_usd,
                 json_extract(s.report, '$.cash.variance_zar') AS variance_zar,
                 json_extract(s.report, '$.cash.variance_other_usd') AS variance_other_usd
          FROM pos_sessions s JOIN users u ON u.id = s.user_id`,
    search: ['z_number', 'cashier'],
    filters: { status: (v) => ['status = ?', v], user_id: (v) => ['user_id = ?', v], close_reason: (v) => ['close_reason = ?', v], ...dateFilters('opened_at') },
    columns: [
      { key: 'z_number', label: 'Z #', w: 1 }, { key: 'cashier', label: 'Cashier', w: 1.4 }, { key: 'opened_at', label: 'Opened', type: 'datetime', w: 1.5 },
      { key: 'closed_at', label: 'Closed', type: 'datetime', w: 1.5 }, { key: 'close_reason', label: 'Closed', type: 'status', w: 0.8 },
      { key: 'sales_count', label: 'Sales', type: 'int', w: 0.7, sum: true }, { key: 'total', label: 'Takings', type: 'money', w: 1, sum: true },
      { key: 'variance_usd', label: 'USD var.', type: 'money', w: 0.9 }, { key: 'variance_zar', label: 'ZAR var.', type: 'money', w: 0.9 }, { key: 'variance_other_usd', label: 'Other var. (USD eq.)', type: 'money', w: 1.1 },
      { key: 'status', label: 'Status', type: 'status', w: 0.8 },
    ],
  },
  payments: {
    title: 'Payments Report', perm: 'reports.view', orderBy: 'id', orderDir: 'DESC',
    sql: `SELECT p.id, s.number, s.created_at, p.method, p.currency, p.tendered, p.rate, p.amount_usd, p.reference, p.phone, u.full_name AS cashier
          FROM payments p JOIN sales s ON s.id = p.sale_id JOIN users u ON u.id = s.user_id WHERE s.status = 'completed'`,
    search: ['number', 'reference', 'phone', 'cashier'],
    filters: { method: (v) => ['method = ?', v], ...dateFilters('created_at') },
    columns: [
      { key: 'number', label: 'Sale #', w: 1.1 }, { key: 'created_at', label: 'Date', type: 'datetime', w: 1.5 },
      { key: 'method', label: 'Method', type: 'method', w: 1.1 }, { key: 'currency', label: 'Cur', w: 0.6 },
      { key: 'tendered', label: 'Tendered', type: 'money', w: 1 }, { key: 'rate', label: 'Rate', type: 'num', w: 0.7 },
      { key: 'amount_usd', label: 'USD value', type: 'money', w: 1, sum: true },
      { key: 'reference', label: 'Reference', w: 1.3 }, { key: 'phone', label: 'Phone', w: 1.2 },
    ],
  },
  prepaid_accounts: {
    title: 'Prepaid Accounts', perm: 'prepaid.view', orderBy: 'customer',
    sql: `SELECT c.id, c.name AS customer, c.phone, pa.created_at AS opened_at, pa.active,
                 COALESCE((SELECT SUM(amount_usd) FROM prepaid_txns t WHERE t.customer_id = c.id AND t.type IN ('topup','change')), 0) AS topped_up,
                 COALESCE(-(SELECT SUM(amount_usd) FROM prepaid_txns t WHERE t.customer_id = c.id AND t.type IN ('payment','refund')), 0) AS spent,
                 COALESCE((SELECT SUM(amount_usd) FROM prepaid_txns t WHERE t.customer_id = c.id), 0) AS balance,
                 (SELECT MAX(created_at) FROM prepaid_txns t WHERE t.customer_id = c.id) AS last_activity
          FROM prepaid_accounts pa JOIN customers c ON c.id = pa.customer_id`,
    search: ['customer', 'phone'],
    filters: { active: (v) => ['active = ?', v], has_balance: (v) => (v === '1' ? ['balance > ?', 0.004] : ['balance <= ?', 0.004]) },
    columns: [
      { key: 'customer', label: 'Customer', w: 2 }, { key: 'phone', label: 'Phone', w: 1.3 }, { key: 'opened_at', label: 'Opened', type: 'datetime', w: 1.4 },
      { key: 'topped_up', label: 'Topped up', type: 'money', w: 1, sum: true }, { key: 'spent', label: 'Spent (net)', type: 'money', w: 1, sum: true },
      { key: 'balance', label: 'Balance', type: 'money', w: 1, sum: true }, { key: 'last_activity', label: 'Last activity', type: 'datetime', w: 1.4 },
    ],
  },
  prepaid_transactions: {
    title: 'Prepaid Transactions', perm: 'prepaid.view', orderBy: 'id', orderDir: 'DESC',
    sql: `SELECT t.id, t.created_at, t.customer_id, c.name AS customer, t.type, t.amount_usd, t.method, t.currency, t.tendered, t.reference,
                 s.number AS sale, u.full_name AS cashier, t.note
          FROM prepaid_txns t JOIN customers c ON c.id = t.customer_id LEFT JOIN sales s ON s.id = t.sale_id LEFT JOIN users u ON u.id = t.user_id`,
    search: ['customer', 'reference', 'sale', 'cashier', 'note'],
    filters: { customer_id: (v) => ['customer_id = ?', v], type: (v) => ['type = ?', v], ...dateFilters('created_at') },
    columns: [
      { key: 'created_at', label: 'Date', type: 'datetime', w: 1.5 }, { key: 'customer', label: 'Customer', w: 1.6 }, { key: 'type', label: 'Type', type: 'status', w: 0.9 },
      { key: 'amount_usd', label: 'Amount (USD)', type: 'money', w: 1.1, sum: true }, { key: 'method', label: 'Paid by', type: 'method', w: 1.1 },
      { key: 'tendered', label: 'Tendered', type: 'money', w: 0.9 }, { key: 'currency', label: 'Cur', w: 0.5 },
      { key: 'reference', label: 'Reference', w: 1.2 }, { key: 'sale', label: 'Sale', w: 0.9 }, { key: 'cashier', label: 'By', w: 1.1 }, { key: 'note', label: 'Note', w: 1.5 },
    ],
  },
  purchases: {
    title: 'Purchase Orders Report', perm: 'purchases.view', orderBy: 'id', orderDir: 'DESC',
    sql: `SELECT o.id, o.number, o.created_at, o.supplier_id, s.name AS supplier, o.status, o.total, o.received_at, o.notes, o.expected_date, o.short_closed,
                 (SELECT COUNT(*) FROM purchase_items WHERE po_id = o.id) AS lines
          FROM purchase_orders o JOIN suppliers s ON s.id = o.supplier_id`,
    search: ['number', 'supplier', 'notes'],
    filters: { status: (v) => ['status = ?', v], supplier_id: (v) => ['supplier_id = ?', v], ...dateFilters('created_at') },
    columns: [
      { key: 'number', label: 'PO #', w: 1.1 }, { key: 'created_at', label: 'Created', type: 'datetime', w: 1.5 },
      { key: 'supplier', label: 'Supplier', w: 2 }, { key: 'lines', label: 'Lines', type: 'int', w: 0.7 },
      { key: 'total', label: 'Total', type: 'money', w: 1.1, sum: true, sumWhere: "status != 'cancelled'" },
      { key: 'expected_date', label: 'Expected', w: 1.1 }, { key: 'status', label: 'Status', type: 'status', w: 1 }, { key: 'received_at', label: 'Received', type: 'datetime', w: 1.5 },
    ],
  },
  receipts: {
    title: 'Goods Received Report', perm: 'purchases.view', orderBy: 'id', orderDir: 'DESC',
    sql: `SELECT g.id, g.number, g.received_at, g.supplier_id, s.name AS supplier, g.po_id, o.number AS po_number, g.supplier_ref, g.total, u.full_name AS received_by, g.status,
                 (SELECT COUNT(*) FROM grn_items WHERE grn_id = g.id) AS lines,
                 CASE WHEN g.po_id IS NULL THEN 'direct' ELSE 'po' END AS source
          FROM goods_receipts g JOIN suppliers s ON s.id = g.supplier_id LEFT JOIN purchase_orders o ON o.id = g.po_id LEFT JOIN users u ON u.id = g.user_id`,
    search: ['number', 'supplier', 'po_number', 'supplier_ref', 'received_by'],
    filters: { supplier_id: (v) => ['supplier_id = ?', v], status: (v) => ['status = ?', v], source: (v) => ['source = ?', v], po_id: (v) => ['po_id = ?', v], ...dateFilters('received_at') },
    columns: [
      { key: 'number', label: 'GRN #', w: 1.1 }, { key: 'received_at', label: 'Received', type: 'datetime', w: 1.5 }, { key: 'supplier', label: 'Supplier', w: 2 },
      { key: 'po_number', label: 'PO #', w: 1.1 }, { key: 'supplier_ref', label: 'Supplier ref', w: 1.3 }, { key: 'lines', label: 'Lines', type: 'int', w: 0.7 },
      { key: 'total', label: 'Value', type: 'money', w: 1.1, sum: true, sumWhere: "status = 'posted'" }, { key: 'status', label: 'Status', type: 'status', w: 0.8 }, { key: 'received_by', label: 'By', w: 1.2 },
    ],
  },
  users: {
    title: 'Users', perm: 'users.manage', orderBy: 'full_name',
    sql: 'SELECT id, username, full_name, role, active, created_at FROM users',
    search: ['username', 'full_name'], filters: { role: (v) => ['role = ?', v], active: (v) => ['active = ?', v] },
    columns: [
      { key: 'username', label: 'Username', w: 1.5 }, { key: 'full_name', label: 'Name', w: 2 },
      { key: 'role', label: 'Role', type: 'status', w: 1 }, { key: 'active', label: 'Status', type: 'active', w: 0.8 },
      { key: 'created_at', label: 'Created', type: 'datetime', w: 1.5 },
    ],
  },
};

/** Run a dataset query. opts: { all: true } to ignore pagination (PDF export). */
function runDataset(name, q, user, opts = {}) {
  const ds = datasets[name];
  if (!ds) throw new HttpError(404, 'Unknown dataset');
  if (!can(user, ds.perm)) throw new HttpError(403, 'You do not have permission to view this');

  let sql = ds.sql;
  let params = [];
  let consumed = [];
  if (ds.build) {
    const b = ds.build(q);
    sql = b.sql; params = b.params; consumed = b.consumed;
  }

  const where = [];
  const wparams = [];
  if (ds.baseWhere) where.push(`(${ds.baseWhere})`);
  if (ds.cashierScope && !can(user, ds.scopeAll)) { where.push(`${ds.cashierScope} = ?`); wparams.push(user.id); }

  const term = String(q.q || '').trim().slice(0, 100);
  if (term && ds.search.length) {
    const like = `%${term.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    where.push('(' + ds.search.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ') + ')');
    ds.search.forEach(() => wparams.push(like));
  }
  const active = {};
  for (const [k, fn] of Object.entries(ds.filters)) {
    if (consumed.includes(k) || q[k] === undefined || q[k] === '') continue;
    const [clause, val] = fn(String(q[k]));
    where.push(clause); wparams.push(val);
    active[k] = q[k];
  }
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const sortable = new Set(ds.columns.map((c) => c.key).concat(['id']));
  const sort = sortable.has(q.sort) ? q.sort : ds.orderBy;
  const dir = (q.sort ? String(q.dir).toUpperCase() : ds.orderDir || 'ASC') === 'DESC' ? 'DESC' : 'ASC';

  const base = `FROM (${sql}) ${whereSql}`;
  const allParams = [...params, ...wparams];
  const total = db.prepare(`SELECT COUNT(*) c ${base}`).get(...allParams).c;

  let totals = null;
  const sums = ds.columns.filter((c) => c.sum);
  if (sums.length) {
    const sel = sums.map((c) => `COALESCE(SUM(${c.sumWhere ? `CASE WHEN ${c.sumWhere} THEN ${c.key} ELSE 0 END` : c.key}),0) AS ${c.key}`).join(', ');
    totals = db.prepare(`SELECT ${sel} ${base}`).get(...allParams);
  }

  let limit = Math.min(Math.max(parseInt(q.limit) || 10, 1), 100);
  let page = Math.max(parseInt(q.page) || 1, 1);
  const pages = Math.max(Math.ceil(total / limit), 1);
  if (page > pages) page = pages;

  const order = ds.presets && ds.presets[q.sort] ? ds.presets[q.sort] : `${sort} ${dir}`;
  const rowsSql = `SELECT * ${base} ORDER BY ${order}, id DESC` + (opts.all ? '' : ' LIMIT ? OFFSET ?');
  const rows = db.prepare(rowsSql).all(...allParams, ...(opts.all ? [] : [limit, (page - 1) * limit]));

  return {
    title: ds.title, columns: ds.columns, rows, total, page, pages, limit, totals,
    sort, dir, filters: active, search: term,
  };
}

module.exports = { datasets, runDataset };
