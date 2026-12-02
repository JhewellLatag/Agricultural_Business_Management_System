// WBS 2.1.1–2.1.4 — Inventory and Stock Movement
// Assigned Member(s): Miguel Justin Javier

const model = require('../models/inventoryModel');
const logActivity = require('../utils/activityLog');

// WBS 2.1.1 — Alternate selling unit configuration
async function configureUnit(conn, id, department, body) {
    if (
        department === 'babuyan' ||
        body.alternate_price == null ||
        body.alternate_price === ''
    ) return;

    const price = Number(body.alternate_price);
    const weight = Number(body.alternate_weight || 0);

    if (
        !Number.isFinite(price) ||
        !Number.isFinite(weight) ||
        price < 0 ||
        weight < 0 ||
        weight > 999999 ||
        price > 99999999
    ) {
        throw new Error('Invalid alternate price or weight.');
    }

    await conn.query(
        'UPDATE inventory_items SET alternate_price=?, alternate_weight=? WHERE id=?',
        [price, weight, id]
    );
}

// Babuyan categories
const BABUYAN_CATEGORIES = {
    feed: 'sack',
    medicine: 'bottle',
    vitamin: 'bottle'
};

// WBS 2.1.4 — Inventory list and low-stock monitoring
exports.list = async (req, res) => {
    const [rows] = await model.listDepartmentInventory([
        req.params.dept
    ]);

    // Hide purchase cost from staff
    if (req.user.role !== 'admin') {
        rows.forEach((r) => {
            delete r.cost_per_kg;
        });
    }

    res.json(rows);
};

// WBS 2.1.1 — Add stock and automatic purchase expenses
exports.addStock = async (req, res) => {

    const {
        department,
        name,
        category,
        recorded_at
    } = req.body;

    const quantity = Number(req.body.quantity);
    const cost = Number(req.body.cost_per_kg);

    const price =
        req.body.sell_price === '' ||
        req.body.sell_price == null
            ? null
            : Number(req.body.sell_price);

    // Validate stock information
    if (
        !['gulayan', 'prutasan', 'babuyan'].includes(department) ||
        !String(name || '').trim() ||
        !Number.isFinite(quantity) ||
        quantity <= 0 ||
        !Number.isFinite(cost) ||
        cost < 0 ||
        (price !== null &&
            (!Number.isFinite(price) || price < 0))
    ) {
        return res.status(400).json({
            message: 'Invalid stock quantity, cost or price.'
        });
    }

    // Determine product category
    const cat =
        department === 'gulayan'
            ? 'vegetable'
            : department === 'prutasan'
                ? 'fruit'
                : category;

    if (
        department === 'babuyan' &&
        !BABUYAN_CATEGORIES[cat]
    ) {
        return res.status(400).json({
            message: 'Invalid Babuyan category.'
        });
    }

    // Determine product unit
    const unit =
        department === 'babuyan'
            ? BABUYAN_CATEGORIES[cat]
            : 'kg';

    // Validate date and time
    const timestamp = recorded_at
        ? String(recorded_at).replace('T', ' ') +
          (String(recorded_at).length === 16 ? ':00' : '')
        : null;

    if (
        timestamp &&
        (
            !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(timestamp) ||
            Number.isNaN(
                Date.parse(timestamp.replace(' ', 'T'))
            )
        )
    ) {
        return res.status(400).json({
            message: 'Invalid date/time.'
        });
    }

    const conn = await model.getConnection();

    try {
        await conn.beginTransaction();

        // Check if product already exists
        const [[found]] =
            await model.lockInventoryItemByName(
                conn,
                [department, name.trim()]
            );

        let itemId;

        if (found) {

            itemId = found.id;

            // Update existing stock
            await model.addInventoryStock(
                conn,
                [quantity, cost, price, itemId]
            );

        } else {

            // Create new inventory item
            const [r] = await model.createInventoryItem(
                conn,
                [
                    department,
                    cat,
                    name.trim(),
                    unit,
                    quantity,
                    cost,
                    Number(req.body.low_threshold ?? 10),
                    price || 0
                ]
            );

            itemId = r.insertId;
        }

        // Automatically record incoming stock
        await model.recordIncomingStock(
            conn,
            [itemId, quantity, cost, timestamp]
        );

        // Automatically calculate purchase expense
        const amount =
            Math.round(quantity * cost * 100) / 100;

        if (amount > 0) {

            const expCat =
                department === 'babuyan'
                    ? cat === 'feed'
                        ? 'feed'
                        : 'veterinary care'
                    : 'sourcing';

            await model.createStockPurchaseExpense(
                conn,
                [
                    department,
                    expCat,
                    amount,
                    `Stock in: ${name.trim()} (${quantity} ${unit})`,
                    timestamp
                ]
            );
        }

        await conn.commit();

        // Record activity
        await logActivity(
            req.user,
            department,
            `Added ${quantity} ${unit} of ${name.trim()}`
        );

        res.json({
            message: 'Stock and purchase expense saved together.'
        });

    } catch (e) {

        await conn.rollback();

        res.status(400).json({
            message: e.message
        });

    } finally {

        conn.release();

    }
};

// WBS 2.1.1–2.1.2 — Update inventory information
exports.update = async (req, res) => {

    const {
        name,
        low_threshold,
        sell_price,
        cost_per_kg
    } = req.body;

    const conn = await model.getConnection();

    try {
        await conn.beginTransaction();

        // Find inventory item
        const [[item]] =
            await model.lockInventoryItemForUpdate(
                conn,
                [req.params.id]
            );

        if (!item) {

            await conn.rollback();

            return res.status(404).json({
                message: 'Item not found.'
            });
        }

        const quantity =
            req.body.quantity == null
                ? Number(item.quantity)
                : Number(req.body.quantity);

        const cost =
            cost_per_kg == null
                ? Number(item.cost_per_kg)
                : Number(cost_per_kg);

        const price =
            sell_price == null || sell_price === ''
                ? Number(item.sell_price)
                : Number(sell_price);

        // Validate updated information
        if (
            !String(name || '').trim() ||
            ![quantity, cost, price].every(Number.isFinite) ||
            [quantity, cost, price].some(v => v < 0)
        ) {
            throw new Error('Invalid item details.');
        }

        await configureUnit(
            conn,
            item.id,
            item.department,
            req.body
        );

        // Update piece configuration
        if (
            item.department === 'gulayan' &&
            req.body.piece_price != null
        ) {

            const pp = Number(req.body.piece_price);
            const pw = Number(req.body.piece_weight || 0);

            if (
                !Number.isFinite(pp) ||
                !Number.isFinite(pw) ||
                pp < 0 ||
                pw < 0 ||
                pp > 99999999 ||
                pw > 999999
            ) {
                throw new Error(
                    'Invalid piece price or weight.'
                );
            }

            await conn.query(
                'UPDATE inventory_items SET piece_price=?, piece_weight=? WHERE id=?',
                [pp, pw, item.id]
            );
        }

        // Calculate stock difference
        const diff = quantity - Number(item.quantity);

        // Update inventory information
        await model.updateInventoryItem(
            conn,
            [
                name.trim(),
                quantity,
                cost,
                Number(low_threshold) || 0,
                price,
                item.id
            ]
        );

        // Automatically record inventory adjustment
        if (Math.abs(diff) > 0.00001) {

            await model.recordStockAdjustment(
                conn,
                [
                    item.id,
                    diff > 0 ? 'in' : 'out',
                    Math.abs(diff),
                    'Inventory adjustment (not purchase/sale)',
                    cost
                ]
            );
        }

        await conn.commit();

        // Record activity
        await logActivity(
            req.user,
            item.department,
            `Updated ${item.name} (adjustment ${diff})`
        );

        res.json({
            message: 'Item updated; quantity adjustment logged separately.'
        });

    } catch (e) {

        await conn.rollback();

        res.status(400).json({
            message: e.message
        });

    } finally {

        conn.release();

    }
};

// WBS 2.1.1 — Archive inventory item
exports.remove = async (req, res) => {

    const [result] = await model.archiveInventoryItem([
        req.params.id
    ]);

    if (!result.affectedRows) {

        return res.status(404).json({
            message: 'Active item not found.'
        });
    }

    // Keep transaction and audit history
    await logActivity(
        req.user,
        null,
        `Archived inventory item #${req.params.id} (history retained)`
    );

    res.json({
        message: 'Item archived. Its transaction and audit history is retained.'
    });
};

// WBS 2.1.2 — Spoilage and automatic stock deduction
exports.addSpoilage = async (req, res) => {

    const { item_id, note } = req.body;

    const quantity = Number(req.body.quantity);

    // Validate spoilage quantity
    if (!Number.isFinite(quantity) || quantity <= 0) {

        return res.status(400).json({
            message: 'Invalid spoilage quantity.'
        });
    }

    const conn = await model.getConnection();

    try {
        await conn.beginTransaction();

        // Check available inventory
        const [[item]] =
            await model.lockInventoryItemForSpoilage(
                conn,
                [item_id]
            );

        if (
            !item ||
            item.department === 'babuyan' ||
            quantity > Number(item.quantity)
        ) {
            throw new Error(
                'Invalid item or insufficient stock.'
            );
        }

        // Automatically deduct spoiled stock
        await model.deductSpoiledStock(
            conn,
            [quantity, item_id]
        );

        // Save spoilage record
        await model.recordSpoilage(
            conn,
            [
                item_id,
                quantity,
                note || '',
                item.cost_per_kg
            ]
        );

        await conn.commit();

        // Record activity
        await logActivity(
            req.user,
            item.department,
            `Spoilage: ${quantity} of ${item.name}`
        );

        res.json({
            message: 'Spoilage recorded.'
        });

    } catch (err) {

        await conn.rollback();

        res.status(400).json({
            message: err.message
        });

    } finally {

        conn.release();

    }
};

// WBS 2.1.3 — Daily Stock Movement and End-of-Day Stock
exports.movements = async (req, res) => {

    const date = String(
        req.query.date ||
        new Date().toISOString().slice(0, 10)
    );

    // Validate selected date
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {

        return res.status(400).json({
            message: 'Invalid date.'
        });
    }

    const dept = req.params.dept;

    // Get Daily Stock Movement records
    const [rows] =
        await model.listDailyStockMovements([
            dept,
            date
        ]);

    // Automatically calculate and save End-of-Day Stock
    // Gulayan and Prutasan use the new end_of_day_stocks table
    const closing =
        ['gulayan', 'prutasan'].includes(dept)

            ? await model.syncDailyStockSummary(
                dept,
                date
            )

            : (
                await model.getDailyStockSummary([
                    date,
                    date,
                    date,
                    date,
                    date,
                    dept
                ])
            )[0];

    // Return Daily Stock Movement and End-of-Day Stock
    res.json({
        rows,
        closing
    });
};