from fastapi import FastAPI, HTTPException, Request
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded
from pydantic import BaseModel, Field
from typing import Optional
from openai import AsyncOpenAI
from ddgs import DDGS
import json
import os
import re
import httpx
import asyncio
from dotenv import load_dotenv

load_dotenv()

limiter = Limiter(key_func=get_remote_address)
app = FastAPI(title="Food Supplier Search")
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_client() -> AsyncOpenAI:
    api_key = os.getenv("DEEPSEEK_API_KEY")
    if not api_key:
        raise HTTPException(status_code=503, detail="DEEPSEEK_API_KEY not set in .env")
    return AsyncOpenAI(api_key=api_key, base_url="https://api.deepseek.com")


def strip_html(html: str) -> str:
    html = re.sub(r'<(script|style|head)[^>]*>.*?</(script|style|head)>', '', html, flags=re.DOTALL | re.IGNORECASE)
    text = re.sub(r'<[^>]+>', ' ', html)
    text = re.sub(r'\s+', ' ', text).strip()
    return text[:4000]


async def fetch_page(url: str) -> str:
    try:
        headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept-Language': 'ru-RU,ru;q=0.9',
        }
        async with httpx.AsyncClient(timeout=8, follow_redirects=True) as client:
            resp = await client.get(url, headers=headers)
            if resp.status_code == 200:
                return strip_html(resp.text)
    except Exception:
        pass
    return ""


AGGREGATOR_DOMAINS = {
    # Маркетплейсы
    "avito.ru", "youla.ru", "ozon.ru", "wildberries.ru", "goods.ru",
    "aliexpress.com", "alibaba.com",
    # B2B каталоги и агрегаторы поставщиков
    "agroserver.ru", "tiu.ru", "blizko.ru", "prom.ua", "pulscen.ru",
    "flagma.ru", "biznet.ru", "optom.ru", "optlist.ru", "sdelki.ru",
    "all.biz", "yopt.org", "foodsuppliers.ru", "optsbyt.ru",
    "поставщики.рф", "postavshhiki.ru", "suppliers.ru",
    # Соцсети и видео
    "vk.com", "instagram.com", "facebook.com", "youtube.com", "t.me",
    # СМИ и справочники
    "wikipedia.org", "rbc.ru", "kommersant.ru", "interfax.ru",
    "2gis.ru", "yandex.ru", "google.com", "zoon.ru",
    "irecommend.ru", "otzovik.com", "flamp.ru", "yell.ru",
}


def is_aggregator(url: str) -> bool:
    try:
        from urllib.parse import urlparse
        domain = urlparse(url).netloc.lower().lstrip("www.")
        return any(domain == d or domain.endswith("." + d) for d in AGGREGATOR_DOMAINS)
    except Exception:
        return False


def _ddgs_query(q: str) -> list[dict]:
    try:
        return list(DDGS().text(q, max_results=12))
    except Exception:
        return []


async def do_search(query: str, region: str, category: str) -> list[dict]:
    queries = [
        f"поставщик {query} оптом {region}".strip(),
        f"{query} поставщик купить оптом {region}".strip(),
        f"производитель {query} {region} официальный сайт".strip(),
    ]

    # Все три запроса к DuckDuckGo — параллельно в thread pool
    batches = await asyncio.gather(
        *[asyncio.to_thread(_ddgs_query, q) for q in queries]
    )

    results = []
    seen_urls = set()
    for batch in batches:
        for r in batch:
            url = r['href']
            if url not in seen_urls and not is_aggregator(url):
                seen_urls.add(url)
                results.append(r)

    return results[:10]


class SearchRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=200)
    region: Optional[str] = Field(default="", max_length=100)
    category: Optional[str] = Field(default="", max_length=100)


@app.post("/api/search")
@limiter.limit("10/minute")
async def search_suppliers(request: Request, body: SearchRequest):
    if not body.query.strip():
        raise HTTPException(status_code=400, detail="Query cannot be empty")

    # Step 1: три запроса DuckDuckGo параллельно
    search_results = await do_search(body.query, body.region or "", body.category or "")

    if not search_results:
        raise HTTPException(status_code=404, detail="Поиск не вернул результатов. Попробуйте другой запрос.")

    # Step 2: парсим топ-6 сайтов параллельно
    top_results = search_results[:6]
    page_contents = await asyncio.gather(*[fetch_page(r['href']) for r in top_results])

    pages_content = []
    for r, content in zip(top_results, page_contents):
        entry = f"--- Сайт: {r['href']} ---\nЗаголовок: {r['title']}\nСниппет: {r.get('body', '')}"
        if content:
            entry += f"\nКонтент страницы:\n{content}"
        pages_content.append(entry)

    combined = "\n\n".join(pages_content)

    region_part = body.region or "вся Россия"
    category_part = f", категория: {body.category}" if body.category else ""

    user_prompt = (
        f'Пользователь ищет поставщиков продуктов питания: "{body.query}", '
        f'регион: {region_part}{category_part}.\n\n'
        f"Ниже — реальные данные, собранные из интернета (результаты поиска + контент сайтов):\n\n"
        f"{combined}\n\n"
        "Задача: извлечь из этих данных реальных поставщиков и вернуть JSON массив.\n"
        "Правила:\n"
        "- website: используй точный URL сайта из раздела '--- Сайт: URL ---'\n"
        "- name: название компании из контента сайта или заголовка\n"
        "- contacts: извлекай телефоны/email только если они есть в тексте; иначе пустая строка\n"
        "- description: составь на основе реального контента сайта (2-3 предложения)\n"
        "- recommendation_score: оцени 0-100 насколько сайт подходит под запрос пользователя\n"
        "- rating: оцени 1.0-5.0 на основе качества сайта и информации\n"
        "- Все текстовые поля на русском языке\n"
        "- Верни только JSON массив, без markdown, без пояснений\n\n"
        "Формат каждого объекта:\n"
        '{"id":"supplier_1","name":"","category":"","description":"","region":"","delivery_regions":[],'
        '"contacts":{"phone":"","email":"","address":""},"website":"","min_order":"","price_range":"",'
        '"certificates":[],"delivery":"","rating":0.0,"recommendation_score":0,'
        '"recommendation_reason":"","notes":""}'
    )

    try:
        # Step 3: асинхронный вызов AI
        response = await get_client().chat.completions.create(
            model="deepseek-chat",
            messages=[
                {"role": "system", "content": "Ты эксперт по рынку продуктового снабжения России. Отвечай только валидным JSON массивом. Без markdown, без пояснений."},
                {"role": "user", "content": user_prompt},
            ],
            max_tokens=6000,
        )

        text = response.choices[0].message.content.strip()

        # Strip markdown code blocks if present
        if "```" in text:
            match = re.search(r'```(?:json)?\s*(\[[\s\S]*?\])\s*```', text)
            if match:
                text = match.group(1)

        # Find JSON array in response
        array_match = re.search(r'\[[\s\S]*\]', text)
        if array_match:
            text = array_match.group(0)

        suppliers = json.loads(text)
        if not isinstance(suppliers, list):
            raise ValueError("Expected JSON array")

        suppliers.sort(key=lambda x: x.get("recommendation_score", 0), reverse=True)

        return {
            "suppliers": suppliers,
            "query": body.query,
            "region": body.region or "Вся Россия",
            "total": len(suppliers),
        }

    except json.JSONDecodeError as e:
        raise HTTPException(status_code=500, detail=f"Ошибка разбора ответа AI: {str(e)}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


app.mount("/", StaticFiles(directory="frontend", html=True), name="static")
