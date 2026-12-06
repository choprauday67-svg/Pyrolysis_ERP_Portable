const Batch = require('../models/batchModel');
const { todayLocal, isValidDate } = require('../utils/dateRange');

// ── Batch rules (Phase 3 / C4) ───────────────────────────────────────────────
// Outputs used to be dropped on create and never validated. Now:
//  • input_tyres > 0; every output is a number ≥ 0 (oil and gas in litres,
//    carbon and steel in kg).
//  • A Completed batch must record oil, carbon and steel output (gas optional),
//    and at least one of them must be above zero — stock is computed from them.
//  • Status only moves forward: Planned → In-Progress → Completed. A Completed
//    batch can still be edited to backfill or correct its figures.
//  • Implausible figures produce warnings, not errors (oil is in litres, so a
//    strict mass balance would be wrong).
const STATUSES = ['Planned', 'In-Progress', 'Completed'];
const OUTPUT_FIELDS = ['oil_output', 'carbon_output', 'steel_output', 'gas_output'];
const REQUIRED_ON_COMPLETE = ['oil_output', 'carbon_output', 'steel_output'];
const LABELS = {
    input_tyres: 'Input tyres (kg)',
    oil_output: 'Oil output (L)',
    carbon_output: 'Carbon output (kg)',
    steel_output: 'Steel output (kg)',
    gas_output: 'Gas output (L)'
};

const nowStamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// Returns { value } for a valid number ≥ 0, { value: null } when absent, or { error }.
function readAmount(body, field) {
    if (!(field in body) || body[field] === null || body[field] === '') return { value: null, present: field in body };
    const n = typeof body[field] === 'number' ? body[field] : Number(String(body[field]).trim());
    if (!Number.isFinite(n) || n < 0) return { error: `${LABELS[field]} must be a number of 0 or more` };
    if (n > 9999999999) return { error: `${LABELS[field]} is too large` };
    return { value: n, present: true };
}

function checkCompleted(merged) {
    const missing = REQUIRED_ON_COMPLETE.filter((f) => merged[f] === null || merged[f] === undefined);
    if (missing.length) {
        return `A completed batch needs ${missing.map((f) => LABELS[f]).join(', ')}`;
    }
    if (OUTPUT_FIELDS.every((f) => !Number(merged[f] || 0))) {
        return 'A completed batch must record at least one output above zero';
    }
    return null;
}

function plausibilityWarnings(merged) {
    const warnings = [];
    const input = Number(merged.input_tyres || 0);
    if (!input) return warnings;
    const total = OUTPUT_FIELDS.reduce((s, f) => s + Number(merged[f] || 0), 0);
    if (total > input * 1.05) warnings.push(`Total outputs (${total}) exceed the tyre input (${input} kg). Please double-check the figures.`);
    const oil = Number(merged.oil_output || 0);
    if (oil > input * 0.65) warnings.push(`Oil yield of ${((oil / input) * 100).toFixed(1)}% is unusually high.`);
    if (merged.status === 'Completed' && oil > 0 && oil < input * 0.2) warnings.push(`Oil yield of ${((oil / input) * 100).toFixed(1)}% is unusually low.`);
    return warnings;
}

exports.getBatches = async (req, res) => {
    try {
        const batches = await Batch.getAll();
        res.status(200).json({ success: true, data: batches });
    } catch (error) {
        console.error('Get batches error:', error);
        res.status(500).json({ success: false, message: 'Unable to load batches' });
    }
};

exports.getBatch = async (req, res) => {
    try {
        const batch = await Batch.getById(req.params.id);
        if (!batch) return res.status(404).json({ success: false, message: 'Batch not found' });
        res.status(200).json({ success: true, data: batch });
    } catch (error) {
        console.error('Get batch error:', error);
        res.status(500).json({ success: false, message: 'Unable to load batch' });
    }
};

exports.createBatch = async (req, res) => {
    try {
        const body = req.body || {};
        const { batch_number, start_time } = body;
        const status = body.status || 'Planned';

        if (!STATUSES.includes(status)) {
            return res.status(400).json({ success: false, message: 'Invalid batch status' });
        }

        const input = readAmount(body, 'input_tyres');
        if (input.error || !input.value || input.value <= 0) {
            return res.status(400).json({ success: false, message: 'Invalid or missing Input Weight (Tyres)' });
        }

        const data = { input_tyres: input.value, status };
        for (const f of OUTPUT_FIELDS) {
            const r = readAmount(body, f);
            if (r.error) return res.status(400).json({ success: false, message: r.error });
            data[f] = r.value;
        }

        if (body.date !== undefined && body.date !== '' && !isValidDate(String(body.date))) {
            return res.status(400).json({ success: false, message: 'Date must be YYYY-MM-DD' });
        }

        if (status === 'Completed') {
            const err = checkCompleted(data);
            if (err) return res.status(400).json({ success: false, message: err });
        }

        const newId = await Batch.create({
            ...data,
            batch_number: batch_number || `BATCH-${Date.now()}`,
            start_time: start_time || (status !== 'Planned' ? nowStamp() : null),
            end_time: status === 'Completed' ? nowStamp() : null,
            date: body.date || todayLocal()
        });

        const newBatch = await Batch.getById(newId);
        res.status(201).json({ success: true, data: newBatch, warnings: plausibilityWarnings(newBatch) });
    } catch (error) {
        console.error('Create batch error:', error);
        res.status(500).json({ success: false, message: 'Unable to save batch' });
    }
};

exports.updateBatch = async (req, res) => {
    try {
        const existing = await Batch.getById(req.params.id);
        if (!existing) return res.status(404).json({ success: false, message: 'Batch not found' });

        const body = req.body || {};
        const data = {};

        if (body.status !== undefined) {
            if (!STATUSES.includes(body.status)) {
                return res.status(400).json({ success: false, message: 'Invalid batch status' });
            }
            const from = STATUSES.indexOf(existing.status);
            const to = STATUSES.indexOf(body.status);
            if (from >= 0 && to < from) {
                return res.status(409).json({
                    success: false,
                    message: `A batch cannot go back from ${existing.status} to ${body.status}`
                });
            }
            data.status = body.status;
        }

        if (body.input_tyres !== undefined) {
            const r = readAmount(body, 'input_tyres');
            if (r.error || !r.value || r.value <= 0) {
                return res.status(400).json({ success: false, message: 'Input tyres (kg) must be more than 0' });
            }
            data.input_tyres = r.value;
        }
        for (const f of OUTPUT_FIELDS) {
            if (body[f] === undefined) continue;
            const r = readAmount(body, f);
            if (r.error) return res.status(400).json({ success: false, message: r.error });
            data[f] = r.value;
        }
        if (body.batch_number !== undefined) data.batch_number = String(body.batch_number).trim() || existing.batch_number;
        if (body.date !== undefined) {
            if (!isValidDate(String(body.date))) {
                return res.status(400).json({ success: false, message: 'Date must be YYYY-MM-DD' });
            }
            data.date = body.date;
        }
        if (body.start_time !== undefined) data.start_time = body.start_time;
        if (body.end_time !== undefined) data.end_time = body.end_time;

        const merged = { ...existing, ...data };
        if (merged.status === 'Completed') {
            const err = checkCompleted(merged);
            if (err) return res.status(400).json({ success: false, message: err });
        }

        // Timestamps follow the status when the client does not send them.
        if (data.status === 'In-Progress' && !existing.start_time && data.start_time === undefined) {
            data.start_time = nowStamp();
        }
        if (data.status === 'Completed' && existing.status !== 'Completed' && data.end_time === undefined) {
            data.end_time = nowStamp();
            if (!existing.start_time && data.start_time === undefined) data.start_time = data.end_time;
        }

        if (Object.keys(data).length === 0) {
            return res.status(400).json({ success: false, message: 'Nothing to update' });
        }

        await Batch.update(req.params.id, data);
        const updatedBatch = await Batch.getById(req.params.id);
        res.status(200).json({ success: true, data: updatedBatch, warnings: plausibilityWarnings(updatedBatch) });
    } catch (error) {
        console.error('Update batch error:', error);
        res.status(500).json({ success: false, message: 'Unable to update batch' });
    }
};

exports.deleteBatch = async (req, res) => {
    try {
        const affectedRows = await Batch.delete(req.params.id);
        if (affectedRows === 0) return res.status(404).json({ success: false, message: 'Batch not found' });
        res.status(200).json({ success: true, message: 'Batch deleted' });
    } catch (error) {
        console.error('Delete batch error:', error);
        res.status(500).json({ success: false, message: 'Unable to delete batch' });
    }
};
