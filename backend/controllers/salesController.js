const Sales = require('../models/salesModel');

exports.getSales = async (req, res) => {
    try {
        const userRole = req.user ? req.user.role : null;
        const isProdEmp = userRole === 'Production Employee';
        let sales = await Sales.getAll();
        if (isProdEmp) {
            sales = sales.map(s => ({
                id: s.id,
                product_type: s.product_type,
                quantity: s.quantity,
                buyer: s.buyer,
                date: s.date,
                created_at: s.created_at
            }));
        }
        res.status(200).json({ success: true, data: sales });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.getSale = async (req, res) => {
    try {
        const userRole = req.user ? req.user.role : null;
        const isProdEmp = userRole === 'Production Employee';
        const sale = await Sales.getById(req.params.id);
        if (!sale) {
            return res.status(404).json({ success: false, message: 'Sale record not found' });
        }
        if (isProdEmp) {
            return res.status(200).json({
                success: true,
                data: {
                    id: sale.id,
                    product_type: sale.product_type,
                    quantity: sale.quantity,
                    buyer: sale.buyer,
                    date: sale.date,
                    created_at: sale.created_at
                }
            });
        }
        res.status(200).json({ success: true, data: sale });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.createSale = async (req, res) => {
    try {
        const userRole = req.user ? req.user.role : null;
        const isProdEmp = userRole === 'Production Employee';
        const { product_type, quantity, price_per_unit, buyer, date } = req.body;
        if (!product_type || !quantity || !buyer || !date) {
            return res.status(400).json({ success: false, message: 'Please provide required fields: product_type, quantity, buyer, date' });
        }
        if (!isProdEmp && (price_per_unit === undefined || price_per_unit === null)) {
            return res.status(400).json({ success: false, message: 'Please provide price_per_unit' });
        }
        
        const finalPrice = price_per_unit !== undefined && price_per_unit !== null ? Number(price_per_unit) : 0;
        const newId = await Sales.create({ product_type, quantity, price_per_unit: finalPrice, buyer, date });
        const newSale = await Sales.getById(newId);
        
        if (isProdEmp) {
            return res.status(201).json({
                success: true,
                data: {
                    id: newSale.id,
                    product_type: newSale.product_type,
                    quantity: newSale.quantity,
                    buyer: newSale.buyer,
                    date: newSale.date,
                    created_at: newSale.created_at
                }
            });
        }
        res.status(201).json({ success: true, data: newSale });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.updateSale = async (req, res) => {
    try {
        const userRole = req.user ? req.user.role : null;
        const isProdEmp = userRole === 'Production Employee';
        const existing = await Sales.getById(req.params.id);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Sale record not found' });
        }

        const payload = {
            product_type: req.body.product_type || existing.product_type,
            quantity: req.body.quantity !== undefined ? req.body.quantity : existing.quantity,
            price_per_unit: isProdEmp ? existing.price_per_unit : (req.body.price_per_unit !== undefined ? req.body.price_per_unit : existing.price_per_unit),
            buyer: req.body.buyer || existing.buyer,
            date: req.body.date || existing.date
        };

        const affectedRows = await Sales.update(req.params.id, payload);
        if (affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'Sale record not found' });
        }
        
        const updatedSale = await Sales.getById(req.params.id);
        if (isProdEmp) {
            return res.status(200).json({
                success: true,
                data: {
                    id: updatedSale.id,
                    product_type: updatedSale.product_type,
                    quantity: updatedSale.quantity,
                    buyer: updatedSale.buyer,
                    date: updatedSale.date,
                    created_at: updatedSale.created_at
                }
            });
        }
        res.status(200).json({ success: true, data: updatedSale });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

exports.deleteSale = async (req, res) => {
    try {
        const affectedRows = await Sales.delete(req.params.id);
        if (affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'Sale record not found' });
        }
        
        res.status(200).json({ success: true, message: 'Sale record removed' });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

