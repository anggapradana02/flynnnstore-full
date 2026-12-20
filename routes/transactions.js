const express = require('express');
const mongoose = require('mongoose');
const crypto = require('crypto');
const axios = require('axios');
const midtransClient = require('midtrans-client');
const router = express.Router();
const Transaction = require('../models/Transaction');

const getMidtransServerKey = () => String(process.env.MIDTRANS_SERVER_KEY || '').trim();
const isMidtransProduction = () => String(process.env.MIDTRANS_IS_PRODUCTION || '').trim() === 'true';

const getMidtransStatusUrl = (orderId) => {
    const host = isMidtransProduction()
        ? 'https://api.midtrans.com'
        : 'https://api.sandbox.midtrans.com';
    return `${host}/v2/${encodeURIComponent(orderId)}/status`;
};

const updateTransactionStatus = async (tx, transactionStatus, fraudStatus) => {
    if ((transactionStatus === 'capture' && fraudStatus !== 'challenge') || transactionStatus === 'settlement') {
        tx.status = 'Success';
    } else if (['cancel', 'deny', 'expire'].includes(transactionStatus)) {
        tx.status = 'Canceled';
    } else {
        return tx;
    }

    await tx.save();
    return tx;
};

const getSnapClient = () => {
    return new midtransClient.Snap({
        isProduction: isMidtransProduction(),
        serverKey: getMidtransServerKey()
    });
};

/**
 * @swagger
 * /api/transactions:
 *   post:
 *     summary: Membuat transaksi dan sesi pembayaran
 *     tags: [Transactions]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [game, userIdGame, nominal, harga, metodePembayaran]
 *             properties:
 *               game: { type: string, example: Mobile Legends }
 *               userIdGame: { type: string, example: "12345678" }
 *               zoneId: { type: string, example: "1234" }
 *               nominal: { type: string, example: "86 Diamonds" }
 *               harga: { type: number, example: 20000 }
 *               metodePembayaran: { type: string, example: QRIS }
 *               userId: { type: string, example: customer }
 *               whatsapp: { type: string, example: "081234567890" }
 *     responses:
 *       201:
 *         description: Transaksi berhasil dibuat.
 *       400:
 *         description: Data transaksi tidak valid.
 */
router.post('/', async (req, res) => {
    try {
        const { game, userIdGame, zoneId, nominal, harga, metodePembayaran, status, userId, whatsapp } = req.body;

        if (!game || !userIdGame || !nominal || harga === undefined || !metodePembayaran) {
            return res.status(400).json({
                success: false,
                message: 'Validasi Gagal: Semua field transaksi wajib diisi secara lengkap!'
            });
        }

        const numericHarga = Math.round(Number(harga));
        if (isNaN(numericHarga) || numericHarga <= 0) {
            return res.status(400).json({
                success: false,
                message: 'Validasi Gagal: Nominal harga harus lebih dari Rp 0!'
            });
        }

        const cleanGame = String(game).trim();
        const cleanUserId = userId ? String(userId).trim() : null;
        const cleanMethod = String(metodePembayaran).trim();
        const orderId = `FLYNNN-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;

        if (cleanMethod === 'WALLET') {
            const newTransaction = new Transaction({
                orderId,
                game: cleanGame,
                userIdGame: String(userIdGame).trim(),
                zoneId: zoneId ? String(zoneId).trim() : '-',
                nominal: String(nominal).trim(),
                harga: numericHarga,
                metodePembayaran: cleanMethod,
                status: status === 'Success' ? 'Success' : 'Pending',
                userId: cleanUserId
            });

            const savedData = await newTransaction.save();
            return res.status(201).json({
                success: true,
                message: 'Transaksi Saldo Galaksi Berhasil!',
                data: savedData
            });
        }

        if (!getMidtransServerKey()) {
            return res.status(500).json({
                success: false,
                message: 'MIDTRANS_SERVER_KEY belum diatur di server!'
            });
        }

        const snap = getSnapClient();
        const parameter = {
            transaction_details: {
                order_id: orderId,
                gross_amount: numericHarga
            },
            item_details: [
                {
                    id: cleanGame.toLowerCase().replace(/\s+/g, '-').slice(0, 20),
                    price: numericHarga,
                    quantity: 1,
                    name: `${cleanGame} - ${String(nominal).trim()}`.slice(0, 50)
                }
            ],
            customer_details: {
                first_name: cleanUserId || 'Customer Flynnnstore',
                phone: whatsapp ? String(whatsapp).trim() : '081234567890'
            },
            callbacks: {
                finish: 'https://flynnnstore.web.app'
            }
        };

        const midtransTx = await snap.createTransaction(parameter);

        const newTransaction = new Transaction({
            orderId,
            game: cleanGame,
            userIdGame: String(userIdGame).trim(),
            zoneId: zoneId ? String(zoneId).trim() : '-',
            nominal: String(nominal).trim(),
            harga: numericHarga,
            metodePembayaran: cleanMethod,
            snapToken: midtransTx.token,
            status: 'Pending',
            userId: cleanUserId
        });

        const savedData = await newTransaction.save();

        res.status(201).json({
            success: true,
            message: 'Sesi pembayaran Midtrans berhasil dibuat!',
            data: savedData,
            snapToken: midtransTx.token,
            redirectUrl: midtransTx.redirect_url
        });
    } catch (err) {
        console.error('Midtrans Error:', err.message);
        res.status(500).json({
            success: false,
            message: `Gagal memproses pembayaran Midtrans: ${err.message}`
        });
    }
});

/**
 * @swagger
 * /api/transactions/verify/{orderId}:
 *   post:
 *     summary: Memeriksa status transaksi terbaru di Midtrans
 *     tags: [Transactions]
 *     parameters:
 *       - in: path
 *         name: orderId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Status transaksi terbaru dan data MongoDB.
 *       404:
 *         description: Order tidak ditemukan.
 */
router.post('/verify/:orderId', async (req, res) => {
    const orderId = String(req.params.orderId || '').trim();
    if (!orderId) {
        return res.status(400).json({ success: false, midtransStatus: null, message: 'Order ID wajib diisi' });
    }

    let tx;
    try {
        tx = await Transaction.findOne({ orderId });
    } catch (err) {
        console.error('Gagal mencari transaksi untuk verifikasi Midtrans:', err.message);
        return res.status(500).json({
            success: false,
            midtransStatus: null,
            message: 'Gagal membaca transaksi dari database.'
        });
    }

    if (!tx) {
        return res.status(404).json({ success: false, midtransStatus: null, message: 'Order tidak ditemukan' });
    }

    const serverKey = getMidtransServerKey();
    if (!serverKey) {
        return res.status(503).json({
            success: false,
            midtransStatus: null,
            message: 'MIDTRANS_SERVER_KEY belum diatur pada server.'
        });
    }

    let statusResponse;
    try {
        const authorization = Buffer.from(`${serverKey}:`).toString('base64');
        statusResponse = await axios.get(getMidtransStatusUrl(orderId), {
            headers: { Authorization: `Basic ${authorization}` },
            timeout: 10000
        });
    } catch (err) {
        const httpStatus = err.response?.status;
        const responseData = err.response?.data || {};
        const midtransStatus = responseData.transaction_status || null;
        const apiMessage = String(responseData.status_message || responseData.message || err.message || 'Permintaan gagal')
            .split(serverKey).join('[REDACTED]');
        const mode = isMidtransProduction() ? 'Production' : 'Sandbox';

        console.error('Midtrans verify gagal:', {
            orderId,
            httpStatus: httpStatus || null,
            statusCode: responseData.status_code || null,
            midtransStatus,
            message: apiMessage
        });

        let publicMessage;
        if (httpStatus === 401 || httpStatus === 403) {
            publicMessage = `Midtrans menolak autentikasi (${apiMessage}). Periksa MIDTRANS_SERVER_KEY untuk mode ${mode}.`;
        } else if (httpStatus === 404) {
            publicMessage = apiMessage || 'Order tidak ditemukan pada Midtrans.';
        } else if (!httpStatus) {
            publicMessage = `Tidak dapat menghubungi Midtrans: ${apiMessage || 'koneksi gagal'}`;
        } else {
            publicMessage = `Midtrans mengembalikan HTTP ${httpStatus}: ${apiMessage || 'permintaan gagal'}`;
        }

        const responseStatus = [401, 403, 404].includes(httpStatus) ? httpStatus : 502;
        return res.status(responseStatus).json({
            success: false,
            midtransStatus,
            message: publicMessage
        });
    }

    const txStatus = statusResponse.data?.transaction_status;
    if (!txStatus) {
        console.error(`Midtrans verify tidak mengembalikan transaction_status untuk ${orderId}`);
        return res.status(502).json({
            success: false,
            midtransStatus: null,
            message: 'Respons status Midtrans tidak berisi status transaksi yang valid.'
        });
    }

    let updatedTx;
    try {
        updatedTx = await updateTransactionStatus(tx, txStatus, statusResponse.data.fraud_status);
    } catch (err) {
        console.error(`Gagal menyimpan status transaksi ${orderId}:`, err.message);
        return res.status(500).json({
            success: false,
            midtransStatus: txStatus || null,
            message: 'Status pembayaran diterima dari Midtrans tetapi gagal disimpan ke database.'
        });
    }

    return res.json({
        success: true,
        midtransStatus: txStatus,
        data: updatedTx
    });
});

/**
 * @swagger
 * /api/transactions/midtrans-notification:
 *   post:
 *     summary: Menerima notifikasi status pembayaran dari Midtrans
 *     tags: [Transactions]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [order_id, status_code, gross_amount, signature_key, transaction_status]
 *             properties:
 *               order_id: { type: string, example: FLYNNN-1700000000000-123 }
 *               status_code: { type: string, example: "200" }
 *               gross_amount: { type: string, example: "20000.00" }
 *               signature_key: { type: string }
 *               transaction_status: { type: string, example: settlement }
 *               fraud_status: { type: string, example: accept }
 *     responses:
 *       200:
 *         description: Notifikasi diterima; signature diverifikasi sebelum perubahan data.
 */
router.post('/midtrans-notification', async (req, res) => {
    const notification = req.body || {};
    res.status(200).json({ success: true, message: 'Notifikasi diterima' });

    setImmediate(async () => {
        const { order_id, status_code, gross_amount, signature_key, transaction_status, fraud_status } = notification;
        const serverKey = getMidtransServerKey();

        if (!serverKey || !order_id || !status_code || gross_amount === undefined || !signature_key) {
            console.error('Midtrans notification ditolak: konfigurasi atau field wajib tidak tersedia');
            return;
        }

        const expectedSignature = crypto
            .createHash('sha512')
            .update(`${order_id}${status_code}${gross_amount}${serverKey}`)
            .digest('hex');
        const receivedSignature = String(signature_key);
        const expectedBuffer = Buffer.from(expectedSignature, 'hex');
        const receivedBuffer = /^[a-f\d]{128}$/i.test(receivedSignature)
            ? Buffer.from(receivedSignature, 'hex')
            : Buffer.alloc(0);

        if (receivedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, receivedBuffer)) {
            console.error('Midtrans notification ditolak: signature tidak valid');
            return;
        }

        try {
            const tx = await Transaction.findOne({ orderId: String(order_id) });
            if (!tx) {
                console.error(`Midtrans notification: transaksi ${order_id} tidak ditemukan`);
                return;
            }

            await updateTransactionStatus(tx, transaction_status, fraud_status);
        } catch (err) {
            console.error('Webhook Error:', err.message);
        }
    });
});

/**
 * @swagger
 * /api/transactions:
 *   get:
 *     summary: Mengambil riwayat transaksi
 *     tags: [Transactions]
 *     parameters:
 *       - in: query
 *         name: userId
 *         schema: { type: string }
 *         description: Filter transaksi milik user; tidak perlu untuk administrator.
 *     responses:
 *       200:
 *         description: Daftar transaksi terbaru.
 */
router.get('/', async (req, res, next) => {
    try {
        const { userId } = req.query;
        let query = {};
        
        // Jika ada parameter userId dan bukan admin, filter khusus milik user tersebut
        if (userId && userId !== 'ADMINISTRATOR') {
            query = { userId: String(userId).trim() };
        }

        const history = await Transaction.find(query).sort({ createdAt: -1 });
        res.json(history);
    } catch (err) {
        next(err);
    }
});

/**
 * @swagger
 * /api/transactions/{id}:
 *   put:
 *     summary: Memperbarui status transaksi (administrator)
 *     tags: [Transactions]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [Pending, Success, Canceled] }
 *     responses:
 *       200:
 *         description: Status transaksi berhasil diperbarui.
 *       404:
 *         description: Transaksi tidak ditemukan.
 */
router.put('/:id', async (req, res, next) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ success: false, message: 'Format ID transaksi tidak valid' });
        }

        const { status } = req.body;
        const updated = await Transaction.findByIdAndUpdate(
            req.params.id,
            { status },
            { new: true }
        );

        if (!updated) {
            return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan' });
        }

        res.json({ success: true, message: 'Status transaksi berhasil diperbarui', data: updated });
    } catch (err) {
        next(err);
    }
});

/**
 * @swagger
 * /api/transactions/{id}:
 *   delete:
 *     summary: Menghapus transaksi (administrator)
 *     tags: [Transactions]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Transaksi berhasil dihapus.
 *       404:
 *         description: Transaksi tidak ditemukan.
 */
router.delete('/:id', async (req, res, next) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ success: false, message: 'Format ID transaksi tidak valid' });
        }

        const deleted = await Transaction.findByIdAndDelete(req.params.id);
        if (!deleted) {
            return res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan' });
        }

        res.json({ success: true, message: 'Transaksi berhasil dihapus' });
    } catch (err) {
        next(err);
    }
});

module.exports = router;