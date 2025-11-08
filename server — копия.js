const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const app = express();
const PORT = process.env.PORT || 3000;

// ===== ПАПКИ =====
const DATA_DIR = path.join(__dirname, 'data');
const SERVICES_DIR = path.join(DATA_DIR, 'services');
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');

// создаём папки при старте
[DATA_DIR, SERVICES_DIR, UPLOADS_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// ===== CORS (пока максимально простой) =====
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ===== ПРОСТАЯ АВТОРИЗАЦИЯ ДЛЯ АДМИНКИ =====
const ADMIN_KEY = process.env.ADMIN_KEY || 'supersecret';

function adminAuth(req, res, next) {
  const key = req.headers['x-admin-key'];
  if (!key || key !== ADMIN_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  next();
}

// ===== API ДЛЯ АДМИНКИ: УСЛУГИ =====

// список услуг
app.get('/admin/services', adminAuth, (req, res) => {
  const files = fs.readdirSync(SERVICES_DIR).filter(f => f.endsWith('.json'));
  const list = files.map(f => {
    const slug = f.replace(/\.json$/i, '');
    try {
      const json = JSON.parse(fs.readFileSync(path.join(SERVICES_DIR, f), 'utf8'));
      return {
        slug,
        title: json.meta?.title || json.sections?.hero?.title || slug
      };
    } catch {
      return { slug, title: slug + ' (ошибка JSON)' };
    }
  });
  res.json(list);
});

// получить конкретную услугу
app.get('/admin/services/:slug', adminAuth, (req, res) => {
  const file = path.join(SERVICES_DIR, req.params.slug + '.json');
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'not found' });

  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    res.json(json);
  } catch (e) {
    res.status(500).json({ error: 'bad json', details: e.message });
  }
});

// сохранить услугу
app.post('/admin/services/:slug', adminAuth, (req, res) => {
  const file = path.join(SERVICES_DIR, req.params.slug + '.json');
  try {
    fs.writeFileSync(file, JSON.stringify(req.body, null, 2), 'utf8');
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'write_failed', details: e.message });
  }
});

// ===== API ДЛЯ САЙТА (фронт) =====

app.get('/services/:slug.json', (req, res) => {
  const file = path.join(SERVICES_DIR, req.params.slug + '.json');
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'not found' });

  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    res.json(json);
  } catch (e) {
    res.status(500).json({ error: 'bad json', details: e.message });
  }
});

// ===== ЗАГРУЗКА КАРТИНОК =====
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const base = path.basename(file.originalname, ext)
      .toLowerCase()
      .replace(/[^a-z0-9\-]+/g, '-');
    const fname = `${base}-${Date.now()}${ext}`;
    cb(null, fname);
  }
});

const upload = multer({ storage });

app.post('/admin/upload', adminAuth, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no_file' });
  const publicUrl = `/uploads/${req.file.filename}`;
  res.json({ ok: true, url: publicUrl });
});

// ===== СТАТИКА АДМИНКИ =====
app.use('/admin', express.static(path.join(__dirname, 'admin')));

// ===== СТАРТ =====
app.listen(PORT, () => {
  console.log('Admin API listening on port', PORT);
  console.log('Откройте: http://localhost:' + PORT + '/admin/');
});
