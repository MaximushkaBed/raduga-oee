"""Small, offline supervised baseline. Each source is classified independently."""

from functools import lru_cache

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline

MODEL = "char-tfidf-logreg-ru-v1"
LABELS = {
    "failure": "Поломка",
    "material_wait": "Ожидание сырья",
    "changeover": "Переналадка",
    "other": "Иное",
}
TRAINING = {
    "failure": [
        "Давление масла ниже допуска",
        "Падает давление контура",
        "Ремонт течи гидравлики",
        "Течь устранили заменой шланга",
        "Защита гидронасоса отключила привод",
        "Авария двигателя",
        "Поломан привод",
    ],
    "material_wait": [
        "Уровень материала в бункере низкий",
        "Пустой бункер",
        "Мало сырья",
        "Ожидание материала со склада",
        "Привезли гранулы со склада",
        "Ждали пока подвезут гранулу",
        "Нет подачи полимера",
    ],
    "changeover": [
        "Замена пресс-формы",
        "Сняли форму для смены изделия",
        "Налаживали оснастку",
        "Сменили форму и проверили отливку",
        "Переналадка линии",
        "Настройка под другое изделие",
    ],
    "other": [
        "Пересчёт тары",
        "Проверка тары по запросу ОТК",
        "Плановая уборка участка",
        "Организационная пауза",
        "Обучение оператора",
        "Инвентаризация готовых изделий",
    ],
}


@lru_cache
def classifier():
    pairs = [(text, cat) for cat, texts in TRAINING.items() for text in texts]
    model = make_pipeline(
        TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), sublinear_tf=True),
        LogisticRegression(C=12, class_weight="balanced", random_state=7),
    )
    return model.fit([text for text, _ in pairs], [cat for _, cat in pairs])


def assess(records):
    model = classifier()
    predictions = set()
    parts = []
    for row in records:
        text = row.get("message") or row["comment"]
        scores = model.predict_proba([text])[0]
        category = model.classes_[scores.argmax()] if max(scores) >= 0.40 else None
        if category:
            predictions.add(category)
        parts.append(f"«{text}» — {LABELS.get(category, 'мало признаков')}.")
    conflict = len(predictions) > 1
    category = next(iter(predictions)) if len(predictions) == 1 else None
    status = (
        "proposed"
        if category
        else ("needs_clarification" if conflict else "insufficient_evidence")
    )
    return {
        "model": MODEL,
        "status": status,
        "conflict": conflict,
        "category": category,
        "explanation": " ".join(parts)[:700] or "Для остановки нет записей.",
        "evidence_ids": [r["record_id"] for r in records],
    }
