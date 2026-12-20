require('dotenv').config(); // <--- WAJIB ADA DI BARIS PALING ATAS
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const crypto = require('crypto');
const axios = require('axios');
const swaggerUi = require('swagger-ui-express');
const swaggerJSDoc = require('swagger-jsdoc');
const transactionRoutes = require('./routes/transactions');

const app = express();

// --- KEAMANAN WEB & CORS (Materi Minggu 9) ---
app.use(helmet());
app.use(cors({
  origin: [
    'https://flynnnstore.web.app',
    'https://flynnnstore.firebaseapp.com',
    'http://localhost:5173',
    'http://localhost:3000'
  ],
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json());

// --- DOKUMENTASI API SWAGGER / OPENAPI ---
const swaggerOptions = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'API Documentation - Flynnnstore Galaxy Top-Up',
      version: '1.0.0',
      description: 'Dokumentasi resmi endpoint backend Flynnnstore sesuai standar industri',
    },
    servers: [
      {
        url: 'https://flynnnstore-full.onrender.com',
        description: 'Production Server Backend',
      },
    ],
  },
  apis: ['./server.js', './routes/*.js'],
};

const swaggerDocs = swaggerJSDoc(swaggerOptions);
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocs));

// --- ROUTES API TRANSAKSI ---
app.use('/api/transactions', transactionRoutes);
app.use('/api/auth', require('./routes/auth'));

// --- ENDPOINT CEK NICKNAME GAME (APIGAMES) ---
app.post('/api/check-id', async (req, res) => {
  try {
    const { gameName, userId, zoneId } = req.body;
    const cleanUserId = String(userId || '').trim();
    if (!cleanUserId) {
      return res.status(400).json({
        success: false,
        live: false,
        code: 'APIGAMES_ERROR',
        message: 'User ID game wajib diisi.',
        hint: 'Masukkan User ID sebelum memeriksa nickname.'
      });
    }

    const merchantId = String(process.env.APIGAMES_MERCHANT_ID || '').trim();
    const secretKey = String(process.env.APIGAMES_SECRET_KEY || '').trim();
    const configuredSignature = String(process.env.APIGAMES_SIGNATURE || '').trim();
    if (!merchantId || !secretKey) {
      return res.status(503).json({
        success: false,
        live: false,
        code: 'APIGAMES_ERROR',
        message: 'Konfigurasi merchant ApiGames belum lengkap.',
        hint: 'Atur APIGAMES_MERCHANT_ID dan APIGAMES_SECRET_KEY pada environment Render.'
      });
    }

    const name = String(gameName || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    const gameCode = ['mobilelegend', 'mobilelegends', 'mlbb'].includes(name)
      ? 'mobilelegend'
      : name === 'freefire'
        ? 'freefire'
        : null;

    if (!gameCode) {
      return res.status(400).json({
        success: false,
        live: false,
        verified: false,
        code: 'APIGAMES_ERROR',
        message: 'Verifikasi live ApiGames saat ini hanya mendukung Mobile Legends dan Free Fire.',
        hint: 'Game ini tetap dapat dibeli, tetapi ID-nya perlu diperiksa secara manual.'
      });
    }

    const cleanZoneId = String(zoneId || '').trim();
    if (gameCode === 'mobilelegend' && !cleanZoneId) {
      return res.status(400).json({
        success: false,
        live: false,
        code: 'APIGAMES_ERROR',
        message: 'Zone ID wajib diisi untuk verifikasi Mobile Legends.',
        hint: 'Isi User ID dan Zone ID; ApiGames v1 menerima keduanya sebagai user_id gabungan.'
      });
    }

    const targetUserId = gameCode === 'mobilelegend' && cleanZoneId
      ? `${cleanUserId}${cleanZoneId}`
      : cleanUserId;

    const signature = crypto
      .createHash('md5')
      .update(`${merchantId}${secretKey}`)
      .digest('hex');
    if (configuredSignature && configuredSignature.toLowerCase() !== signature) {
      console.warn('APIGAMES_SIGNATURE env berbeda dari signature dinamis sesuai dokumentasi; signature dinamis akan digunakan.');
    }
    const redactSecrets = (value) => [secretKey, signature, configuredSignature]
      .filter(Boolean)
      .reduce((text, secret) => text.split(secret).join('[REDACTED]'), String(value || ''));
    const responseHint = 'Periksa APIGAMES_MERCHANT_ID dan APIGAMES_SECRET_KEY, signature sesuai dokumentasi, serta whitelist IP outbound Render di ApiGames.';

    let apiRes;
    try {
      apiRes = await axios.get(
        `https://v1.apigames.id/merchant/${encodeURIComponent(merchantId)}/cek-username/${gameCode}`,
        {
          params: { user_id: targetUserId, signature },
          timeout: 10000
        }
      );
    } catch (apiError) {
      const rawResponse = apiError.response?.data;
      const rawMessage = typeof rawResponse === 'string'
        ? rawResponse
        : rawResponse?.message || rawResponse?.error_msg || rawResponse?.msg || rawResponse?.error;
      const message = redactSecrets(rawMessage || apiError.message || 'ApiGames tidak dapat dihubungi.');
      const rc = rawResponse?.rc ?? rawResponse?.code ?? null;
      const unauthorized = [401, 403].includes(apiError.response?.status) ||
        ['401', '403', 'AUTH', 'UNAUTHORIZED'].includes(String(rc || '').toUpperCase()) ||
        /unauthori[sz]ed|forbidden|signature|merchant|authentication/i.test(`${message} ${rc || ''}`);
      const apiStatus = apiError.response?.status;
      const statusCode = unauthorized
        ? (apiStatus === 403 ? 403 : 401)
        : apiStatus === 400 ? 400 : 502;

      console.warn('ApiGames check-id gagal:', JSON.stringify({
        httpStatus: apiStatus || null,
        rc,
        message
      }));

      return res.status(statusCode).json({
        success: false,
        live: false,
        code: unauthorized ? 'APIGAMES_UNAUTHORIZED' : 'APIGAMES_ERROR',
        message,
        apiDetails: {
          httpStatus: apiStatus || null,
          status: rawResponse?.status ?? null,
          code: rc === null ? null : redactSecrets(rc),
          message
        },
        hint: unauthorized
          ? responseHint
          : 'Periksa ID/Zone ID; jika API timeout atau server menolak, cek koneksi dan whitelist IP Render.'
      });
    }

    const data = apiRes.data;
    const apiMessage = redactSecrets(data?.message || data?.error_msg || data?.msg || '');
    const rc = data?.rc ?? data?.code ?? null;
    const rcOk = rc === null || rc === undefined || [0, '0', '00'].includes(rc);
    const nickname = typeof data?.data?.username === 'string'
      ? data.data.username.trim()
      : '';
    const valid = Number(data?.status) === 1 && rcOk && data?.data?.is_valid === true && nickname;

    if (valid) {
      return res.json({
        success: true,
        live: true,
        nickname,
        rawStatus: { status: data.status, rc }
      });
    }

    const unauthorized = ['401', '403', 'AUTH', 'UNAUTHORIZED'].includes(String(rc || '').toUpperCase()) ||
      /unauthori[sz]ed|forbidden|invalid signature|invalid merchant|authentication/i.test(`${apiMessage} ${rc || ''}`);
    const notFound = Number(data?.status) === 1 && rcOk && data?.data?.is_valid === false;
    const message = apiMessage || (notFound
      ? 'ApiGames tidak menemukan akun dengan ID dan Zone ID tersebut.'
      : `ApiGames mengembalikan status=${data?.status ?? 'tidak diketahui'}, rc=${rc ?? 'tidak diketahui'}.`);
    const statusCode = unauthorized ? 401 : notFound ? 400 : 502;

    console.warn('ApiGames check-id gagal:', JSON.stringify({
      httpStatus: apiRes.status,
      status: data?.status ?? null,
      rc,
      message
    }));

    return res.status(statusCode).json({
      success: false,
      live: false,
      code: unauthorized ? 'APIGAMES_UNAUTHORIZED' : 'APIGAMES_ERROR',
      message,
      apiDetails: {
        httpStatus: apiRes.status,
        status: data?.status ?? null,
        code: rc === null ? null : redactSecrets(rc),
        message: apiMessage || null
      },
      hint: unauthorized
        ? responseHint
        : 'Pastikan User ID dan Zone ID benar. Verifikasi manual tetap dapat digunakan untuk game yang didukung terbatas.'
    });
  } catch (err) {
    console.error('Error internal cek ID ApiGames:', err.message);
    return res.status(502).json({
      success: false,
      live: false,
      code: 'APIGAMES_ERROR',
      message: 'Terjadi kesalahan saat menghubungi ApiGames.',
      hint: 'Coba beberapa saat lagi; jika berlanjut, periksa konfigurasi dan whitelist IP Render.'
    });
  }
});

// --- MIDDLEWARE VALIDASI & ERROR HANDLING (Materi Minggu 3 & 8) ---
app.use((req, res, next) => {
  const error = new Error(`Endpoint tidak ditemukan - ${req.originalUrl}`);
  res.status(404);
  next(error);
});

app.use((err, req, res, next) => {
  const statusCode = res.statusCode === 200 ? 500 : res.statusCode;
  res.status(statusCode).json({
    success: false,
    message: err.message,
    stack: process.env.NODE_ENV === 'production' ? null : err.stack,
  });
});

const PORT = process.env.PORT || 5000;

mongoose.connect(process.env.MONGO_URI)
  .then(() => {
    console.log('MongoDB Atlas Berhasil Terhubung!');
    app.listen(PORT, () => {
      console.log(`Server Backend berjalan di port ${PORT}`);
      console.log(`Dokumentasi Swagger dapat diakses di http://localhost:${PORT}/api-docs`);
    });
  })
  .catch(err => console.error('Koneksi Database Gagal:', err));