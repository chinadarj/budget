const mongoose = require('mongoose');

const highValueItemSchema = new mongoose.Schema({
    main_company: String,
    marketing_company: String,
    group: String,
    code: { type: String, required: true },
    product: { type: String, required: true },
    packing: String,
    pur_rate: Number,
    ptr: Number,
    mrp: Number,
    rack_no: String,
    stock: Number,
    tax: String,
    g_rack: String,
}, { collection: 'high_value_items' });

module.exports = mongoose.model('HighValueItem', highValueItemSchema);