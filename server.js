require('dotenv').config(); // <--- WAJIB ADA DI BARIS PALING ATAS
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const crypto = require('crypto');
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
    if (!userId) {
      return res.status(400).json({ success: false, message: 'User ID wajib diisi' });
    }

    const merchantId = process.env.APIGAMES_MERCHANT_ID;
    const secretKey = process.env.APIGAMES_SECRET_KEY;
    if (!merchantId || !secretKey) {
      return res.status(500).json({ success: false, message: 'Konfigurasi ApiGames belum lengkap di server' });
    }

    const name = String(gameName || '').toLowerCase();
    let gameCode = 'mobilelegend';
    if (name.includes('free fire')) gameCode = 'freefire';
    else if (name.includes('valorant')) gameCode = 'valorant';
    else if (name.includes('genshin')) gameCode = 'genshin';
    else if (name.includes('honkai')) gameCode = 'honkai';
    else if (name.includes('pubg')) gameCode = 'pubg';
    else if (name.includes('roblox')) gameCode = 'roblox';
    else if (name.includes('point blank')) gameCode = 'pointblank';
    else if (name.includes('honor of kings')) gameCode = 'hok';

    const cleanUserId = String(userId).trim();
    const cleanZoneId = String(zoneId || '').trim();
    const targetUserId = gameCode === 'mobilelegend' && cleanZoneId
      ? `${cleanUserId}${cleanZoneId}`
      : cleanUserId;

    const signature = crypto
      .createHash('md5')
      .update(`${merchantId}${secretKey}`)
      .digest('hex');

    const url = `https://v1.apigames.id/merchant/${merchantId}/cek-username/${gameCode}?user_id=${encodeURIComponent(targetUserId)}&signature=${signature}`;
    const apiRes = await fetch(url);
    const data = await apiRes.json();

    const nickname =
      data?.data?.username ||
      data?.data?.nickname ||
      data?.username ||
      data?.nickname ||
      null;

    if (data && (data.status === 1 || data.rc === '00' || data.is_valid) && nickname) {
      return res.json({ success: true, nickname });
    }

    return res.status(400).json({
      success: false,
      message: data?.message || data?.error_msg || 'ID Game tidak ditemukan atau tidak valid'
    });
  } catch (err) {
    console.error('Error ApiGames:', err);
    return res.status(500).json({
      success: false,
      message: 'Gagal menghubungi layanan cek akun game'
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