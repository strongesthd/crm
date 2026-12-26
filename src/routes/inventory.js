const { randomInt } = require('node:crypto');
const express = require('express');

const { PAYMENT_STATUSES } = require('../db');
const { requireRoles } = require('../middleware/auth');
const { setFlash } = require('../middleware/flash');
const { formatCurrency, formatDate } = require('../utils/format');
const { getEffectiveSalePrice } = require('../utils/inventory-pricing');
const { createPagination } = require('../utils/pagination');
const { applyInventoryDocumentApproval } = require('../utils/inventory');
const { isValidDate } = require('./transactions');

const INVENTORY_ROLES = ['admin', 'manager', 'accountant'];
const INVENTORY_DOCUMENT_ROLES = ['admin', 'manager', 'accountant', 'sale'];
const MAX_AMOUNT = 9_000_000_000_000;
const OPTION_TYPES = {
  categories: {
    label: 'Danh mục',
    productColumn: 'category',
    table: 'inventory_categories',
  },
  units: {
    label: 'Đơn vị tính',
    productColumn: 'unit',
    table: 'inventory_units',
  },
};

const createInventoryRouter = (db) => {
  const router = express.Router();

  router.get('/', (req, res) => {
    const isSale = req.currentUser.role === 'sale';
    const canManageInventory = INVENTORY_ROLES.some((role) =>
      role === 'admin'
        ? req.currentUser.isAdmin
        : req.currentUser.role === role,
    );
    const canCreateSale = isSale || canManageInventory;
    const today = new Date().toISOString().slice(0, 10);
    const warehouses = db
      .prepare(
        `SELECT w.id, w.name,
          (SELECT COUNT(*) FROM inventory_documents d
           WHERE d.warehouse_id = w.id) AS document_count,
          (SELECT COUNT(*) FROM inventory_transfers t
           WHERE t.source_warehouse_id = w.id
              OR t.destination_warehouse_id = w.id) AS transfer_count,
          (SELECT COUNT(*) FROM product_warehouse_stock s
           WHERE s.warehouse_id = w.id AND s.quantity > 0) AS stocked_product_count
         FROM warehouses w
         ORDER BY w.id`,
      )
      .all();
    for (const warehouse of warehouses) {
      warehouse.canDelete =
        warehouses.length > 1 &&
        warehouse.document_count === 0 &&
        warehouse.transfer_count === 0 &&
        warehouse.stocked_product_count === 0;
      warehouse.deleteReason =
        warehouse.document_count > 0 || warehouse.transfer_count > 0
          ? 'Đã có chứng từ hoặc lịch sử điều chuyển'
          : warehouse.stocked_product_count > 0
            ? 'Còn hàng tồn'
            : warehouses.length === 1
              ? 'Phải giữ lại ít nhất một kho'
              : '';
    }
    const stockByProductId = new Map();
    for (const stock of db
      .prepare(
        `SELECT product_id, warehouse_id, quantity
         FROM product_warehouse_stock`,
      )
      .all()) {
      const productStock = stockByProductId.get(stock.product_id) || {};
      productStock[stock.warehouse_id] = stock.quantity;
      stockByProductId.set(stock.product_id, productStock);
    }
    const products = db
      .prepare(
        `SELECT id, sku, name, category, unit, cost_price, sale_price,
          promotion_type, promotion_value, promotion_start_date,
          promotion_end_date, stock_quantity, is_active
         FROM products
         WHERE is_active = 1 OR stock_quantity > 0
         ORDER BY name COLLATE NOCASE`,
      )
      .all()
      .map((product) => {
        const priceInfo = getEffectiveSalePrice(product, today);
        const viewProduct = {
          ...product,
          warehouseStocks: stockByProductId.get(product.id) || {},
          formattedWarehouseStocks: Object.fromEntries(
            warehouses.map((warehouse) => [
              warehouse.id,
              formatQuantity(
                stockByProductId.get(product.id)?.[warehouse.id] || 0,
              ),
            ]),
          ),
          effectiveSalePrice: priceInfo.price,
          effectiveSalePriceDate: today,
          formattedSalePrice: formatCurrency(priceInfo.price),
          formattedListPrice: formatCurrency(product.sale_price),
          formattedStock: formatQuantity(product.stock_quantity),
          promotionLabel: priceInfo.discount > 0
            ? `-${formatCurrency(priceInfo.discount)}`
            : '',
        };

        if (canManageInventory) {
          viewProduct.formattedCostPrice = formatCurrency(product.cost_price);
          viewProduct.formattedStockValue = formatCurrency(
            product.stock_quantity * product.cost_price,
          );
          viewProduct.formattedUnitMargin = formatCurrency(
            priceInfo.price - product.cost_price,
          );
          viewProduct.detailsJson = JSON.stringify({
            ...product,
            stock_quantity: undefined,
          });
        }

        return viewProduct;
      });

    const totalDocumentItems = isSale
      ? db
          .prepare(
            'SELECT COUNT(*) AS count FROM inventory_documents WHERE created_by = ?',
          )
          .get(req.currentUser.id).count
      : db.prepare('SELECT COUNT(*) AS count FROM inventory_documents').get().count;
    const documentsPagination = createPagination({
      page: req.query.tab === 'documents' ? req.query.page : undefined,
      totalItems: totalDocumentItems,
      basePath: '/inventory',
      filters: { tab: 'documents' },
    });
    const documents = db
      .prepare(
        `SELECT d.id, d.document_type, d.document_date, d.party_name,
          d.payment_status, d.deposit_amount, d.approval_status, d.rejection_reason,
          d.warehouse_id, w.name AS warehouse_name,
          u.full_name AS creator_name,
          COUNT(i.id) AS line_count,
          ${canManageInventory
            ? 'COALESCE(SUM(ROUND(i.quantity * (i.unit_price - i.discount_per_unit), 0)), 0) AS total_amount'
            : 'NULL AS total_amount'}
          ${canManageInventory
            ? ', COALESCE(SUM(ROUND(i.quantity * (i.unit_price - i.discount_per_unit - i.unit_cost), 0)), 0) AS gross_profit_amount'
            : ', NULL AS gross_profit_amount'}
         FROM inventory_documents d
         LEFT JOIN warehouses w ON w.id = d.warehouse_id
         LEFT JOIN inventory_document_items i ON i.document_id = d.id
         LEFT JOIN users u ON u.id = d.created_by
         ${isSale ? 'WHERE d.created_by = ?' : ''}
         GROUP BY d.id
         ORDER BY d.document_date DESC, d.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...(isSale
        ? [req.currentUser.id, documentsPagination.pageSize, documentsPagination.offset]
        : [documentsPagination.pageSize, documentsPagination.offset]))
      .map((document) => ({
        ...document,
        formattedDate: formatDate(document.document_date),
        formattedAmount: canManageInventory
          ? formatCurrency(document.total_amount)
          : null,
        formattedGrossProfit: canManageInventory
          ? formatCurrency(document.gross_profit_amount)
          : null,
        formattedRemainingAmount: canManageInventory
          ? formatCurrency(
              Math.max(
                0,
                document.total_amount - (document.deposit_amount || 0),
              ),
            )
          : null,
        paymentStatusLabel:
          document.deposit_amount > 0 ? 'Đã đặt cọc' : document.payment_status,
      }));

    const customers = isSale
      ? db
          .prepare(
            `SELECT c.id, c.name FROM customers c
             WHERE c.is_public = 1 OR c.owner_id = ? OR EXISTS (
               SELECT 1 FROM customer_shares cs
               WHERE cs.customer_id = c.id AND cs.user_id = ?
             )
             ORDER BY c.name COLLATE NOCASE`,
          )
          .all(req.currentUser.id, req.currentUser.id)
      : canManageInventory
        ? db.prepare('SELECT id, name FROM customers ORDER BY name COLLATE NOCASE').all()
        : [];
    const categories = db
      .prepare(
        `SELECT c.id, c.name, COUNT(p.id) AS product_count
         FROM inventory_categories c
         LEFT JOIN products p ON p.category COLLATE NOCASE = c.name
         GROUP BY c.id
         ORDER BY c.name COLLATE NOCASE`,
      )
      .all();
    const units = db
      .prepare(
        `SELECT u.id, u.name, COUNT(p.id) AS product_count
         FROM inventory_units u
         LEFT JOIN products p ON p.unit COLLATE NOCASE = u.name
         GROUP BY u.id
         ORDER BY u.name COLLATE NOCASE`,
      )
      .all();
    const transferPagination = createPagination({
      page: req.query.tab === 'transfers' ? req.query.page : undefined,
      totalItems: db.prepare('SELECT COUNT(*) AS count FROM inventory_transfers').get().count,
      basePath: '/inventory',
      filters: { tab: 'transfers' },
    });
    const transfers = db
      .prepare(
        `SELECT t.id, t.transfer_date, t.note, t.approval_status,
          source.name AS source_warehouse_name,
          destination.name AS destination_warehouse_name,
          u.full_name AS creator_name,
          reviewer.full_name AS reviewer_name,
          receipt.id AS receipt_id,
          receipt.receipt_date,
          receipt.approval_status AS receipt_approval_status,
          receiver.full_name AS receiver_name,
          receipt_reviewer.full_name AS receipt_reviewer_name,
          COUNT(i.id) AS line_count,
          GROUP_CONCAT(i.product_name || ' × ' || i.quantity, ', ') AS item_summary
         FROM inventory_transfers t
         JOIN warehouses source ON source.id = t.source_warehouse_id
         JOIN warehouses destination ON destination.id = t.destination_warehouse_id
         LEFT JOIN users u ON u.id = t.created_by
         LEFT JOIN users reviewer ON reviewer.id = t.reviewed_by
         LEFT JOIN inventory_transfer_receipts receipt
           ON receipt.transfer_id = t.id
         LEFT JOIN users receiver ON receiver.id = receipt.received_by
         LEFT JOIN users receipt_reviewer ON receipt_reviewer.id = receipt.reviewed_by
         LEFT JOIN inventory_transfer_items i ON i.transfer_id = t.id
         GROUP BY t.id
         ORDER BY t.transfer_date DESC, t.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(transferPagination.pageSize, transferPagination.offset)
      .map((transfer) => ({
        ...transfer,
        formattedDate: formatDate(transfer.transfer_date),
      }));

    res.render('inventory', {
      title: 'Quản lý kho',
      activePage: 'inventory',
      products,
      warehouses,
      categories,
      units,
      activeInventoryTab:
        req.query.tab === 'documents'
          ? 'documents'
          : req.query.tab === 'transfers'
            ? 'transfers'
            : 'products',
      documentsPagination,
      transferPagination,
      showInventoryOptionsModal: req.query.manageOptions === '1',
      productsForForms: canCreateSale
        ? products
            .filter((product) => product.is_active)
            .map((product) => ({
              id: product.id,
              sku: product.sku,
              name: product.name,
              unit: product.unit,
              stockQuantity: product.stock_quantity,
              warehouseStocks: product.warehouseStocks,
              ...(canManageInventory ? { costPrice: product.cost_price } : {}),
              salePrice: product.sale_price,
              effectiveSalePrice: product.effectiveSalePrice,
              effectiveSalePriceDate: product.effectiveSalePriceDate,
              promotionType: product.promotion_type,
              promotionValue: product.promotion_value,
              promotionStartDate: product.promotion_start_date,
              promotionEndDate: product.promotion_end_date,
            }))
        : [],
      documents,
      transfers,
      canApproveTransfers: req.currentUser.isAdmin || req.currentUser.role === 'manager',
      customers,
      paymentStatuses: PAYMENT_STATUSES,
      canManageInventory,
      canViewCosts: canManageInventory,
      canCreateSale,
      autoApproveReceipts: req.currentUser.role === 'accountant',
    });
  });

  router.post(
    '/warehouses',
    requireRoles(...INVENTORY_ROLES),
    (req, res) => {
      const name = readText(req.body.name, 'Tên kho', 100);
      const createWarehouse = db.transaction(() => {
        const warehouseId = Number(
          db
            .prepare('INSERT INTO warehouses (name) VALUES (?)')
            .run(name).lastInsertRowid,
        );
        db.prepare(
          `INSERT INTO product_warehouse_stock (product_id, warehouse_id, quantity)
           SELECT id, ?, 0 FROM products`,
        ).run(warehouseId);
      });

      try {
        createWarehouse.immediate();
      } catch (error) {
        if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
          throw createHttpError(409, 'Tên kho này đã tồn tại.');
        }

        throw error;
      }

      setFlash(req, 'success', `Đã thêm kho "${name}".`);
      res.redirect('/inventory?manageOptions=1');
    },
  );

  router.post(
    '/warehouses/:id',
    requireRoles(...INVENTORY_ROLES),
    (req, res) => {
      const warehouseId = parseRecordId(req.params.id);
      const name = readText(req.body.name, 'Tên kho', 100);
      const existingWarehouse = db
        .prepare('SELECT id FROM warehouses WHERE id = ?')
        .get(warehouseId);

      if (!existingWarehouse) {
        throw createHttpError(404, 'Không tìm thấy kho cần sửa.');
      }

      try {
        db.prepare('UPDATE warehouses SET name = ? WHERE id = ?').run(
          name,
          warehouseId,
        );
      } catch (error) {
        if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
          throw createHttpError(409, 'Tên kho này đã tồn tại.');
        }

        throw error;
      }

      setFlash(req, 'success', `Đã cập nhật tên kho thành "${name}".`);
      res.redirect('/inventory?manageOptions=1');
    },
  );

  router.post(
    '/warehouses/:id/delete',
    requireRoles(...INVENTORY_ROLES),
    (req, res) => {
      const warehouseId = parseRecordId(req.params.id);
      const deleteWarehouse = db.transaction(() => {
        const warehouse = db
          .prepare('SELECT id, name FROM warehouses WHERE id = ?')
          .get(warehouseId);

        if (!warehouse) {
          throw createHttpError(404, 'Không tìm thấy kho cần xóa.');
        }

        const warehouseCount = db
          .prepare('SELECT COUNT(*) AS count FROM warehouses')
          .get().count;
        if (warehouseCount <= 1) {
          throw createHttpError(409, 'Phải giữ lại ít nhất một kho.');
        }

        const usage = db
          .prepare(
            `SELECT
              (SELECT COUNT(*) FROM inventory_documents
               WHERE warehouse_id = ?) AS document_count,
              (SELECT COUNT(*) FROM inventory_transfers
               WHERE source_warehouse_id = ?
                  OR destination_warehouse_id = ?) AS transfer_count,
              (SELECT COUNT(*) FROM product_warehouse_stock
               WHERE warehouse_id = ? AND quantity > 0) AS stocked_product_count`,
          )
          .get(warehouseId, warehouseId, warehouseId, warehouseId);
        if (
          usage.document_count > 0 ||
          usage.transfer_count > 0 ||
          usage.stocked_product_count > 0
        ) {
          throw createHttpError(
            409,
            `Không thể xóa kho "${warehouse.name}" vì kho còn hàng tồn hoặc đã có chứng từ/lịch sử điều chuyển.`,
          );
        }

        db.prepare(
          'DELETE FROM product_warehouse_stock WHERE warehouse_id = ?',
        ).run(warehouseId);
        db.prepare('DELETE FROM warehouses WHERE id = ?').run(warehouseId);
        return warehouse.name;
      });

      const warehouseName = deleteWarehouse.immediate();
      setFlash(req, 'success', `Đã xóa kho "${warehouseName}".`);
      res.redirect('/inventory?manageOptions=1');
    },
  );

  router.post(
    '/options/:type',
    requireRoles(...INVENTORY_ROLES),
    (req, res) => {
      const optionType = Object.prototype.hasOwnProperty.call(
        OPTION_TYPES,
        req.params.type,
      )
        ? OPTION_TYPES[req.params.type]
        : null;

      if (!optionType) {
        throw createHttpError(404, 'Không tìm thấy loại lựa chọn.');
      }

      const name = readText(
        req.body.name,
        optionType.label,
        req.params.type === 'categories' ? 100 : 30,
      );

      try {
        db.prepare(`INSERT INTO ${optionType.table} (name) VALUES (?)`).run(name);
      } catch (error) {
        if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
          throw createHttpError(409, `${optionType.label} này đã tồn tại.`);
        }

        throw error;
      }

      setFlash(req, 'success', `Đã thêm ${optionType.label.toLowerCase()} "${name}".`);
      res.redirect('/inventory?manageOptions=1');
    },
  );

  router.post(
    '/options/:type/:id/delete',
    requireRoles(...INVENTORY_ROLES),
    (req, res) => {
      const optionType = Object.prototype.hasOwnProperty.call(
        OPTION_TYPES,
        req.params.type,
      )
        ? OPTION_TYPES[req.params.type]
        : null;

      if (!optionType) {
        throw createHttpError(404, 'Không tìm thấy loại lựa chọn.');
      }

      const optionId = parseRecordId(req.params.id);
      const option = db
        .prepare(`SELECT id, name FROM ${optionType.table} WHERE id = ?`)
        .get(optionId);

      if (!option) {
        throw createHttpError(404, `Không tìm thấy ${optionType.label.toLowerCase()}.`);
      }

      const optionCount = db
        .prepare(`SELECT COUNT(*) AS count FROM ${optionType.table}`)
        .get();

      if (optionCount.count === 1) {
        throw createHttpError(
          409,
          `Phải giữ lại ít nhất một ${optionType.label.toLowerCase()}.`,
        );
      }

      const usage = db
        .prepare(
          `SELECT COUNT(*) AS count FROM products
           WHERE ${optionType.productColumn} COLLATE NOCASE = ?`,
        )
        .get(option.name);

      if (usage.count > 0) {
        throw createHttpError(
          409,
          `Không thể xóa ${optionType.label.toLowerCase()} "${option.name}" vì đang được ${usage.count} hàng hóa sử dụng.`,
        );
      }

      db.prepare(`DELETE FROM ${optionType.table} WHERE id = ?`).run(optionId);
      setFlash(req, 'success', `Đã xóa ${optionType.label.toLowerCase()} "${option.name}".`);
      res.redirect('/inventory?manageOptions=1');
    },
  );

  router.post(
    '/products',
    requireRoles(...INVENTORY_ROLES),
    (req, res) => {
      const product = readProduct(req.body, db);
      const createProduct = db.transaction(() => {
        const categoryAbbreviation = getCategoryAbbreviation(product.category);
        const start = randomInt(0, 9000);
        const findSku = db.prepare('SELECT 1 FROM products WHERE sku = ?');
        const insertProduct = db.prepare(
          `INSERT INTO products
            (sku, name, category, unit, cost_price, sale_price,
             promotion_type, promotion_value, promotion_start_date,
             promotion_end_date)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );

        for (let offset = 0; offset < 9000; offset += 1) {
          const suffix = 1000 + ((start + offset) % 9000);
          const sku = `TRIA${categoryAbbreviation}${suffix}`;

          if (findSku.get(sku)) {
            continue;
          }

          insertProduct.run(
            sku,
            product.name,
            product.category,
            product.unit,
            product.costPrice,
            product.salePrice,
            product.promotionType,
            product.promotionValue,
            product.promotionStartDate,
            product.promotionEndDate,
          );

          const productId = Number(
            db.prepare('SELECT last_insert_rowid() AS id').get().id,
          );
          db.prepare(
            `INSERT INTO product_warehouse_stock (product_id, warehouse_id, quantity)
             SELECT ?, id, 0 FROM warehouses`,
          ).run(productId);

          return sku;
        }

        throw createHttpError(
          409,
          `Danh mục "${product.category}" đã hết mã hàng tự động.`,
        );
      });
      createProduct.immediate();

      setFlash(req, 'success', `Đã thêm hàng hóa ${product.name}.`);
      res.redirect('/inventory');
    },
  );

  router.post(
    '/products/:id',
    requireRoles(...INVENTORY_ROLES),
    (req, res) => {
      const productId = parseRecordId(req.params.id);
      const product = readProduct(req.body, db);

      const result = db
        .prepare(
          `UPDATE products
           SET name = ?, category = ?, unit = ?, cost_price = ?,
             sale_price = ?, promotion_type = ?, promotion_value = ?,
             promotion_start_date = ?, promotion_end_date = ?,
             updated_at = datetime('now')
           WHERE id = ?`,
        )
        .run(
          product.name,
          product.category,
          product.unit,
          product.costPrice,
          product.salePrice,
          product.promotionType,
          product.promotionValue,
          product.promotionStartDate,
          product.promotionEndDate,
          productId,
        );

      if (result.changes === 0) {
        throw createHttpError(404, 'Không tìm thấy hàng hóa.');
      }

      setFlash(req, 'success', `Đã cập nhật hàng hóa ${product.name}.`);
      res.redirect('/inventory');
    },
  );

  router.post(
    '/documents',
    requireRoles(...INVENTORY_DOCUMENT_ROLES),
    (req, res) => {
      if (req.currentUser.role === 'sale' && req.body.type !== 'SALE') {
        throw createHttpError(403, 'Sale chỉ được lập chứng từ bán hàng.');
      }
      const document = readDocument(req.body, db);
      const autoApproveSale =
        req.currentUser.role === 'accountant' && document.type === 'SALE';
      if (req.currentUser.role === 'sale' && document.customerId !== null) {
        const customer = db
          .prepare(
            `SELECT c.* FROM customers c
             WHERE c.id = ?`,
          )
          .get(document.customerId);
        const accessible =
          customer &&
          (customer.is_public === 1 ||
            customer.owner_id === req.currentUser.id ||
            db
              .prepare(
                'SELECT 1 FROM customer_shares WHERE customer_id = ? AND user_id = ?',
              )
              .get(document.customerId, req.currentUser.id));
        if (!accessible) {
          throw createHttpError(403, 'Bạn không có quyền bán cho khách hàng này.');
        }
      }
      const createDocument = db.transaction(() => {
        validateAvailableStock(db, document);

        const documentId = Number(
          db
            .prepare(
              `INSERT INTO inventory_documents
                (document_type, document_date, party_name, customer_id,
                 payment_status, deposit_amount, warehouse_id, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              document.type,
              document.date,
              document.partyName,
              document.customerId,
              document.paymentStatus,
              document.depositAmount,
              document.warehouseId,
              req.currentUser.id,
            ).lastInsertRowid,
        );
        const insertItem = db.prepare(
          `INSERT INTO inventory_document_items
            (document_id, product_id, product_name, sku, unit, quantity,
             unit_price, unit_cost, discount_per_unit)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        let totalAmount = 0;

        for (const item of document.items) {
          insertItem.run(
            documentId,
            item.product.id,
            item.product.name,
            item.product.sku,
            item.product.unit,
            item.quantity,
            item.unitPrice,
            item.unitCost,
            item.discountPerUnit,
          );
          totalAmount += Math.round(
            item.quantity * (item.unitPrice - item.discountPerUnit),
          );
        }

        if (!Number.isSafeInteger(totalAmount) || totalAmount < 1 || totalAmount > MAX_AMOUNT) {
          throw createHttpError(400, 'Tổng tiền chứng từ phải là số nguyên dương hợp lệ.');
        }
        if (document.depositAmount > totalAmount) {
          throw createHttpError(400, 'Số tiền đặt cọc không được lớn hơn tổng tiền đơn hàng.');
        }

        const enteredDescription =
          typeof req.body.description === 'string'
            ? req.body.description.trim()
            : '';
        if (enteredDescription.length > 2000) {
          throw createHttpError(400, 'Diễn giải tối đa 2.000 ký tự.');
        }
        const description =
          enteredDescription ||
          (`${document.type === 'PURCHASE' ? 'Nhập kho' : 'Bán hàng'} #${documentId}` +
            (document.partyName ? ` - ${document.partyName}` : ''));
        const transactionId = Number(
          db
            .prepare(
              `INSERT INTO transactions
                (type, amount, category, description, transaction_date,
                 payment_status, customer_id, approval_status, created_by, reviewed_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              document.type === 'PURCHASE' ? 'CHI' : 'THU',
              document.depositAmount || totalAmount,
              document.type === 'PURCHASE' ? 'Nhập hàng' : 'Bán hàng',
              description,
              document.date,
              document.depositAmount > 0
                ? 'Đã thanh toán'
                : document.paymentStatus,
              document.customerId,
              autoApproveSale ? 'APPROVED' : 'PENDING',
              req.currentUser.id,
              autoApproveSale ? req.currentUser.id : null,
            ).lastInsertRowid,
        );

        db.prepare(
          'UPDATE inventory_documents SET transaction_id = ? WHERE id = ?',
        ).run(transactionId, documentId);
        if (autoApproveSale) {
          applyInventoryDocumentApproval(db, transactionId, req.currentUser.id);
        }

        return documentId;
      });

      const documentId = createDocument();

      setFlash(
        req,
        'success',
        autoApproveSale
          ? `Đã tạo đơn bán #${documentId}; phiếu thu được tự động duyệt và tồn kho đã cập nhật.`
          : `Đã tạo chứng từ kho #${documentId} và phiếu thu chi chờ Quản lý duyệt.`,
      );
      res.redirect('/inventory');
    },
  );

  router.post(
    '/documents/:id',
    requireRoles(...INVENTORY_DOCUMENT_ROLES, 'cashier'),
    (req, res) => {
      const documentId = parseRecordId(req.params.id);
      const existingDocument = db
        .prepare(
          `SELECT d.*, t.approval_status AS transaction_approval_status
           FROM inventory_documents d
           JOIN transactions t ON t.id = d.transaction_id
           WHERE d.id = ?`,
        )
        .get(documentId);

      if (!existingDocument) {
        throw createHttpError(404, 'Không tìm thấy chứng từ cần chỉnh sửa.');
      }

      if (
        existingDocument.approval_status !== 'PENDING' ||
        existingDocument.transaction_approval_status !== 'PENDING'
      ) {
        throw createHttpError(409, 'Chỉ có thể sửa chứng từ đang chờ duyệt.');
      }

      if (
        !req.currentUser.isAdmin &&
        req.currentUser.role !== 'accountant' &&
        existingDocument.created_by !== req.currentUser.id
      ) {
        throw createHttpError(403, 'Bạn không có quyền sửa chứng từ này.');
      }

      if (req.currentUser.role === 'sale' && req.body.type !== 'SALE') {
        throw createHttpError(403, 'Sale chỉ được sửa chứng từ bán hàng.');
      }

      const document = readDocument(req.body, db);
      const autoApproveSale =
        req.currentUser.role === 'accountant' && document.type === 'SALE';
      if (document.type !== existingDocument.document_type) {
        throw createHttpError(400, 'Không thể đổi loại chứng từ khi chỉnh sửa.');
      }

      if (req.currentUser.role === 'sale' && document.customerId !== null) {
        const customer = db
          .prepare(
            `SELECT c.* FROM customers c
             WHERE c.id = ?`,
          )
          .get(document.customerId);
        const accessible =
          customer &&
          (customer.is_public === 1 ||
            customer.owner_id === req.currentUser.id ||
            db
              .prepare(
                'SELECT 1 FROM customer_shares WHERE customer_id = ? AND user_id = ?',
              )
              .get(document.customerId, req.currentUser.id));
        if (!accessible) {
          throw createHttpError(403, 'Bạn không có quyền bán cho khách hàng này.');
        }
      }

      const enteredDescription =
        typeof req.body.description === 'string'
          ? req.body.description.trim()
          : '';
      if (enteredDescription.length > 2000) {
        throw createHttpError(400, 'Diễn giải tối đa 2.000 ký tự.');
      }
      const description =
        enteredDescription ||
        (`${document.type === 'PURCHASE' ? 'Nhập kho' : 'Bán hàng'} #${documentId}` +
          (document.partyName ? ` - ${document.partyName}` : ''));
      let totalAmount = 0;
      for (const item of document.items) {
        totalAmount += Math.round(
          item.quantity * (item.unitPrice - item.discountPerUnit),
        );
      }

      if (
        !Number.isSafeInteger(totalAmount) ||
        totalAmount < 1 ||
        totalAmount > MAX_AMOUNT
      ) {
        throw createHttpError(
          400,
          'Tổng tiền chứng từ phải là số nguyên dương hợp lệ.',
        );
      }
      if (document.depositAmount > totalAmount) {
        throw createHttpError(400, 'Số tiền đặt cọc không được lớn hơn tổng tiền đơn hàng.');
      }

      const updateDocument = db.transaction(() => {
        validateAvailableStock(db, document, documentId);
        const documentResult = db
          .prepare(
            `UPDATE inventory_documents
             SET document_date = ?, party_name = ?, customer_id = ?,
               payment_status = ?, deposit_amount = ?, warehouse_id = ?,
               reviewed_by = NULL, rejection_reason = ''
             WHERE id = ? AND approval_status = 'PENDING'`,
          )
          .run(
            document.date,
            document.partyName,
            document.customerId,
            document.paymentStatus,
            document.depositAmount,
            document.warehouseId,
            documentId,
          );
        if (documentResult.changes === 0) {
          throw createHttpError(409, 'Chứng từ không còn ở trạng thái chờ duyệt.');
        }
        db.prepare(
          'DELETE FROM inventory_document_items WHERE document_id = ?',
        ).run(documentId);

        const insertItem = db.prepare(
          `INSERT INTO inventory_document_items
            (document_id, product_id, product_name, sku, unit, quantity,
             unit_price, unit_cost, discount_per_unit)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const item of document.items) {
          insertItem.run(
            documentId,
            item.product.id,
            item.product.name,
            item.product.sku,
            item.product.unit,
            item.quantity,
            item.unitPrice,
            item.unitCost,
            item.discountPerUnit,
          );
        }

        const result = db
          .prepare(
            `UPDATE transactions
             SET type = ?, amount = ?, category = ?, description = ?,
               transaction_date = ?, payment_status = ?, customer_id = ?,
               approval_status = ?, reviewed_by = ?,
               rejection_reason = ''
             WHERE id = ? AND approval_status = 'PENDING'`,
          )
          .run(
            document.type === 'PURCHASE' ? 'CHI' : 'THU',
            document.depositAmount || totalAmount,
            document.type === 'PURCHASE' ? 'Nhập hàng' : 'Bán hàng',
            description,
            document.date,
            document.depositAmount > 0
              ? 'Đã thanh toán'
              : document.paymentStatus,
            document.customerId,
            autoApproveSale ? 'APPROVED' : 'PENDING',
            autoApproveSale ? req.currentUser.id : null,
            existingDocument.transaction_id,
          );

        if (result.changes === 0) {
          throw createHttpError(409, 'Chứng từ không còn ở trạng thái chờ duyệt.');
        }
        if (autoApproveSale) {
          applyInventoryDocumentApproval(
            db,
            existingDocument.transaction_id,
            req.currentUser.id,
          );
        }
      });

      updateDocument();

      setFlash(
        req,
        'success',
        autoApproveSale
          ? 'Đã cập nhật đơn bán; phiếu thu được tự động duyệt và tồn kho đã cập nhật.'
          : 'Đã cập nhật chứng từ; phiếu vẫn chờ Quản lý duyệt.',
      );
      res.redirect('/transactions');
    },
  );

  router.post(
    '/transfers',
    requireRoles(...INVENTORY_ROLES),
    (req, res) => {
      const transfer = readTransfer(req.body, db);
      const createTransfer = db.transaction(() => {
        validateAvailableTransferStock(db, transfer);

        const transferId = Number(
          db
            .prepare(
              `INSERT INTO inventory_transfers
                (transfer_date, source_warehouse_id, destination_warehouse_id,
                 note, created_by, approval_status)
               VALUES (?, ?, ?, ?, ?, 'PENDING')`,
            )
            .run(
              transfer.date,
              transfer.sourceWarehouseId,
              transfer.destinationWarehouseId,
              transfer.note,
              req.currentUser.id,
            ).lastInsertRowid,
        );
        const insertItem = db.prepare(
          `INSERT INTO inventory_transfer_items
            (transfer_id, product_id, product_name, sku, unit, quantity)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const item of transfer.items) {
          insertItem.run(
            transferId,
            item.product.id,
            item.product.name,
            item.product.sku,
            item.product.unit,
            item.quantity,
          );
        }

        return transferId;
      });

      const transferId = createTransfer.immediate();
      setFlash(req, 'success', `Đã tạo phiếu điều chuyển #${transferId}, đang chờ duyệt.`);
      res.redirect('/inventory?tab=transfers');
    },
  );

  router.post(
    '/transfers/:id/receive',
    requireRoles(...INVENTORY_ROLES),
    (req, res) => {
      const transferId = parseRecordId(req.params.id);
      const createReceipt = db.transaction(() => {
        const transfer = db
          .prepare(
            `SELECT id, approval_status
             FROM inventory_transfers
             WHERE id = ?`,
          )
          .get(transferId);
        if (!transfer) {
          throw createHttpError(404, 'Không tìm thấy phiếu điều chuyển.');
        }
        if (transfer.approval_status !== 'PENDING') {
          throw createHttpError(409, 'Phiếu điều chuyển đã được hoàn tất.');
        }
        const existingReceipt = db
          .prepare(
            'SELECT id FROM inventory_transfer_receipts WHERE transfer_id = ?',
          )
          .get(transferId);
        if (existingReceipt) {
          throw createHttpError(409, 'Phiếu nhập nhận hàng đã được tạo.');
        }

        const itemCount = db
          .prepare(
            `SELECT COUNT(*) AS count FROM inventory_transfer_items
             WHERE transfer_id = ? AND product_id IS NOT NULL`,
          )
          .get(transferId).count;
        const totalItemCount = db
          .prepare(
            'SELECT COUNT(*) AS count FROM inventory_transfer_items WHERE transfer_id = ?',
          )
          .get(transferId).count;
        if (itemCount === 0 || itemCount !== totalItemCount) {
          throw createHttpError(
            409,
            'Phiếu điều chuyển không còn hàng hóa hợp lệ để nhận.',
          );
        }

        return Number(
          db
            .prepare(
              `INSERT INTO inventory_transfer_receipts
                (transfer_id, receipt_date, received_by)
               VALUES (?, ?, ?)`,
            )
            .run(
              transferId,
              new Date().toISOString().slice(0, 10),
              req.currentUser.id,
            ).lastInsertRowid,
        );
      });

      createReceipt.immediate();
      setFlash(
        req,
        'success',
        `Đã tạo phiếu nhập nhận hàng cho phiếu điều chuyển #${transferId}; đang chờ duyệt.`,
      );
      res.redirect('/inventory?tab=transfers');
    },
  );

  router.post(
    '/transfer-receipts/:id/approve',
    requireRoles('admin', 'manager'),
    (req, res) => {
      const receiptId = parseRecordId(req.params.id);
      const approveReceipt = db.transaction(() => {
        const receipt = db
          .prepare(
            `SELECT r.id, r.transfer_id, r.approval_status,
              t.source_warehouse_id, t.destination_warehouse_id,
              t.approval_status AS transfer_approval_status
             FROM inventory_transfer_receipts r
             JOIN inventory_transfers t ON t.id = r.transfer_id
             WHERE r.id = ?`,
          )
          .get(receiptId);
        if (!receipt) {
          throw createHttpError(404, 'Không tìm thấy phiếu nhập nhận hàng.');
        }
        if (
          receipt.approval_status !== 'PENDING' ||
          receipt.transfer_approval_status !== 'PENDING'
        ) {
          throw createHttpError(409, 'Phiếu nhập nhận hàng đã được xử lý.');
        }

        const items = db
          .prepare(
            `SELECT product_id, product_name, unit, quantity
             FROM inventory_transfer_items WHERE transfer_id = ?`,
          )
          .all(receipt.transfer_id);
        if (items.length === 0 || items.some((item) => item.product_id === null)) {
          throw createHttpError(
            409,
            'Phiếu điều chuyển không còn hàng hóa hợp lệ để duyệt.',
          );
        }

        validateAvailableTransferStock(
          db,
          {
            items: items.map((item) => ({
              product: {
                id: item.product_id,
                name: item.product_name,
                unit: item.unit,
              },
              quantity: item.quantity,
            })),
            sourceWarehouseId: receipt.source_warehouse_id,
          },
          receipt.transfer_id,
        );

        const decreaseSource = db.prepare(
          `UPDATE product_warehouse_stock
           SET quantity = ROUND(quantity - ?, 3)
           WHERE product_id = ? AND warehouse_id = ? AND quantity + 0.000001 >= ?`,
        );
        const increaseDestination = db.prepare(
          `INSERT INTO product_warehouse_stock (product_id, warehouse_id, quantity)
           VALUES (?, ?, ?)
           ON CONFLICT(product_id, warehouse_id)
           DO UPDATE SET quantity = ROUND(quantity + excluded.quantity, 3)`,
        );
        for (const item of items) {
          const result = decreaseSource.run(
            item.quantity,
            item.product_id,
            receipt.source_warehouse_id,
            item.quantity,
          );
          if (result.changes === 0) {
            throw createHttpError(
              409,
              'Tồn kho nguồn vừa thay đổi. Vui lòng kiểm tra tồn kho trước khi duyệt lại.',
            );
          }
          increaseDestination.run(
            item.product_id,
            receipt.destination_warehouse_id,
            item.quantity,
          );
        }

        db.prepare(
          `UPDATE inventory_transfers
           SET approval_status = 'APPROVED', reviewed_by = ?
           WHERE id = ? AND approval_status = 'PENDING'`,
        ).run(req.currentUser.id, receipt.transfer_id);
        const result = db
          .prepare(
            `UPDATE inventory_transfer_receipts
             SET approval_status = 'APPROVED', reviewed_by = ?
             WHERE id = ? AND approval_status = 'PENDING'`,
          )
          .run(req.currentUser.id, receiptId);
        if (result.changes === 0) {
          throw createHttpError(409, 'Phiếu nhập nhận hàng đã được duyệt trước đó.');
        }
      });

      approveReceipt.immediate();
      setFlash(
        req,
        'success',
        'Đã duyệt phiếu nhập nhận hàng và cập nhật tồn kho hai kho.',
      );
      res.redirect('/inventory?tab=transfers');
    },
  );

  return router;
};

const readProduct = (body, db) => {
  const name = readText(body.name, 'Tên hàng hóa', 160);
  const category = readText(body.category, 'Danh mục', 100);
  const unit = readText(body.unit, 'Đơn vị tính', 30);
  const costPrice = readInteger(body.costPrice, 'Giá vốn', 0);
  const salePrice = readInteger(body.salePrice, 'Giá bán', 1);
  const promotionType =
    body.promotionType === 'percent' || body.promotionType === 'fixed'
      ? body.promotionType
      : null;
  const promotionValue =
    promotionType === null
      ? 0
      : readInteger(body.promotionValue, 'Mức khuyến mại', 0);
  const promotionStartDate = readOptionalDate(body.promotionStartDate);
  const promotionEndDate = readOptionalDate(body.promotionEndDate);

  if (!name || !category || !unit) {
    throw createHttpError(400, 'Vui lòng nhập đầy đủ thông tin hàng hóa.');
  }

  if (
    !db.prepare('SELECT 1 FROM inventory_categories WHERE name = ?').get(category)
  ) {
    throw createHttpError(400, 'Danh mục được chọn không hợp lệ.');
  }

  if (!db.prepare('SELECT 1 FROM inventory_units WHERE name = ?').get(unit)) {
    throw createHttpError(400, 'Đơn vị tính được chọn không hợp lệ.');
  }

  if (
    promotionType === 'percent' &&
    (promotionValue < 1 || promotionValue > 100)
  ) {
    throw createHttpError(400, 'Khuyến mại phần trăm phải từ 1 đến 100%.');
  }

  if (promotionType === 'fixed' && promotionValue > salePrice) {
    throw createHttpError(400, 'Mức giảm giá không thể lớn hơn giá bán.');
  }

  if (
    promotionStartDate &&
    promotionEndDate &&
    promotionStartDate > promotionEndDate
  ) {
    throw createHttpError(400, 'Ngày bắt đầu khuyến mại không thể sau ngày kết thúc.');
  }

  return {
    category,
    costPrice,
    name,
    promotionEndDate,
    promotionStartDate,
    promotionType,
    promotionValue,
    salePrice,
    unit,
  };
};

const getCategoryAbbreviation = (category) => {
  const abbreviation = category
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join('')
    .toUpperCase();

  return abbreviation || 'DM';
};

const readDocument = (body, db) => {
  const type = body.type === 'PURCHASE' || body.type === 'SALE' ? body.type : '';
  const date = typeof body.date === 'string' ? body.date : '';
  let partyName =
    typeof body.partyName === 'string' ? body.partyName.trim().slice(0, 160) : '';
  const paymentStatusChoice =
    typeof body.paymentStatus === 'string' ? body.paymentStatus : '';
  const isDeposit = paymentStatusChoice === 'Đã đặt cọc';
  const paymentStatus = isDeposit ? 'Công nợ' : paymentStatusChoice;
  const depositAmount = isDeposit
    ? readFormattedInteger(body.depositAmount, 'Số tiền đặt cọc', 1)
    : 0;
  const customerIdText =
    typeof body.customerId === 'string' ? body.customerId.trim() : '';
  const customerId = customerIdText ? Number(customerIdText) : null;
  const warehouseIdText =
    typeof body.warehouseId === 'string' ? body.warehouseId.trim() : '';
  const warehouseId = Number(warehouseIdText);
  const productIds = toArray(body.productId);
  const quantities = toArray(body.quantity);
  const unitPrices = toArray(body.unitPrice);

  if (!type) {
    throw createHttpError(400, 'Loại chứng từ kho không hợp lệ.');
  }

  if (!isValidDate(date)) {
    throw createHttpError(400, 'Ngày chứng từ chưa đúng định dạng.');
  }

  if (
    !Number.isSafeInteger(warehouseId) ||
    warehouseId < 1 ||
    !db.prepare('SELECT 1 FROM warehouses WHERE id = ?').get(warehouseId)
  ) {
    throw createHttpError(400, 'Vui lòng chọn kho hợp lệ cho chứng từ.');
  }

  if (
    !PAYMENT_STATUSES.includes(paymentStatus) ||
    (isDeposit && type !== 'SALE')
  ) {
    throw createHttpError(400, 'Trạng thái thanh toán không hợp lệ.');
  }

  if (
    customerId !== null &&
    (!Number.isSafeInteger(customerId) ||
      customerId < 1 ||
      !db.prepare('SELECT 1 FROM customers WHERE id = ?').get(customerId))
  ) {
    throw createHttpError(400, 'Khách hàng được chọn không tồn tại.');
  }

  if (type === 'SALE' && customerId !== null && !partyName) {
    partyName = db
      .prepare('SELECT name FROM customers WHERE id = ?')
      .get(customerId).name;
  }

  if (productIds.length < 1 || productIds.length > 50 ||
      quantities.length !== productIds.length ||
      unitPrices.length !== productIds.length) {
    throw createHttpError(400, 'Chứng từ phải có từ 1 đến 50 dòng hàng hợp lệ.');
  }

  const seenProductIds = new Set();
  const items = productIds.map((idText, index) => {
    const productId = Number(idText);
    const quantity = Number(quantities[index]);
    const unitPriceInput = unitPrices[index];

    if (
      !Number.isSafeInteger(productId) ||
      productId < 1 ||
      seenProductIds.has(productId)
    ) {
      throw createHttpError(400, 'Mỗi hàng hóa chỉ được xuất hiện một lần trong chứng từ.');
    }

    seenProductIds.add(productId);

    if (
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      quantity > 1_000_000_000 ||
      !Number.isInteger(quantity * 1000)
    ) {
      throw createHttpError(400, 'Số lượng phải dương và tối đa 3 chữ số thập phân.');
    }

    const product = db
      .prepare(
        `SELECT id, sku, name, unit, cost_price, sale_price,
          promotion_type, promotion_value, promotion_start_date,
          promotion_end_date
         FROM products WHERE id = ? AND is_active = 1`,
      )
      .get(productId);

    if (!product) {
      throw createHttpError(400, 'Không tìm thấy hàng hóa đang hoạt động.');
    }

    if (type === 'PURCHASE') {
      const unitPrice = readFormattedInteger(unitPriceInput, 'Giá nhập', 0);

      return {
        discountPerUnit: 0,
        product,
        quantity,
        unitCost: unitPrice,
        unitPrice,
      };
    }

    const unitPrice = readFormattedInteger(unitPriceInput, 'Giá bán', 0);

    return {
      discountPerUnit: 0,
      product,
      quantity,
      unitCost: product.cost_price,
      unitPrice,
    };
  });

  return {
    customerId: type === 'SALE' ? customerId : null,
    date,
    depositAmount,
    items,
    partyName,
    paymentStatus,
    type,
    warehouseId,
  };
};

const readTransfer = (body, db) => {
  const date = typeof body.date === 'string' ? body.date : '';
  const sourceWarehouseId = Number(body.sourceWarehouseId);
  const destinationWarehouseId = Number(body.destinationWarehouseId);
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  const productIds = toArray(body.productId);
  const quantities = toArray(body.quantity);

  if (!isValidDate(date)) {
    throw createHttpError(400, 'Ngày điều chuyển chưa đúng định dạng.');
  }
  if (
    !Number.isSafeInteger(sourceWarehouseId) ||
    !Number.isSafeInteger(destinationWarehouseId) ||
    sourceWarehouseId < 1 ||
    destinationWarehouseId < 1 ||
    sourceWarehouseId === destinationWarehouseId ||
    !db.prepare('SELECT 1 FROM warehouses WHERE id = ?').get(sourceWarehouseId) ||
    !db.prepare('SELECT 1 FROM warehouses WHERE id = ?').get(destinationWarehouseId)
  ) {
    throw createHttpError(400, 'Kho nguồn và kho nhận phải hợp lệ và khác nhau.');
  }
  if (note.length > 500) {
    throw createHttpError(400, 'Ghi chú điều chuyển tối đa 500 ký tự.');
  }
  if (
    productIds.length < 1 ||
    productIds.length > 50 ||
    quantities.length !== productIds.length
  ) {
    throw createHttpError(400, 'Điều chuyển phải có từ 1 đến 50 dòng hàng hợp lệ.');
  }

  const seenProductIds = new Set();
  const items = productIds.map((idText, index) => {
    const productId = Number(idText);
    const quantity = Number(quantities[index]);
    if (
      !Number.isSafeInteger(productId) ||
      productId < 1 ||
      seenProductIds.has(productId)
    ) {
      throw createHttpError(400, 'Mỗi hàng hóa chỉ được chuyển một lần trong cùng phiếu.');
    }
    if (
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      quantity > 1_000_000_000 ||
      !Number.isInteger(quantity * 1000)
    ) {
      throw createHttpError(400, 'Số lượng chuyển phải dương và tối đa 3 chữ số thập phân.');
    }
    const product = db
      .prepare('SELECT id, sku, name, unit FROM products WHERE id = ? AND is_active = 1')
      .get(productId);
    if (!product) {
      throw createHttpError(400, 'Không tìm thấy hàng hóa đang hoạt động.');
    }
    seenProductIds.add(productId);
    return { product, quantity };
  });

  return {
    date,
    destinationWarehouseId,
    items,
    note,
    sourceWarehouseId,
  };
};

const validateAvailableStock = (db, document, excludedDocumentId = null) => {
  if (document.type !== 'SALE') {
    return;
  }

  const pendingSalesQuery = db.prepare(
    `SELECT i.product_id, SUM(i.quantity) AS quantity
     FROM inventory_document_items i
     JOIN inventory_documents d ON d.id = i.document_id
     WHERE d.document_type = 'SALE' AND d.approval_status = 'PENDING'
       AND d.warehouse_id = ?
       ${excludedDocumentId === null ? '' : 'AND d.id <> ?'}
     GROUP BY i.product_id`,
  );
  const pendingSales =
    excludedDocumentId === null
      ? pendingSalesQuery.all(document.warehouseId)
      : pendingSalesQuery.all(document.warehouseId, excludedDocumentId);
  const pendingTransfersQuery = db.prepare(
    `SELECT i.product_id, SUM(i.quantity) AS quantity
     FROM inventory_transfer_items i
     JOIN inventory_transfers t ON t.id = i.transfer_id
     WHERE t.approval_status = 'PENDING'
       AND t.source_warehouse_id = ?
     GROUP BY i.product_id`,
  );
  const pendingTransfers = pendingTransfersQuery.all(document.warehouseId);
  const pendingByProductId = new Map(
    pendingSales.map((item) => [item.product_id, item.quantity]),
  );
  const pendingTransfersByProductId = new Map(
    pendingTransfers.map((item) => [item.product_id, item.quantity]),
  );

  for (const item of document.items) {
    const stock = db
      .prepare(
        `SELECT quantity FROM product_warehouse_stock
         WHERE product_id = ? AND warehouse_id = ?`,
      )
      .get(item.product.id, document.warehouseId)?.quantity || 0;
    const available =
      stock -
      (pendingByProductId.get(item.product.id) || 0) -
      (pendingTransfersByProductId.get(item.product.id) || 0);

    if (available + 0.000001 < item.quantity) {
      throw createHttpError(
        409,
        `Không đủ tồn kho cho ${item.product.name}. Tồn khả dụng: ${formatQuantity(Math.max(0, available))} ${item.product.unit}.`,
      );
    }
  }
};

const validateAvailableTransferStock = (
  db,
  transfer,
  excludedTransferId = null,
) => {
  const pendingSales = db.prepare(
    `SELECT COALESCE(SUM(i.quantity), 0) AS quantity
     FROM inventory_document_items i
     JOIN inventory_documents d ON d.id = i.document_id
     WHERE d.document_type = 'SALE' AND d.approval_status = 'PENDING'
       AND d.warehouse_id = ? AND i.product_id = ?`,
  );
  const pendingTransfers = db.prepare(
    `SELECT COALESCE(SUM(i.quantity), 0) AS quantity
     FROM inventory_transfer_items i
     JOIN inventory_transfers t ON t.id = i.transfer_id
     WHERE t.approval_status = 'PENDING'
       AND t.source_warehouse_id = ? AND i.product_id = ?
       ${excludedTransferId === null ? '' : 'AND t.id <> ?'}`,
  );

  for (const item of transfer.items) {
    const stock =
      db
        .prepare(
          `SELECT quantity FROM product_warehouse_stock
           WHERE product_id = ? AND warehouse_id = ?`,
        )
        .get(item.product.id, transfer.sourceWarehouseId)?.quantity || 0;
    const reservedSales = pendingSales.get(
      transfer.sourceWarehouseId,
      item.product.id,
    ).quantity;
    const pendingTransferParameters = [
      transfer.sourceWarehouseId,
      item.product.id,
    ];
    if (excludedTransferId !== null) {
      pendingTransferParameters.push(excludedTransferId);
    }
    const reservedTransfers = pendingTransfers.get(
      ...pendingTransferParameters,
    ).quantity;
    const available = stock - reservedSales - reservedTransfers;

    if (available + 0.000001 < item.quantity) {
      throw createHttpError(
        409,
        `Không đủ tồn khả dụng tại kho nguồn cho ${item.product.name}. Còn ${formatQuantity(Math.max(0, available))} ${item.product.unit}.`,
      );
    }
  }
};

const readText = (value, label, maxLength) => {
  const text = typeof value === 'string' ? value.trim() : '';

  if (!text || text.length > maxLength) {
    throw createHttpError(400, `${label} là bắt buộc và tối đa ${maxLength} ký tự.`);
  }

  return text;
};

const readInteger = (value, label, minimum) => {
  const text = typeof value === 'string' ? value.trim() : '';
  const number = Number(text);

  if (
    !text ||
    !Number.isSafeInteger(number) ||
    number < minimum ||
    number > MAX_AMOUNT
  ) {
    throw createHttpError(400, `${label} phải là số nguyên hợp lệ.`);
  }

  return number;
};

const readFormattedInteger = (value, label, minimum) => {
  const text = typeof value === 'string' ? value.trim() : '';

  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(text)) {
    throw createHttpError(400, `${label} phải là số nguyên hợp lệ.`);
  }

  return readInteger(text.replace(/\./g, ''), label, minimum);
};

const readOptionalDate = (value) => {
  if (typeof value !== 'string' || value === '') {
    return null;
  }

  if (!isValidDate(value)) {
    throw createHttpError(400, 'Ngày khuyến mại chưa đúng định dạng.');
  }

  return value;
};

const toArray = (value) => (Array.isArray(value) ? value : [value]);

const formatQuantity = (quantity) =>
  new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 3 }).format(quantity);

const parseRecordId = (value) => {
  const id = Number.parseInt(value, 10);

  if (!Number.isSafeInteger(id) || id < 1) {
    throw createHttpError(404, 'Không tìm thấy hàng hóa hoặc chứng từ.');
  }

  return id;
};

const createHttpError = (status, message) =>
  Object.assign(new Error(message), { status });

module.exports = createInventoryRouter;
