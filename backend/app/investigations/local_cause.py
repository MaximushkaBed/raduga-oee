"""Предварительная локальная категория по текстам свидетельств, без доступа к БД и внешней модели."""

import math
import re
from collections import Counter
from collections.abc import Iterable, Mapping
from functools import lru_cache

# Авторские учебные примеры. Набор закреплён в версии метода, решения сотрудников его не изменяют.
_TRAINING = {
    "failure": (
        "Отказал привод гидравлического насоса",
        "Остановились для ремонта поврежденного редуктора",
        "Аварийно отключился электродвигатель пресса",
        "Потекла гидравлика требуется ремонт уплотнения",
        "Механик устранил отказ насоса",
        "Сработала защита привода из-за перегрева",
        "Заменили неисправный датчик давления",
        "Ремонт гидросистемы после утечки масла",
        "Разрыв шланга привел к падению давления",
        "Поломка привода подтверждена механиком",
    ),
    "changeover": (
        "Переналадка пресса под очередное изделие",
        "Устанавливали новую прессформу",
        "Смена оснастки перед выпуском другой партии",
        "Наладчик выставлял режим впрыска",
        "Меняли форму по производственному заданию",
        "Настройка температуры при переходе на новое изделие",
        "Переналадка линии и настройка формы",
        "Замена прессформы с последующей наладкой",
        "Переход на другую оснастку по плану",
        "Наладка пресса после смены формы",
    ),
    "material_wait": (
        "Ожидали доставки гранулята со склада",
        "Подача сырья прекратилась из-за задержки поставки",
        "Бункер опустел потребовалась дозагрузка материала",
        "Ожидание сырья для продолжения выпуска",
        "Закончились гранулы склад готовил новую партию",
        "Простой до подвоза материала в цех",
        "Пустой бункер ждали загрузки гранулята",
        "Исчерпан запас полимера на линии",
        "Низкий уровень материала в расходном бункере",
        "Пополнение запаса сырья задержалось",
    ),
    "other": (
        "Совещание персонала по распоряжению начальника",
        "Производство остановили на инструктаж по технике безопасности",
        "Персонал проходил плановую эвакуацию",
        "Остановились по организационному распоряжению смены",
        "Проводили обязательный инструктаж операторов",
        "Санитарная уборка участка по графику",
        "Оператор отсутствовал во время совещания",
        "Работу прервали для эвакуации цеха",
        "Плановая санитарная уборка рабочего места",
        "Организационная пауза на собрание смены",
    ),
}

_WORD = re.compile(r"[а-я]+")
_STOPWORDS = set(
    "после время нужно было была были вместе затем перед причина начале началу конце концу "
    "смены смене смену смена проводили проводят проводилась".split()
)
_UNCERTAIN = re.compile(
    r"\b(?:не|нет|без|или|либо|возможн\w*|предполож\w*|неясн\w*|неизвест\w*|"
    r"непонят\w*|уточня\w*|неподтвержд\w*|исправен|исправна|исправно|исключен\w*|ошибочн\w*|ложн\w*)\b|\?"
)
_CLAUSE = re.compile(r"[.;!\n]+|\b(?:однако|но)\b")
_MIN_MARGIN = math.log(3)


def _tokens(text: str) -> list[str]:
    # Короткий префикс объединяет распространённые окончания русских производственных терминов.
    return [
        word[:5]
        for word in _WORD.findall(text.casefold().replace("ё", "е"))
        if len(word) >= 4 and word not in _STOPWORDS
    ]


class CauseClassifier:
    """Мультиномиальный наивный Байес со сглаживанием Лапласа на фиксированном словаре."""

    def __init__(self, training: Mapping[str, tuple[str, ...]]) -> None:
        counts = {
            label: Counter(token for sample in examples for token in _tokens(sample))
            for label, examples in training.items()
        }
        self.vocabulary = set().union(*counts.values())
        total_docs = sum(len(examples) for examples in training.values())
        self.priors = {label: math.log(len(examples) / total_docs) for label, examples in training.items()}
        self.weights = {
            label: {
                word: math.log((words[word] + 1) / (words.total() + len(self.vocabulary))) for word in self.vocabulary
            }
            for label, words in counts.items()
        }
        self.signatures = {}
        for word in self.vocabulary:
            owners = [label for label, freq in counts.items() if freq[word]]
            if len(owners) == 1 and counts[owners[0]][word] >= 2:
                self.signatures[word] = owners[0]

    def category(self, words: list[str]) -> str | None:
        """Принимает выбор при достаточном отрыве и согласованных отличительных словах."""
        if len(set(words)) < 2:
            return None
        scores = {
            label: prior + sum(self.weights[label][word] for word in words) for label, prior in self.priors.items()
        }
        first, second, *_ = sorted(scores, key=scores.get, reverse=True)
        signatures = {self.signatures[word] for word in words if word in self.signatures}
        if scores[first] - scores[second] < _MIN_MARGIN or signatures != {first}:
            return None
        return first


@lru_cache(maxsize=1)
def _classifier() -> CauseClassifier:
    return CauseClassifier(_TRAINING)


def local_cause_hint(records: Iterable[Mapping]) -> dict:
    """Предлагает категорию только при согласии текстов. Каждая ссылка ведёт на переданную запись."""
    empty = {"status": "insufficient_evidence", "category": None, "evidence_ids": [], "method": "naive_bayes_v1"}
    model = _classifier()
    found = set()
    indicators = set()
    supporting = []
    for record in records:
        text, record_id = record.get("text"), record.get("record_id")
        if not isinstance(text, str) or not isinstance(record_id, str) or not record_id.strip():
            continue
        normalized = text.casefold().replace("ё", "е")
        if _UNCERTAIN.search(normalized):
            return empty
        for clause in _CLAUSE.split(normalized):
            words = [word for word in _tokens(clause) if word in model.vocabulary]
            if not words:
                continue
            category = model.category(words)
            if category is None:
                # Слабый фрагмент не подтверждает категорию. Признак другой причины всё же учитываем как конфликт.
                indicators.update(model.signatures[word] for word in words if word in model.signatures)
                continue
            found.add(category)
            if len(found) > 1:
                return empty
            supporting.append(record_id)
    if not found or indicators - found:
        return empty
    return {
        "status": "proposed",
        "category": found.pop(),
        "evidence_ids": list(dict.fromkeys(supporting)),
        "method": "naive_bayes_v1",
    }
