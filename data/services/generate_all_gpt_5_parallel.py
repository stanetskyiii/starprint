#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Массовая генерация JSON для всех услуг STARPRINT через OpenAI GPT‑5 (Thinking)
Γибридный подход из присланного скрипта сохранён (детальный промпт + санитизация),
НО провайдер заменён на OpenAI (как ты и просил), добавлена многопоточность и ретраи.

Запуск:
  python generate_all_gpt5_parallel.py --workers 16

Настрой ключ в окружении (рекомендовано):
  export OPENAI_API_KEY="sk-..."
или пропиши ниже в константу API_KEY (менее безопасно).
"""

from __future__ import annotations
import json
from pathlib import Path
import time
import re
import os
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Optional, Tuple, Dict, Any

import openai

# ================================== НАСТРОЙКИ ==================================
API_KEY = os.getenv("OPENAI_API_KEY", "")  # при желании можно подставить сюда ключ, но лучше через ENV
MODEL = "gpt-5"  # GPT‑5 Thinking
DEFAULT_WORKERS = int(os.getenv("WORKERS", "16"))  # параллельность по умолчанию
MAX_OUTPUT_TOKENS = 50000
RETRIES = 4  # число повторов при 429/5xx
BASE_BACKOFF = 2.0  # секунд

# ============================== СИСТЕМНЫЙ ПРОМПТ ===============================
SYSTEM_PROMPT = """Ты профессиональный контент-менеджер типографии STARPRINT.

КОМПАНИЯ:
- Название: STARPRINT
- Телефон: +7 926 603-72-15
- WhatsApp: 79266037215
- Email: info@starprint.pro
- Адрес: Москва, ул. Шоссейная, д. 90
- VK: https://vk.com/tipografiastarprintpro
- Telegram: https://t.me/starprintpro

КРИТИЧЕСКИЕ ПРАВИЛА:
1. JSON ВАЛИДНЫЙ (без trailing comma, правильные кавычки)
2. Meta title ≤ 60 символов
3. Meta description ≤ 160 символов
4. Breadcrumbs 3-4 уровня (от Главной до текущей)
5. Testimonials РОВНО 3 штуки (русские имена, реальные компании)
6. FAQ минимум 6-7 вопросов
7. seo_mid и seo_final РАЗНЫЕ тексты (минимум по 2-3 абзаца)
8. Цвета ТОЛЬКО: red, blue, green, purple
9. Изображения ТОЛЬКО SVG data URI формата (правильно закодированные)
10. Portfolio РОВНО 4 примера (БЕЗ title в items!)
11. handles блок ТОЛЬКО если в URL есть "pakety"
12. Во всех строковых значениях переносы строки записывай как \n (без сырых переводов).

ВАЖНО ПРО ТЕКСТЫ:
- Все paragraphs должны быть подробными (минимум 3-4 предложения)
- В seo_mid и seo_final добавляй маркерные списки (list)
- Используй конкретные цифры и факты
- Пиши профессионально, но понятно

SVG ФОРМАТ (ВАЖНО!):
data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='500' height='400'%3E%3Crect fill='%23ef4444' width='500' height='400'/%3E%3Ctext fill='%23ffffff' font-family='Arial' font-size='24' x='250' y='200' text-anchor='middle'%3EТекст%3C/text%3E%3C/svg%3E

ОТВЕЧАЙ ТОЛЬКО ВАЛИДНЫМ JSON БЕЗ ПОЯСНЕНИЙ."""

# ================================= САНИТИЗАЦИЯ =================================

def _escape_newlines_in_strings(s: str) -> str:
    """Экранирует сырой перевод строки внутри JSON-строк в \n."""
    out = []
    in_str = False
    esc = False
    quote = ''
    for ch in s:
        if esc:
            out.append(ch)
            esc = False
            continue
        if ch == '\\':
            out.append(ch)
            esc = True
            continue
        if ch in ('"', "'"):
            out.append(ch)
            if not in_str:
                in_str = True
                quote = ch
            elif quote == ch:
                in_str = False
                quote = ''
            continue
        if in_str and ch in ('\n', '\r'):
            out.append('\\n')
            continue
        out.append(ch)
    return ''.join(out)


def _mini_sanitize_json(text: str) -> str:
    t = text.strip()

    # Убираем markdown блоки
    if t.startswith('```json'):
        t = t.split('```json', 1)[1].split('```', 1)[0].strip()
    elif t.startswith('```'):
        t = t.split('```', 1)[1].split('```', 1)[0].strip()

    # Построчно убираем // комментарии (если до них нет двоеточия)
    cleaned_lines = []
    for ln in t.splitlines():
        if '//' in ln:
            prefix = ln.split('//')[0]
            if ':' not in prefix:
                ln = prefix
        cleaned_lines.append(ln)
    t = '\n'.join(cleaned_lines)

    # Блочные комментарии /* ... */
    t = re.sub(r'/\*.*?\*/', '', t, flags=re.DOTALL)

    # Оставляем крупнейший объект {...}
    start = t.find('{')
    end = t.rfind('}')
    if start != -1 and end != -1 and end > start:
        t = t[start:end+1]

    # Экранируем сырые переводы строк в строках
    t = _escape_newlines_in_strings(t)

    # Убираем хвостовые запятые
    t = re.sub(r',\s*(\])', r'\1', t)
    t = re.sub(r',\s*(\})', r'\1', t)

    return t

# =============================== ВСПОМОГАТЕЛЬНОЕ ===============================

def load_navigation() -> Dict[str, Any]:
    with open('navigation.json', 'r', encoding='utf-8') as f:
        return json.load(f)


def load_price_blocks():
    price_file = Path('price-tables-base.json')
    if price_file.exists():
        with open(price_file, 'r', encoding='utf-8') as f:
            return json.load(f)
    return None


def extract_services_from_navigation(nav_data) -> list[dict]:
    services = []
    for column in nav_data['navigation']['mega_menu']['columns']:
        category = column['title']
        category_slug = column.get('more_url', '').strip('/').split('/')[-1]
        for item in column['items']:
            url_parts = item['url'].strip('/').split('/')
            services.append({
                'name': item['name'],
                'url': item['url'],
                'category': category,
                'category_slug': category_slug,
                'slug': url_parts[-1],
                'badge': item.get('badge')
            })
    return services


def determine_service_type(service) -> str:
    url = service['url'].lower()
    if 'pakety' in url:
        return 'with_price'
    return 'without_price'


def _build_user_prompt(service, has_price: bool, has_handles: bool, breadcrumbs: list[dict]) -> str:
    return f"""Создай полный валидный JSON для страницы услуги.

УСЛУГА: {service['name']}
КАТЕГОРИЯ: {service['category']}
URL: {service['url']}

{"ТИП: С ПРАЙСОМ - НЕ создавай size_blocks, его добавят автоматически" if has_price else "ТИП: БЕЗ ПРАЙСА - создай service_blocks с 3 вариантами услуги"}

{"ВАЖНО: Добавь секцию handles (виды ручек для пакетов) после technologies!" if has_handles else "ВАЖНО: НЕ добавляй секцию handles, её не должно быть!"}

BREADCRUMBS (используй точно эти):
{json.dumps(breadcrumbs, ensure_ascii=False, indent=2)}

СТРУКТУРА JSON с ПОЛНЫМИ секциями:
- hero (с image, features)
- quality (с image, paragraphs, quote)
- {"size_blocks: null" if has_price else "service_blocks"}
- seo_mid (title, paragraphs, list, conclusion)
- materials (items с icon, color)
- technologies (items с image)
- {"handles (виды ручек)" if has_handles else ""}
- benefits (4 пункта)
- clients (8 логотипов SVG)
- portfolio (4 примера БЕЗ title)
- process (6 шагов)
- delivery (3 способа + show_map: true)
- other_services (3 услуги)
- testimonials (3 отзыва)
- seo_final (другой текст чем seo_mid!)
- faq (минимум 7 вопросов)
- cta

СОЗДАЙ ПОЛНЫЙ ВАЛИДНЫЙ JSON с уникальным подробным контентом."""

# =============================== ВЫЗОВ МОДЕЛИ ================================

def _call_model_with_retry(client: openai.OpenAI, system_prompt: str, user_prompt: str) -> str:
    last_err: Optional[Exception] = None
    for attempt in range(RETRIES + 1):
        try:
            resp = client.responses.create(
                model=MODEL,
                reasoning={"effort": "high"},
                max_output_tokens=MAX_OUTPUT_TOKENS,
                input=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
            )
            text = getattr(resp, "output_text", "").strip()
            if not text:
                # Фоллбек на разбор структурированных блоков
                try:
                    parts = []
                    for item in resp.output:
                        if hasattr(item, "content"):
                            for c in item.content:
                                if hasattr(c, "text") and c.text:
                                    parts.append(c.text)
                    text = "".join(parts).strip()
                except Exception:
                    text = ""
            if not text:
                raise RuntimeError("Empty response from model")
            return text
        except Exception as e:
            last_err = e
            # Простой бэкофф на 429/5xx или любые сетевые/серверные сбои
            sleep_s = BASE_BACKOFF * (2 ** attempt)
            time.sleep(sleep_s)
    raise RuntimeError(f"Model call failed after retries: {last_err}")


def generate_service_json(client: openai.OpenAI, service: dict, price_blocks) -> str:
    service_type = determine_service_type(service)
    has_price = service_type == 'with_price'
    has_handles = 'pakety' in service['url'].lower()

    breadcrumbs = [
        {"name": "Главная", "url": "/"},
        {"name": "Услуги", "url": "/uslugi/"},
        {"name": service['category'], "url": f"/uslugi/{service['category_slug']}/"},
        {"name": service['name'], "url": service['url']},
    ]

    user_prompt = _build_user_prompt(service, has_price, has_handles, breadcrumbs)

    # Вызов модели c ретраями
    raw_text = _call_model_with_retry(client, SYSTEM_PROMPT, user_prompt)

    # Санитизация
    cleaned = _mini_sanitize_json(raw_text)

    # Парсим JSON
    parsed = json.loads(cleaned)

    # Подстановка прайсов (поддержка двух форматов прайс-файла)
    if has_price and price_blocks:
        if isinstance(price_blocks, dict) and 'size_blocks' in price_blocks:
            size_blocks = price_blocks.get('size_blocks', [])
            general_extras = price_blocks.get('general_extras')
        else:
            size_blocks = price_blocks
            general_extras = None
        parsed.setdefault('sections', {})['size_blocks'] = size_blocks
        if general_extras is not None:
            parsed['sections']['general_extras'] = general_extras

    return json.dumps(parsed, ensure_ascii=False, indent=2)

# ================================ ВОРКЕР ================================

def _process_one(service: dict, price_blocks, client_factory) -> Tuple[str, Optional[str]]:
    client = client_factory()
    slug = service['slug']
    try:
        json_content = generate_service_json(client, service, price_blocks)
        # финальная проверка и нормализация
        safe_json = _mini_sanitize_json(json_content)
        parsed = json.loads(safe_json)
        json_content = json.dumps(parsed, ensure_ascii=False, indent=2)

        services_dir = Path('services')
        services_dir.mkdir(exist_ok=True)
        output_file = services_dir / f"{slug}.json"
        with open(output_file, 'w', encoding='utf-8') as f:
            f.write(json_content)

        # Лёгкие валидации
        if determine_service_type(service) == 'with_price' and not parsed.get('sections', {}).get('size_blocks'):
            return slug, 'ВНИМАНИЕ: size_blocks не подставлены'
        if parsed.get('sections', {}).get('portfolio', {}).get('items'):
            if len(parsed['sections']['portfolio']['items']) != 4:
                return slug, 'ВНИМАНИЕ: portfolio != 4'
        if parsed.get('sections', {}).get('testimonials', {}).get('items'):
            if len(parsed['sections']['testimonials']['items']) != 3:
                return slug, 'ВНИМАНИЕ: testimonials != 3'

        return slug, None
    except json.JSONDecodeError as e:
        dbg = Path('services') / f"{slug}.raw.json.txt"
        with open(dbg, 'w', encoding='utf-8') as df:
            df.write(locals().get('json_content', ''))
        return slug, f'JSON ERROR: {e}'
    except Exception as e:
        return slug, f'ERROR: {e}'

# ================================== MAIN ==================================

def main():
    parser = argparse.ArgumentParser(description='Генерация JSON через OpenAI GPT‑5 (Thinking) с многопоточностью')
    parser.add_argument('--workers', type=int, default=DEFAULT_WORKERS,
                        help='Количество параллельных воркеров (по умолчанию из ENV WORKERS или 16)')
    args = parser.parse_args()

    workers = max(1, args.workers)

    print('=' * 70)
    print('МАССОВАЯ ГЕНЕРАЦИЯ JSON ДЛЯ STARPRINT (GPT‑5 Thinking)')
    print('=' * 70)
    print(f"Параллельных воркеров: {workers}")
    print()

    # Ключ
    if not API_KEY or not API_KEY.startswith('sk-'):
        print('❌ ОШИБКА: Не указан корректный OpenAI API KEY!')
        print('  Установи OPENAI_API_KEY или пропиши его в коде')
        input('Нажми Enter для выхода...')
        return

    # Базовый клиент (для проверки, далее — фабрика)
    print('🔑 Инициализация OpenAI GPT‑5...')
    try:
        base_client = openai.OpenAI(api_key=API_KEY)
    except Exception as e:
        print(f'❌ Ошибка инициализации API: {e}')
        input('Нажми Enter для выхода...')
        return

    # Данные
    print('📖 Загружаю navigation.json...')
    try:
        nav_data = load_navigation()
    except Exception as e:
        print(f'❌ Ошибка загрузки navigation.json: {e}')
        input('Нажми Enter для выхода...')
        return

    print('💰 Загружаю price-tables-base.json...')
    price_blocks = load_price_blocks()
    if price_blocks:
        try:
            if isinstance(price_blocks, dict):
                print('   ✅ Загружен комплексный прайс (size_blocks + general_extras)')
            else:
                print(f'   ✅ Загружено {len(price_blocks)} прайс-блоков')
        except TypeError:
            print('   ✅ Загружен прайс-файл')
    else:
        print('   ⚠️ Прайс-таблицы не найдены (для услуг без прайса это нормально)')

    print('📋 Извлекаю список услуг...')
    services = extract_services_from_navigation(nav_data)
    print(f'   ✅ Найдено {len(services)} услуг')
    print()

    services_dir = Path('services')
    services_dir.mkdir(exist_ok=True)

    print('=' * 70)
    print('ГЕНЕРАЦИЯ JSON (параллельно)')
    print('=' * 70)
    print()

    success_count = 0
    error_count = 0

    def client_factory():
        # отдельный клиент на воркер
        return openai.OpenAI(api_key=API_KEY)

    if workers == 1:
        # Последовательно (как «классика»)
        for i, svc in enumerate(services, 1):
            print(f"[{i}/{len(services)}] {svc['name']}")
            print(f"   URL: {svc['url']}")
            print(f"   Тип: {'С прайсом' if determine_service_type(svc) == 'with_price' else 'Без прайса'}")
            print(f"   Ручки: {'Да' if 'pakety' in svc['url'].lower() else 'Нет'}")
            slug, err = _process_one(svc, price_blocks, client_factory)
            if err:
                print(f"   ❌ {err}")
                error_count += 1
            else:
                print(f"   ✅ Сохранено: services/{slug}.json")
                success_count += 1
            if i < len(services):
                print('   ⏳ Пауза 2 сек...')
                time.sleep(2)
            print()
    else:
        # Параллельно
        with ThreadPoolExecutor(max_workers=workers) as ex:
            futures = {ex.submit(_process_one, svc, price_blocks, client_factory): svc for svc in services}
            done = 0
            for fut in as_completed(futures):
                svc = futures[fut]
                done += 1
                try:
                    slug, err = fut.result()
                    if err:
                        print(f"[{done}/{len(services)}] ❌ {svc['name']} → {err}")
                        error_count += 1
                    else:
                        print(f"[{done}/{len(services)}] ✅ {svc['name']} → services/{slug}.json")
                        success_count += 1
                except Exception as e:
                    print(f"[{done}/{len(services)}] ❌ {svc['name']} → ERROR: {e}")
                    error_count += 1

    print('=' * 70)
    print('РЕЗУЛЬТАТЫ')
    print('=' * 70)
    print(f'✅ Успешно: {success_count}')
    print(f'❌ Ошибок: {error_count}')
    print(f'📊 Всего: {len(services)}')
    print()

    if success_count > 0:
        print('🎉 Генерация завершена!')
        print()
        print('ЧТО ДЕЛАТЬ ДАЛЬШЕ:')
        print('1. Открой папку services/')
        print('2. Проверь несколько JSON файлов')
        print('3. Протестируй страницы в браузере:')
        print('   http://localhost:5500/index.html?json=services/название.json')
        print('4. Если всё ок — деплой')
    else:
        print('⚠️ Ничего не сгенерировано. Проверь ошибки выше.')

    print()
    input('Нажми Enter для выхода...')


if __name__ == '__main__':
    main()
