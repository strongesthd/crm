const applyInventoryDocumentApproval = (db, transactionId, userId) => {
  const document = db
    .prepare(
      `SELECT id, document_type, warehouse_id
       FROM inventory_documents
       WHERE transaction_id = ? AND approval_status = 'PENDING'`,
    )
    .get(transactionId);

  if (!document) {
    return false;
  }

  const items = db
    .prepare(
      `SELECT id, product_id, quantity, unit_price
       FROM inventory_document_items
       WHERE document_id = ?`,
    )
    .all(document.id);

  if (document.document_type === 'SALE') {
    const productsById = new Map(
      items.map((item) => {
        const product = db
          .prepare(
            `SELECT p.stock_quantity, p.cost_price, s.quantity AS warehouse_quantity
             FROM products p
             LEFT JOIN product_warehouse_stock s
               ON s.product_id = p.id AND s.warehouse_id = ?
             WHERE p.id = ?`,
          )
          .get(document.warehouse_id, item.product_id);

        return [item.product_id, product];
      }),
    );
    const insufficientStock = items.find((item) => {
      const product = productsById.get(item.product_id);
      const reservedTransferQuantity = db
        .prepare(
          `SELECT COALESCE(SUM(i.quantity), 0) AS quantity
           FROM inventory_transfer_items i
           JOIN inventory_transfers t ON t.id = i.transfer_id
           WHERE t.approval_status = 'PENDING'
             AND t.source_warehouse_id = ? AND i.product_id = ?`,
        )
        .get(document.warehouse_id, item.product_id).quantity;

      return (
        !product ||
        product.warehouse_quantity - reservedTransferQuantity + 0.000001 <
          item.quantity
      );
    });

    if (insufficientStock) {
      throw createHttpError(
        409,
        'Không đủ tồn khả dụng để duyệt đơn hàng sau khi giữ hàng cho phiếu điều chuyển đang chờ duyệt.',
      );
    }

    const decreaseStock = db.prepare(
      `UPDATE products
       SET stock_quantity = (
           SELECT COALESCE(SUM(quantity), 0)
           FROM product_warehouse_stock WHERE product_id = ?
         ),
         updated_at = datetime('now')
       WHERE id = ?`,
    );
    const decreaseWarehouseStock = db.prepare(
      `UPDATE product_warehouse_stock
       SET quantity = ROUND(quantity - ?, 3)
       WHERE product_id = ? AND warehouse_id = ? AND quantity + 0.000001 >= ?`,
    );
    const snapshotCost = db.prepare(
      'UPDATE inventory_document_items SET unit_cost = ? WHERE id = ?',
    );

    for (const item of items) {
      const product = productsById.get(item.product_id);

      const result = decreaseWarehouseStock.run(
        item.quantity,
        item.product_id,
        document.warehouse_id,
        item.quantity,
      );
      if (result.changes === 0) {
        throw createHttpError(
          409,
          'Không đủ tồn kho tại kho đã chọn để duyệt đơn hàng. Hãy kiểm tra số lượng tồn trước khi duyệt.',
        );
      }
      decreaseStock.run(item.product_id, item.product_id);
      snapshotCost.run(product.cost_price, item.id);
    }
  } else {
    const increaseStock = db.prepare(
      `UPDATE products
       SET cost_price = CASE
           WHEN stock_quantity + ? = 0 THEN cost_price
           ELSE CAST(ROUND(
             (stock_quantity * cost_price + ? * ?) / (stock_quantity + ?)
           ) AS INTEGER)
         END,
         stock_quantity = (
           SELECT COALESCE(SUM(quantity), 0)
           FROM product_warehouse_stock WHERE product_id = ?
         ),
         updated_at = datetime('now')
       WHERE id = ?`,
    );
    const increaseWarehouseStock = db.prepare(
      `INSERT INTO product_warehouse_stock (product_id, warehouse_id, quantity)
       VALUES (?, ?, ?)
       ON CONFLICT(product_id, warehouse_id)
       DO UPDATE SET quantity = ROUND(quantity + excluded.quantity, 3)`,
    );

    for (const item of items) {
      increaseWarehouseStock.run(
        item.product_id,
        document.warehouse_id,
        item.quantity,
      );
      increaseStock.run(
        item.quantity,
        item.quantity,
        item.unit_price,
        item.quantity,
        item.product_id,
        item.product_id,
      );
    }
  }

  db.prepare(
    `UPDATE inventory_documents
     SET approval_status = 'APPROVED', reviewed_by = ?, rejection_reason = ''
     WHERE id = ?`,
  ).run(userId, document.id);

  return true;
};

const rejectInventoryDocument = (db, transactionId, userId, reason) => {
  db.prepare(
    `UPDATE inventory_documents
     SET approval_status = 'REJECTED', reviewed_by = ?, rejection_reason = ?
     WHERE transaction_id = ? AND approval_status = 'PENDING'`,
  ).run(userId, reason, transactionId);
};

const isInventoryTransaction = (db, transactionId) =>
  Boolean(
    db
      .prepare('SELECT 1 FROM inventory_documents WHERE transaction_id = ?')
      .get(transactionId),
  );

const createHttpError = (status, message) =>
  Object.assign(new Error(message), { status });

module.exports = {
  applyInventoryDocumentApproval,
  isInventoryTransaction,
  rejectInventoryDocument,
};
