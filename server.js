const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const app = express();
const PORT = process.env.PORT || 3000;

// ===========================
// КОНФИГУРАЦИЯ ПАПОК
// ===========================

const DATA_DIR = path.join(__dirname, 'data');
const SERVICES_DIR = path.join(DATA_DIR, 'services');
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');

// Создаём все необходимые папки при старте сервера
[DATA_DIR, SERVICES_DIR, UPLOADS_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    console.log('✓ Создана папка:', dir);
  }
});

console.log('📁 Структура папок:');
console.log('   DATA_DIR:', DATA_DIR);
console.log('   SERVICES_DIR:', SERVICES_DIR);
console.log('   UPLOADS_DIR:', UPLOADS_DIR);

// ===========================
// MIDDLEWARE
// ===========================

// CORS - разрешаем запросы с любых доменов
app.use(cors());

// Парсинг JSON (макс 2MB)
app.use(express.json({ limit: '2mb' }));

// Статические файлы (картинки будут доступны по /uploads/filename.jpg)
app.use(express.static(path.join(__dirname, 'public')));

// Логирование всех запросов
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
  next();
});

// ===========================
// АВТОРИЗАЦИЯ
// ===========================

// Ключ админа из переменной окружения или дефолтный
const ADMIN_KEY = process.env.ADMIN_KEY || 'supersecret';

if (ADMIN_KEY === 'supersecret') {
  console.warn('⚠️  ВНИМАНИЕ: Используется дефолтный ключ админа!');
  console.warn('   Установи переменную ADMIN_KEY в настройках Railway для безопасности');
}

// Middleware проверки ключа админа
function adminAuth(req, res, next) {
  const key = req.headers['x-admin-key'];
  
  if (!key) {
    return res.status(401).json({ 
      error: 'unauthorized',
      message: 'Не указан ключ админа в заголовке x-admin-key' 
    });
  }
  
  if (key !== ADMIN_KEY) {
    return res.status(401).json({ 
      error: 'unauthorized',
      message: 'Неверный ключ админа' 
    });
  }
  
  next();
}

// ===========================
// API ДЛЯ АДМИНКИ
// ===========================

/**
 * GET /admin/services
 * Получить список всех услуг
 */
app.get('/admin/services', adminAuth, (req, res) => {
  try {
    // Читаем все JSON файлы из папки services
    const files = fs.readdirSync(SERVICES_DIR).filter(f => f.endsWith('.json'));
    
    const list = files.map(filename => {
      const slug = filename.replace(/\.json$/i, '');
      
      try {
        // Читаем JSON и извлекаем title
        const filePath = path.join(SERVICES_DIR, filename);
        const content = fs.readFileSync(filePath, 'utf8');
        const json = JSON.parse(content);
        
        // Пытаемся найти title в разных местах
        const title = json.meta?.title 
                   || json.sections?.hero?.title 
                   || slug;
        
        return { slug, title };
      } catch (e) {
        console.error(`Ошибка чтения ${filename}:`, e.message);
        return { slug, title: `${slug} (ошибка JSON)` };
      }
    });
    
    console.log(`✓ Отправлено ${list.length} услуг`);
    res.json(list);
    
  } catch (e) {
    console.error('Ошибка чтения списка услуг:', e);
    res.status(500).json({ 
      error: 'read_error',
      message: 'Не удалось прочитать список услуг',
      details: e.message 
    });
  }
});

/**
 * GET /admin/services/:slug
 * Получить конкретную услугу
 */
app.get('/admin/services/:slug', adminAuth, (req, res) => {
  try {
    const filename = req.params.slug + '.json';
    const filePath = path.join(SERVICES_DIR, filename);
    
    // Проверяем существование файла
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ 
        error: 'not_found',
        message: `Услуга "${req.params.slug}" не найдена` 
      });
    }
    
    // Читаем и парсим JSON
    const content = fs.readFileSync(filePath, 'utf8');
    const json = JSON.parse(content);
    
    console.log(`✓ Отправлена услуга: ${req.params.slug}`);
    res.json(json);
    
  } catch (e) {
    console.error(`Ошибка чтения услуги ${req.params.slug}:`, e);
    
    if (e instanceof SyntaxError) {
      res.status(500).json({ 
        error: 'bad_json',
        message: 'JSON файл повреждён или содержит ошибки',
        details: e.message 
      });
    } else {
      res.status(500).json({ 
        error: 'read_error',
        message: 'Не удалось прочитать услугу',
        details: e.message 
      });
    }
  }
});

/**
 * POST /admin/services/:slug
 * Сохранить услугу
 */
app.post('/admin/services/:slug', adminAuth, (req, res) => {
  try {
    const filename = req.params.slug + '.json';
    const filePath = path.join(SERVICES_DIR, filename);
    
    // Проверяем, что пришёл валидный JSON
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ 
        error: 'invalid_data',
        message: 'Данные должны быть в формате JSON' 
      });
    }
    
    // Сохраняем с красивым форматированием (2 пробела)
    const content = JSON.stringify(req.body, null, 2);
    fs.writeFileSync(filePath, content, 'utf8');
    
    console.log(`✓ Сохранена услуга: ${req.params.slug} (${content.length} байт)`);
    res.json({ 
      ok: true,
      message: 'Услуга успешно сохранена',
      slug: req.params.slug 
    });
    
  } catch (e) {
    console.error(`Ошибка сохранения услуги ${req.params.slug}:`, e);
    res.status(500).json({ 
      error: 'write_failed',
      message: 'Не удалось сохранить услугу',
      details: e.message 
    });
  }
});

// ===========================
// API ДЛЯ ФРОНТА (ПУБЛИЧНОЕ)
// ===========================

/**
 * GET /services/:slug.json
 * Публичный доступ к JSON услуг (без авторизации)
 * Используется на фронте сайта
 */
app.get('/services/:slug.json', (req, res) => {
  try {
    const filename = req.params.slug + '.json';
    const filePath = path.join(SERVICES_DIR, filename);
    
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ 
        error: 'not_found',
        message: `Услуга "${req.params.slug}" не найдена` 
      });
    }
    
    const content = fs.readFileSync(filePath, 'utf8');
    const json = JSON.parse(content);
    
    // Кэширование на 1 час (для production)
    res.set('Cache-Control', 'public, max-age=3600');
    res.json(json);
    
  } catch (e) {
    console.error(`Ошибка чтения услуги ${req.params.slug}:`, e);
    res.status(500).json({ 
      error: 'read_error',
      message: 'Ошибка чтения данных',
      details: e.message 
    });
  }
});

// ===========================
// ЗАГРУЗКА КАРТИНОК
// ===========================

// Настройка multer для загрузки файлов
const storage = multer.diskStorage({
  // Куда сохранять файлы
  destination: (req, file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  
  // Как называть файлы
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const basename = path.basename(file.originalname, ext)
      .toLowerCase()
      .replace(/[^a-z0-9\-]+/g, '-') // Только буквы, цифры и дефисы
      .replace(/-+/g, '-')            // Убираем повторяющиеся дефисы
      .replace(/^-|-$/g, '');         // Убираем дефисы в начале и конце
    
    // Добавляем timestamp для уникальности
    const timestamp = Date.now();
    const filename = `${basename}-${timestamp}${ext}`;
    
    console.log(`📷 Сохраняем файл: ${file.originalname} → ${filename}`);
    cb(null, filename);
  }
});

// Фильтр типов файлов
const fileFilter = (req, file, cb) => {
  const allowedTypes = /jpeg|jpg|png|gif|webp|svg/;
  const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
  const mimetype = allowedTypes.test(file.mimetype);
  
  if (extname && mimetype) {
    cb(null, true);
  } else {
    cb(new Error('Разрешены только изображения (jpg, png, gif, webp, svg)'));
  }
};

// Создаём middleware для загрузки
const upload = multer({ 
  storage,
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024 // Макс 5MB
  }
});

/**
 * POST /admin/upload
 * Загрузка картинки
 */
app.post('/admin/upload', adminAuth, upload.single('file'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ 
        error: 'no_file',
        message: 'Файл не был загружен' 
      });
    }
    
    // Формируем публичный URL
    // В production это будет https://твой-домен.railway.app/uploads/filename.jpg
    const publicUrl = `/uploads/${req.file.filename}`;
    
    console.log(`✓ Файл загружен: ${req.file.filename} (${req.file.size} байт)`);
    console.log(`  URL: ${publicUrl}`);
    
    res.json({ 
      ok: true,
      url: publicUrl,
      filename: req.file.filename,
      size: req.file.size,
      mimetype: req.file.mimetype
    });
    
  } catch (e) {
    console.error('Ошибка загрузки файла:', e);
    res.status(500).json({ 
      error: 'upload_failed',
      message: 'Не удалось загрузить файл',
      details: e.message 
    });
  }
});

// Обработка ошибок multer
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    console.error('Ошибка Multer:', err);
    
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ 
        error: 'file_too_large',
        message: 'Файл слишком большой (макс 5MB)' 
      });
    }
    
    return res.status(400).json({ 
      error: 'upload_error',
      message: 'Ошибка загрузки файла',
      details: err.message 
    });
  }
  
  if (err) {
    console.error('Общая ошибка:', err);
    return res.status(500).json({ 
      error: 'server_error',
      message: err.message 
    });
  }
  
  next();
});

// ===========================
// СТАТИЧЕСКИЕ ФАЙЛЫ АДМИНКИ
// ===========================

// Админка доступна по адресу /admin/
app.use('/admin', express.static(path.join(__dirname, 'admin')));

// Редирект с /admin на /admin/
app.get('/admin', (req, res) => {
  res.redirect('/admin/');
});

// ===========================
// ГЛАВНАЯ СТРАНИЦА (ОПЦИОНАЛЬНО)
// ===========================

app.get('/', (req, res) => {
  res.json({
    message: 'STARPRINT Admin API',
    version: '2.0',
    endpoints: {
      admin: '/admin/',
      services: '/services/:slug.json',
      api: {
        list: 'GET /admin/services',
        get: 'GET /admin/services/:slug',
        save: 'POST /admin/services/:slug',
        upload: 'POST /admin/upload'
      }
    },
    info: 'Для доступа к админке откройте /admin/'
  });
});

// ===========================
// 404 ОБРАБОТЧИК
// ===========================

app.use((req, res) => {
  res.status(404).json({
    error: 'not_found',
    message: `Маршрут ${req.url} не найден`,
    hint: 'Админка доступна по адресу /admin/'
  });
});

// ===========================
// ЗАПУСК СЕРВЕРА
// ===========================

app.listen(PORT, () => {
  console.log('\n🚀 ===================================');
  console.log('   STARPRINT Admin API запущен!');
  console.log('   ===================================');
  console.log(`   🌐 Порт: ${PORT}`);
  console.log(`   🔑 Ключ админа: ${ADMIN_KEY === 'supersecret' ? '⚠️  ДЕФОЛТНЫЙ (небезопасно!)' : '✓ Установлен'}`);
  console.log(`   📂 Услуги: ${SERVICES_DIR}`);
  console.log(`   📷 Загрузки: ${UPLOADS_DIR}`);
  console.log('   ===================================');
  console.log('   📋 Доступные адреса:');
  console.log(`   • Админка:  http://localhost:${PORT}/admin/`);
  console.log(`   • API:      http://localhost:${PORT}/admin/services`);
  console.log(`   • Загрузка: http://localhost:${PORT}/admin/upload`);
  console.log('   ===================================\n');
  
  // Проверяем наличие JSON файлов
  const files = fs.readdirSync(SERVICES_DIR).filter(f => f.endsWith('.json'));
  console.log(`📊 Найдено услуг: ${files.length}`);
  files.forEach(f => console.log(`   - ${f}`));
  console.log('');
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM получен, завершаем работу...');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('\nSIGINT получен, завершаем работу...');
  process.exit(0);
});
