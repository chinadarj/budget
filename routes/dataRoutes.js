const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const ExcelJS = require('exceljs');
const path = require('path');
const Branch = require('../models/branch');
const SalesReport = require('../models/salesReport'); // Corrected path
const WarehouseReport = require('../models/warehouseReport'); // Corrected path
const SalesOrderGeneration = require('../models/salesOrderGeneration');
const HighValueItem = require('../models/highValueItem');

const mongoose = require('mongoose');
const PriorityItems = require('../models/priorityItems');

const router = express.Router();
const upload = multer({ dest: '/tmp/uploads' });

const fs = require('fs');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');










const REGION = process.env.AWS_REGION || 'ap-south-1';
const BUCKET_NAME = process.env.AWS_BUCKET_NAME || 'budget-report-downloads';

const s3Client = new S3Client({
    region: REGION
});
// Get all branches for dropdown
router.get('/branches', async (req, res) => {
    try {
        const branches = await Branch.find().sort({ name: 1 });

        if (!branches || branches.length === 0) {
            console.log('No branches found in database');
            return res.status(404).json({ message: 'No branches found' });
        }

        res.json(branches);
    } catch (err) {
        console.error('Error in API:', err);
        res.status(500).json({ message: 'Server Error' });
    }
});

router.post('/upload/temp', upload.single('file'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ message: 'No file uploaded' });
    }
    res.status(200).json({ tempFilePath: req.file.path });
});

const highValueColumns = [
    ['main_company', 'maincompany'],
    ['marketing_company', 'marketingcompany'],
    ['group', 'group'],
    ['code', 'code'],
    ['product', 'product'],
    ['packing', 'packing'],
    ['pur_rate', 'purrate'],
    ['ptr', 'ptr'],
    ['mrp', 'mrp'],
    ['rack_no', 'rackno'],
    ['stock', 'stock'],
    ['tax', 'tax'],
    ['g_rack', 'grack'],
];

const normalizeExcelHeader = value => String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');

const readHighValueFile = tempFilePath => {
    if (typeof tempFilePath !== 'string' || !tempFilePath.trim()) {
        throw new Error('tempFilePath is required');
    }

    const uploadDirectory = path.resolve('/tmp/uploads');
    const filePath = path.resolve(tempFilePath);
    if (path.dirname(filePath) !== uploadDirectory || !fs.existsSync(filePath)) {
        throw new Error('Uploaded file was not found');
    }

    const workbook = XLSX.readFile(filePath);
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null });
    const headerRowIndex = rows.findIndex(row => {
        const headers = row.map(normalizeExcelHeader);
        return headers.includes('code') && headers.includes('product');
    });

    if (headerRowIndex < 0) {
        throw new Error('Could not find a header row containing Code and Product');
    }

    const headers = rows[headerRowIndex].map(normalizeExcelHeader);
    const items = rows.slice(headerRowIndex + 1).map(row => {
        const item = {};
        for (const [field, header] of highValueColumns) {
            const index = headers.indexOf(header);
            let value = index < 0 ? null : row[index];
            if (typeof value === 'string') value = value.replace(/\*/g, '').trim();
            if (['pur_rate', 'ptr', 'mrp', 'stock'].includes(field) && value !== null && value !== '') {
                const numericValue = typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''));
                value = Number.isFinite(numericValue) ? numericValue : null;
            }
            item[field] = value === '' ? null : value;
        }
        return item;
    }).filter(item => item.code && item.product);

    if (!items.length) {
        throw new Error('No product rows found beneath the Code and Product headers');
    }

    return items;
};

const readPriorityFile = tempFilePath => {
    if (typeof tempFilePath !== 'string' || !tempFilePath.trim()) {
        throw new Error('tempFilePath is required');
    }

    const uploadDirectory = path.resolve('/tmp/uploads');
    const filePath = path.resolve(tempFilePath);
    if (path.dirname(filePath) !== uploadDirectory || !fs.existsSync(filePath)) {
        throw new Error('Uploaded file was not found');
    }

    const workbook = XLSX.readFile(filePath);
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null });
    const headerRowIndex = rows.findIndex(row => row.map(normalizeExcelHeader).includes('product'));

    if (headerRowIndex < 0) {
        throw new Error('Could not find a Product header');
    }

    const headers = rows[headerRowIndex].map(normalizeExcelHeader);
    const productIndex = headers.indexOf('product');
    const codeIndex = headers.indexOf('code');
    const items = rows.slice(headerRowIndex + 1).map(row => {
        const name = String(row[productIndex] ?? '').trim();
        const code = codeIndex < 0 ? null : String(row[codeIndex] ?? '').trim() || null;
        return name ? { name, code } : null;
    }).filter(Boolean);

    if (!items.length) {
        throw new Error('No product names found beneath the Product header');
    }

    return items;
};

router.post('/preview/highvalue', (req, res) => {
    try {
        res.status(200).json(readHighValueFile(req.body.tempFilePath));
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

router.post('/upload/highvalue', async (req, res) => {
    try {
        const items = readHighValueFile(req.body.tempFilePath);
        await HighValueItem.deleteMany({});
        await HighValueItem.insertMany(items);
        res.status(200).json({ message: 'High value data uploaded successfully', count: items.length });
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

router.post('/preview/priority', (req, res) => {
    try {
        res.status(200).json(readPriorityFile(req.body.tempFilePath));
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

router.post('/upload/priority', async (req, res) => {
    try {
        const items = readPriorityFile(req.body.tempFilePath);
        await PriorityItems.deleteMany({});
        await PriorityItems.insertMany(items);
        res.status(200).json({ message: 'Priority data uploaded successfully', count: items.length });
    } catch (err) {
        res.status(400).json({ message: err.message });
    }
});

// Route to upload and process sales report
router.post('/upload/sales', upload.single('file'), async (req, res) => {
    try {
        console.log('Sales report upload route hit');
        if (!req.file) {
            console.error('No file uploaded');
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const filePath = req.file.path;
        console.log(`Uploaded file path: ${filePath}`);

        const workbook = XLSX.readFile(filePath);
        const sheetName = workbook.SheetNames[0];
        const sheet = workbook.Sheets[sheetName];
        const rawData = XLSX.utils.sheet_to_json(sheet, { header: 0, raw: true });
        const jsonData = rawData.slice(2);

        console.log('Parsed Excel data:', jsonData);

        for (const row of jsonData) {
            if (row['__EMPTY_1']) {
                const salesData = {
                    item_name: row['__EMPTY_1'],
                    packs: row['__EMPTY_2'] ?? 0,
                    qty: row['__EMPTY_3'] ?? 0,
                    stock: row['__EMPTY_4'] ?? 0,
                    bill_count: row['__EMPTY_5'] ?? 0,
                    code: row['__EMPTY'] ?? null, // Added code from the correct column

                };
                console.log("SALES DATA:", salesData);
                try {
                    await SalesReport.create(salesData);
                } catch (error) {
                    console.error("Error saving sales data:", error);
                    return res.status(500).json({ message: 'Error saving sales data', error: error.message });
                }
            }
        }
        res.status(200).json({ message: 'Sales report uploaded successfully' });
    } catch (err) {
        console.error('Error processing sales report:', err.message);
        res.status(500).json({ message: 'Error processing sales report', error: err.message });
    }
});

// Route to upload and process warehouse report
router.post('/upload/warehouse', upload.single('file'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'No file uploaded' });

        const filePath = req.file.path;

        const workbook = XLSX.readFile(filePath);
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const rawData = XLSX.utils.sheet_to_json(sheet, { header: 0, raw: true });
        const data = rawData.slice(2);

        // Parse and save data to warehouse_report collection
        const warehouseReports = data.map(row => {
            if (row['__EMPTY']) {
                return {
                    bill_no: row['__EMPTY'],
                    bill_date: row['__EMPTY_1'],
                    item_name: row['__EMPTY_2'],
                    packing: row['__EMPTY_3'],
                    quantity: row['__EMPTY_4'],
                    free_quantity: row['__EMPTY_5'],
                    amount: row['__EMPTY_6'],
                };
            }
        }).filter(Boolean);

        try {
            await WarehouseReport.insertMany(warehouseReports);
        } catch (error) {
            console.error("Error saving warehouse data:", error);
            return res.status(500).json({ message: 'Error saving warehouse data', error: error.message });
        }

        res.status(200).json({ message: 'Warehouse report uploaded and saved successfully' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Error processing warehouse report' });
    }
});



// Helper Functions

// Validates incoming request
const validateRequest = (branch_id, salesFilePath, warehouseFilePath) => {
    if (!branch_id || !salesFilePath || !warehouseFilePath) {
        throw new Error('Missing required fields');
    }

    if (!mongoose.Types.ObjectId.isValid(branch_id)) {
        throw new Error('Invalid branch ID');
    }
};

// Reads and parses an Excel file
const readExcelFile = (filePath, sheetIndex = 0, startRow = 0) => {
    const workbook = XLSX.readFile(filePath);
    const sheet = workbook.Sheets[workbook.SheetNames[sheetIndex]];
    return XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true }).slice(startRow);
};

// Creates a new Sales Order entry
const createSalesOrder = async (branch_id) => {
    return await SalesOrderGeneration.create({
        branch_id: new mongoose.Types.ObjectId(branch_id),
        created_at: new Date(),
        updated_at: new Date(),
        status: 1,
    });
};

// Processes sales data into the desired format
const processSalesReport = (salesData, headers, branch_id, salesOrderId) => {
    return salesData
        .filter(row => row[headers.indexOf('Product Name')]?.trim() !== '')
        .map(row => {
            const rowData = {};
            headers.forEach((header, index) => {
                rowData[header] = row[index] ?? null;
            });

            return {
                category: rowData['Category'] ?? 'Unknown',
                code: rowData['Code'] ?? 'Unknown',
                item_name: rowData['Product Name'],
                packs: rowData['Packs'] ?? 0,
                qty: rowData['SaleQty'] ?? 0,
                stock: rowData['CurrentStock'] ?? 0,
                bill_count: rowData['BillCount'] ?? 0,
                branch_id: new mongoose.Types.ObjectId(branch_id),
                sales_order_generation_id: salesOrderId,
            };
        });
};

// Processes warehouse data into the desired format
const processWarehouseReport = (warehouseData, branch_id, salesOrderId) => {

    const transformedWarehouseData = warehouseData.slice(1).map(row => ({
        '__EMPTY': row[1],          // BillNo
        '__EMPTY_1': row[2],        // Bill Date (Excel serial number)
        '__EMPTY_2': row[3],        // Product Name
        '__EMPTY_3': row[4],        // Packing
        '__EMPTY_4': row[5],        // Qty
        '__EMPTY_5': row[6],        // Free Qty
        '__EMPTY_6': row[7]         // Amount
    }));


    return transformedWarehouseData
        .map(row => {
            const billDate = new Date(row['__EMPTY_1']);
                return {
                    bill_no: row['__EMPTY'] || 'Unknown',
                    bill_date: billDate,
                    item_name: row['__EMPTY_2'] || 'Unknown Item',
                    packing: row['__EMPTY_3'] || 'N/A',
                    quantity: row['__EMPTY_4'] || 0,
                    free_quantity: row['__EMPTY_5'] || 0,
                    amount: row['__EMPTY_6'] || 0,
                    branch_id: new mongoose.Types.ObjectId(branch_id),
                    sales_order_generation_id: salesOrderId,
                };
            return null;
        })
        .filter(row => row);
};

const normalizeLookupValue = value => String(value ?? '').trim().toLowerCase();
const normalizeItemCode = value => {
    const normalizedCode = normalizeLookupValue(value);
    return /^\d+$/.test(normalizedCode)
        ? normalizedCode.replace(/^0+(?=\d)/, '')
        : normalizedCode;
};

// Calculates required stock
const calculateRequiredStock = (salesReports, warehouseReports, removedData, predicationParams, priorityItems, highValueItems) => {
    const { predicationGT60, predicationLT60, predicationLT6 } = predicationParams;
    const priorityNames = new Set(priorityItems.map(item => normalizeLookupValue(item.name)).filter(Boolean));
    const highValueCodes = new Set(highValueItems.map(item => normalizeLookupValue(item.code)).filter(Boolean));

    const outputData = [];
    for (const salesRow of salesReports) {
        const reasons = [];

        if(salesRow.item_name == "" || salesRow.item_name == null) continue;
        const isRemoved = removedData.some(([, removedCode]) =>
            normalizeItemCode(removedCode) === normalizeItemCode(salesRow.code)
        );

        const isPriority = priorityNames.has(normalizeLookupValue(salesRow.item_name));
        const isHighValue = highValueCodes.has(normalizeLookupValue(salesRow.code));

        const warehouseRow = warehouseReports.find(w => w.item_name === salesRow.item_name);
        const currentStock = salesRow.stock;
        const salesQty = salesRow.qty;
        const billCount = salesRow.bill_count;
        const packing = salesRow.packs;
        const warehouseQty = (warehouseRow?.quantity * packing || 0);
        const actualStock = currentStock + warehouseQty;
        let requiredStock = 0;
        const category = salesRow.category;
        let roundedToPacksLoose = 0;
        let wholesalePacks = 0;
        let actualPacksRequired = 0;
        let stockCoverageExceeded = false;
        let minimumStockRuleApplied = false;

        let salesQtyInPacks = salesQty / packing;
        const salesBand = salesQtyInPacks > 60 ? 'high-sales' : salesQtyInPacks > 6 ? 'medium-sales' : 'low-sales';
        let actualStockInPacks = actualStock / packing;
        let currentStockInPacks = currentStock / packing;
        let warehouseQtyInPacks = warehouseQty / packing;

        if (billCount > 1) {
            const stockPer = (actualStockInPacks / salesQtyInPacks) * 100;
            if (salesQtyInPacks > 60) {
                stockCoverageExceeded = stockPer > predicationGT60;
                requiredStock = stockCoverageExceeded ? 0 : (salesQtyInPacks * (18 / 61)) - actualStockInPacks;
            } else if (salesQtyInPacks > 6) {
                stockCoverageExceeded = stockPer > predicationLT60;
                requiredStock = stockCoverageExceeded ? 0 : (salesQtyInPacks * (38 / 61)) - actualStockInPacks;
            } else {
                stockCoverageExceeded = stockPer > predicationLT6;
                requiredStock = stockCoverageExceeded ? 0 : (salesQtyInPacks * (55 / 61)) - actualStockInPacks;
            }

            requiredStock = Math.max(0, requiredStock);
            minimumStockRuleApplied = packing > 1 && packing < 31 && requiredStock + currentStock < 4;
            requiredStock = minimumStockRuleApplied ? 5 - currentStock : requiredStock;

            const exactRequiredQty = requiredStock;

            if (category === 'GENERIC') {
                roundedToPacksLoose = Math.ceil(requiredStock );
            } else {
                roundedToPacksLoose = Math.floor(requiredStock);
            }
            actualPacksRequired = roundedToPacksLoose ;
            if (packing !== 1) {
                wholesalePacks = Math.ceil(actualPacksRequired / 10) * 10;
            } else {
                wholesalePacks = actualPacksRequired;
            }

            if (wholesalePacks === 0) {
                if (stockCoverageExceeded) {
                    reasons.push('Current stock coverage exceeds the threshold for this sales band');
                } else if (requiredStock <= 0) {
                    reasons.push('No additional stock is required after stock calculation');
                } else if (roundedToPacksLoose === 0) {
                    reasons.push('Required quantity is below one pack and was rounded down');
                } else {
                    reasons.push('Required quantity rounds to zero wholesale packs');
                }
            }
        } else {
            reasons.push('Bill count is 1 or less');
        }
        if (warehouseQty > 0) {
            const orderBeforeTransferOverride = wholesalePacks;
            wholesalePacks = 0;
            reasons.push(orderBeforeTransferOverride > 0
                ? 'Warehouse quantity exists; wholesale order quantity cancelled'
                : 'Warehouse quantity is included in available stock');
        }
            if (isRemoved) {
                wholesalePacks = 0;
                reasons.length = 0;
                reasons.push('Removed item');
            } else if (wholesalePacks > 0) {
                reasons.push(minimumStockRuleApplied
                ? 'Minimum stock rule applied: required stock increased to reach 5 units'
                : `Stock below target for the ${salesBand} sales band`);
            }

        if (salesRow.item_name !== "") {
            outputData.push({
                category,
                code: salesRow.code,
                productName: salesRow.item_name,
                packing,
                salesQtyInPacks,
                currentStockInPacks,
                billCount,
                'recent_transfer': warehouseQty,
                'actual_required': requiredStock,
                'rounded_to_packs': roundedToPacksLoose,
                'actual_pack_required': actualPacksRequired,
                'rounded_to_wholesales': wholesalePacks,
                'Reason': reasons.join(' | '),
                'Is High Value': isHighValue ? 'Yes' : 'No',
                'Is Priority': isPriority ? 'Yes' : 'No',
                'isPriority': isPriority
            });
        }
    }

    outputData.sort((a, b) => {
        const aGroup = a.isPriority && a.rounded_to_wholesales > 0 ? 0 : a.rounded_to_wholesales > 0 ? 1 : 2;
        const bGroup = b.isPriority && b.rounded_to_wholesales > 0 ? 0 : b.rounded_to_wholesales > 0 ? 1 : 2;

        return aGroup - bGroup ||
            b.actual_required - a.actual_required ||
            b.salesQtyInPacks - a.salesQtyInPacks;
    });

    const cleanedOutputData = outputData.map(({ isPriority, ...rest }) => rest);

    return cleanedOutputData;
};


// // Generates an Excel file from data
// const generateOutputFile = (data, sheetName = 'RequiredStock') => {
//     const outputSheet = XLSX.utils.json_to_sheet(data);
//     const outputWorkbook = XLSX.utils.book_new();
//     XLSX.utils.book_append_sheet(outputWorkbook, outputSheet, sheetName);
//     //const outputFilePath = `output/${sheetName}_${Date.now()}.xlsx`;
//     const outputFilePath = `/tmp/${sheetName}_${Date.now()}.xlsx`; 
//     XLSX.writeFile(outputWorkbook, outputFilePath);
//     return outputFilePath;
// };

const generateOutputFile = async (data, branchName, dateStr, sheetName = 'RequiredStock') => {
  const sanitizedBranch = branchName.replace(/\s+/g, '_'); // replace spaces with underscores
  const fileName = `PO_${sanitizedBranch}_${dateStr}.xlsx`;
  const filePath = `/tmp/${fileName}`;

    const outputWorkbook = new ExcelJS.Workbook();
    const outputSheet = outputWorkbook.addWorksheet(sheetName);
    if (data.length) {
        outputSheet.columns = Object.keys(data[0]).map(key => ({ header: key, key }));
        data.forEach(item => {
            const row = outputSheet.addRow(item);
            if (item['Is High Value'] === 'Yes') {
                row.eachCell(cell => {
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF0000' } };
                    cell.font = { ...cell.font, color: { argb: 'FFFFFFFF' } };
                });
            }
        });
    }
    await outputWorkbook.xlsx.writeFile(filePath);

  return { filePath, fileName }; // return both
};


// Main Route

router.post('/generate', async (req, res) => {
    try {
        const { branch_id, salesFilePath, warehouseFilePath, removedFilePath } = req.body;

        validateRequest(branch_id, salesFilePath, warehouseFilePath);
        
        const [priorityItems, highValueItems] = await Promise.all([
            PriorityItems.find({}),
            HighValueItem.find({}),
        ]);
        const removedData = readExcelFile(removedFilePath, 0, 0);

        const salesOrder = await createSalesOrder(branch_id);

        const salesData = readExcelFile(salesFilePath, 0, 2);
        const salesHeaders = salesData.shift();
        const salesReports = processSalesReport(salesData, salesHeaders, branch_id, salesOrder._id);
        await SalesReport.insertMany(salesReports);

        const warehouseData = readExcelFile(warehouseFilePath, 0, 6);
        const warehouseReports = processWarehouseReport(warehouseData, branch_id, salesOrder._id);
        await WarehouseReport.insertMany(warehouseReports);
        const predicationParams = {
            predicationGT60: (12 / 61) * 100,
            predicationLT60: (15 / 61) * 100,
            predicationLT6: (29.9 / 61) * 100,
        };

        const outputData = calculateRequiredStock(
            salesReports,
            warehouseReports,
            removedData,
            predicationParams,
            priorityItems,
            highValueItems
        );
        // const outputFilePath = generateOutputFile(outputData);

        // Generate Excel and upload to S3
        const branch = await Branch.findById(branch_id);
        const branchName = branch?.name || 'UnknownBranch';
        const dateStr = new Date().toISOString().slice(0, 10); // yyyy-mm-dd

        const { filePath, fileName } = await generateOutputFile(outputData, branchName, dateStr);

        const fileBuffer = fs.readFileSync(filePath);
        const s3Key = `outputs/${fileName}`;

        await s3Client.send(
        new PutObjectCommand({
            Bucket: BUCKET_NAME,
            Key: s3Key,
            Body: fileBuffer,
            ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        })
        );

        // Get signed URL
        const command = new GetObjectCommand({
        Bucket: BUCKET_NAME,
        Key: s3Key,
        });
        const signedUrl = await getSignedUrl(s3Client, command, { expiresIn: 3600 });

        console.log(`Successfully returning URL : ${signedUrl}`);

        res.status(200).json({
            message: 'Sales order generated successfully',
            downloadUrl: signedUrl,
            branch: branchName,
            date: dateStr,
            outputData
        });


        // res.status(200).json({
        //     message: 'Sales order generated successfully',
        //     outputFilePath,
        // });
    } catch (err) {
        console.error('Error during generation:', err);
        res.status(500).json({ message: 'Internal server error', error: err.message });
    }
});

module.exports = router;

