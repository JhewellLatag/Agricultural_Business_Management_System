// WBS 2.1.1–2.1.4 — Inventory and Stock Movement
// Assigned Member(s): Miguel Justin Javier

const db = require('../config/db');

// Get all products per department
async function listDepartmentInventory(values) {
    return await db.query(`
        SELECT i.*,
            (i.quantity <= i.low_threshold) AS is_low,
            COALESCE((
                SELECT SUM(quantity)
                FROM stock_movements
                WHERE item_id = i.id
                AND type = 'spoilage'
            ), 0) AS spoiled
        FROM inventory_items i
        WHERE department = ?
        AND is_archived = 0
        ORDER BY name
    `, values);
}

// Check existing inventory product
async function lockInventoryItemByName(conn, values) {
    return await conn.query(`
        SELECT id
        FROM inventory_items
        WHERE department = ?
        AND name = ?
        AND is_archived = 0
        FOR UPDATE
    `, values);
}

// Add stock to existing product
async function addInventoryStock(conn, values) {
    return await conn.query(`
        UPDATE inventory_items
        SET quantity = quantity + ?,
            cost_per_kg = ?,
            sell_price = COALESCE(?, sell_price)
        WHERE id = ?
    `, values);
}

// Create new inventory product
async function createInventoryItem(conn, values) {
    return await conn.query(`
        INSERT INTO inventory_items (
            department,
            category,
            name,
            unit,
            quantity,
            cost_per_kg,
            low_threshold,
            sell_price
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, values);
}

// Automatically record incoming stock
async function recordIncomingStock(conn, values) {
    return await conn.query(`
        INSERT INTO stock_movements (
            item_id,
            type,
            quantity,
            note,
            unit_cost,
            created_at
        )
        VALUES (
            ?,
            'in',
            ?,
            'Stock in',
            ?,
            COALESCE(?, NOW())
        )
    `, values);
}

// Automatically record stock purchase expense
async function createStockPurchaseExpense(conn, values) {
    return await conn.query(`
        INSERT INTO expenses (
            department,
            category,
            amount,
            note,
            spent_at
        )
        VALUES (
            ?, ?, ?, ?,
            COALESCE(DATE(?), CURDATE())
        )
    `, values);
}

// Get inventory product before updating
async function lockInventoryItemForUpdate(conn, values) {
    return await conn.query(`
        SELECT *
        FROM inventory_items
        WHERE id = ?
        AND is_archived = 0
        FOR UPDATE
    `, values);
}

// Update inventory product information
async function updateInventoryItem(conn, values) {
    return await conn.query(`
        UPDATE inventory_items
        SET name = ?,
            quantity = ?,
            cost_per_kg = ?,
            low_threshold = ?,
            sell_price = ?
        WHERE id = ?
    `, values);
}

// Record inventory stock adjustment
async function recordStockAdjustment(conn, values) {
    return await conn.query(`
        INSERT INTO stock_movements (
            item_id,
            type,
            quantity,
            note,
            unit_cost
        )
        VALUES (?, ?, ?, ?, ?)
    `, values);
}

// Archive product instead of permanently deleting
async function archiveInventoryItem(values) {
    return await db.query(`
        UPDATE inventory_items
        SET is_archived = 1
        WHERE id = ?
        AND is_archived = 0
    `, values);
}

// Get inventory product before recording spoilage
async function lockInventoryItemForSpoilage(conn, values) {
    return await conn.query(`
        SELECT *
        FROM inventory_items
        WHERE id = ?
        AND is_archived = 0
        FOR UPDATE
    `, values);
}

// Automatically deduct spoiled stock
async function deductSpoiledStock(conn, values) {
    return await conn.query(`
        UPDATE inventory_items
        SET quantity = quantity - ?
        WHERE id = ?
    `, values);
}

// Record spoiled products
async function recordSpoilage(conn, values) {
    return await conn.query(`
        INSERT INTO stock_movements (
            item_id,
            type,
            quantity,
            note,
            unit_cost
        )
        VALUES (?, 'spoilage', ?, ?, ?)
    `, values);
}

// WBS 2.1.3 — Daily Stock Movement
// Get all stock movements based on selected date
async function listDailyStockMovements(values) {
    return await db.query(`
        SELECT
            m.*,
            i.name,
            i.unit
        FROM stock_movements m
        JOIN inventory_items i
            ON i.id = m.item_id
        WHERE i.department = ?
        AND DATE(m.created_at) = ?
        ORDER BY m.created_at DESC, m.id DESC
    `, values);
}

// Calculate daily stock summary
async function getDailyStockSummary(values) {
    return await db.query(`
        SELECT
            i.id,
            i.name,
            i.unit,

            COALESCE(SUM(
                CASE
                    WHEN DATE(m.created_at) < ?
                    THEN CASE
                        WHEN m.type = 'in'
                        THEN m.quantity
                        ELSE -m.quantity
                    END
                    ELSE 0
                END
            ), 0) AS opening,

            COALESCE(SUM(
                CASE
                    WHEN DATE(m.created_at) = ?
                    AND m.type = 'in'
                    THEN m.quantity
                    ELSE 0
                END
            ), 0) AS stock_in,

            COALESCE(SUM(
                CASE
                    WHEN DATE(m.created_at) = ?
                    AND m.type = 'out'
                    THEN m.quantity
                    ELSE 0
                END
            ), 0) AS stock_out,

            COALESCE(SUM(
                CASE
                    WHEN DATE(m.created_at) = ?
                    AND m.type = 'spoilage'
                    THEN m.quantity
                    ELSE 0
                END
            ), 0) AS spoilage,

            COALESCE(SUM(
                CASE
                    WHEN DATE(m.created_at) <= ?
                    THEN CASE
                        WHEN m.type = 'in'
                        THEN m.quantity
                        ELSE -m.quantity
                    END
                    ELSE 0
                END
            ), 0) AS closing

        FROM inventory_items i

        LEFT JOIN stock_movements m
            ON m.item_id = i.id

        WHERE i.department = ?

        GROUP BY i.id, i.name, i.unit

        ORDER BY i.name
    `, values);
}

// WBS 2.1.3 — End-of-Day Stock
// Automatically calculate and save daily stock balances
// Applicable to Gulayan and Prutasan
async function syncDailyStockSummary(dept, date) {

    const conn = await db.getConnection();

    try {

        await conn.beginTransaction();

        // Save daily stock summary to its own table
        await conn.query(`
            INSERT INTO end_of_day_stocks (
                item_id,
                department,
                stock_date,
                opening_stock,
                stock_in,
                stock_out,
                spoilage
            )

            SELECT
                i.id,
                i.department,
                ?,

                COALESCE(SUM(
                    CASE
                        WHEN m.created_at < ?
                        THEN CASE
                            WHEN m.type = 'in'
                            THEN m.quantity
                            ELSE -m.quantity
                        END
                        ELSE 0
                    END
                ), 0),

                SUM(
                    CASE
                        WHEN DATE(m.created_at) = ?
                        AND m.type = 'in'
                        THEN m.quantity
                        ELSE 0
                    END
                ),

                SUM(
                    CASE
                        WHEN DATE(m.created_at) = ?
                        AND m.type = 'out'
                        THEN m.quantity
                        ELSE 0
                    END
                ),

                SUM(
                    CASE
                        WHEN DATE(m.created_at) = ?
                        AND m.type = 'spoilage'
                        THEN m.quantity
                        ELSE 0
                    END
                )

            FROM inventory_items i

            JOIN stock_movements m
                ON m.item_id = i.id

            WHERE i.department = ?

            AND m.created_at <
                DATE_ADD(?, INTERVAL 1 DAY)

            GROUP BY i.id, i.department

            HAVING SUM(
                CASE
                    WHEN DATE(m.created_at) = ?
                    THEN 1
                    ELSE 0
                END
            ) > 0

            ON DUPLICATE KEY UPDATE
                opening_stock = VALUES(opening_stock),
                stock_in = VALUES(stock_in),
                stock_out = VALUES(stock_out),
                spoilage = VALUES(spoilage)

        `, [
            date,
            date,
            date,
            date,
            date,
            dept,
            date,
            date
        ]);

        // Get saved End-of-Day Stock records
        const [rows] = await conn.query(`
            SELECT
                e.item_id AS id,
                i.name,
                i.unit,
                e.opening_stock AS opening,
                e.stock_in,
                e.stock_out,
                e.spoilage,
                e.closing_stock AS closing

            FROM end_of_day_stocks e

            JOIN inventory_items i
                ON i.id = e.item_id

            WHERE e.department = ?
            AND e.stock_date = ?

            ORDER BY i.name

        `, [dept, date]);

        await conn.commit();

        return rows;

    } catch (err) {

        await conn.rollback();

        throw err;

    } finally {

        conn.release();

    }
}

// Get database connection
async function getConnection() {
    return await db.getConnection();
}

// Export all inventory functions
module.exports = {

    listDepartmentInventory,

    lockInventoryItemByName,

    addInventoryStock,

    createInventoryItem,

    recordIncomingStock,

    createStockPurchaseExpense,

    lockInventoryItemForUpdate,

    updateInventoryItem,

    recordStockAdjustment,

    archiveInventoryItem,

    lockInventoryItemForSpoilage,

    deductSpoiledStock,

    recordSpoilage,

    listDailyStockMovements,

    getDailyStockSummary,

    syncDailyStockSummary,

    getConnection

};