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
    if (!userId) {
      return res.status(400).json({ success: false, message: 'User ID wajib diisi' });
    }

    const merchantId = process.env.APIGAMES_MERCHANT_ID;
    const secretKey = process.env.APIGAMES_SECRET_KEY;
    if (!merchantId || !secretKey) {
      return res.status(500).json({
        success: false,
        live: false,
        verified: false,
        message: 'Konfigurasi APIGAMES_MERCHANT_ID atau APIGAMES_SECRET_KEY belum lengkap di server'
      });
    }

    const name = String(gameName || '').toLowerCase();
    const gameCode = name.includes('mobile legends') ? 'mobilelegend'
      : name.includes('free fire') ? 'freefire'
        : name.includes('valorant') ? 'valorant'
          : name.includes('genshin') ? 'genshin'
            : name.includes('honkai') ? 'honkai'
              : name.includes('pubg') ? 'pubg'
                : name.includes('roblox') ? 'roblox'
                  : name.includes('point blank') ? 'pointblank'
                    : name.includes('honor of kings') ? 'hok'
                      : name.includes('call of duty') ? 'codm'
                        : name.includes('efootball') ? 'efootball'
                          : null;

    if (!gameCode) {
      return res.status(400).json({
        success: false,
        live: false,
        verified: false,
        message: 'Game ini belum didukung untuk verifikasi otomatis ApiGames'
      });
    }

    const cleanUserId = String(userId).trim();
    const cleanZoneId = String(zoneId || '').trim();
    const targetUserId = gameCode === 'mobilelegend' && cleanZoneId
      ? `${cleanUserId}${cleanZoneId}`
      : cleanUserId;

    const signature = process.env.APIGAMES_SIGNATURE || crypto
      .createHash('md5')
      .update(`${merchantId}${secretKey}`)
      .digest('hex');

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
      if (rawResponse !== undefined) {
        console.info('ApiGames raw response:', JSON.stringify({
          httpStatus: apiError.response.status,
          data: rawResponse
        }));
      }

      const reason = (typeof rawResponse === 'string' ? rawResponse : null) ||
        rawResponse?.message || rawResponse?.error_msg || rawResponse?.msg || rawResponse?.error ||
        apiError.message || 'ApiGames tidak dapat dihubungi';
      return res.status(apiError.response?.status || 502).json({
        success: false,
        live: false,
        verified: false,
        message: `Verifikasi live ApiGames gagal: ${reason}`
      });
    }

    const data = apiRes.data;
    console.info('ApiGames raw response:', JSON.stringify({
      httpStatus: apiRes.status,
      data
    }));

    const nickname =
      data?.data?.username ||
      data?.data?.nickname ||
      data?.username ||
      data?.nickname ||
      null;

    if (data && (data.status === 1 || data.rc === '00' || data.is_valid) && nickname) {
      return res.json({ success: true, live: true, verified: true, nickname });
    }

    return res.status(400).json({
      success: false,
      live: false,
      verified: false,
      message: data?.message || data?.error_msg || 'ApiGames tidak menemukan ID Game atau tidak memberikan nickname valid'
    });
  } catch (err) {
    console.error('Error cek ID ApiGames:', err.message);
    return res.status(500).json({
      success: false,
      live: false,
      verified: false,
      message: `Verifikasi live ApiGames gagal: ${err.message}`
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