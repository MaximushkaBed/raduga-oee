"""HTTP-контракты производственных отчётов и подписки на их обновления."""

from datetime import UTC, date, datetime
from typing import Literal, Self

from pydantic import AwareDatetime, BaseModel, Field, computed_field, field_validator, model_validator

from app.investigations.schemas import RepairOrderOut
from app.shifts.cycle_modes import CycleModes, UnavailableCycleModes
from app.shifts.metrics import ObservedOee, UnavailableObservedOee


class StreamTarget(BaseModel):
    """В одном соединении клиент следит за одним объектом открытого экрана."""

    shift_id: str | None = Field(default=None, min_length=1)
    event_id: str | None = Field(default=None, min_length=1)
    repair_event_id: str | None = Field(default=None, min_length=1)
    run_id: str | None = Field(default=None, min_length=1)

    queue_source: str | None = Field(default=None, min_length=1)
    queue_shift: str | None = Field(default=None, min_length=1)
    queue_date: date | None = None

    @model_validator(mode="after")
    def one_resource(self) -> Self:
        """У каждого события SSE есть одна карточка, которую клиент может перечитать."""
        if (
            sum(
                value is not None
                for value in (self.shift_id, self.event_id, self.repair_event_id, self.run_id, self.queue_source)
            )
            != 1
        ):
            raise ValueError("Укажите один из параметров shift_id, event_id, repair_event_id, run_id или queue_source.")
        if (self.queue_shift or self.queue_date) and not self.queue_source:
            raise ValueError("Фильтры очереди требуют queue_source.")
        return self


class TimeWindow(BaseModel):
    """Границы выборки по времени станка задаются с часовым поясом."""

    start: AwareDatetime | None = None
    end: AwareDatetime | None = None

    @field_validator("start", "end")
    @classmethod
    def utc_boundary(cls, value: datetime | None) -> datetime | None:
        """PostgreSQL сравнивает границы в UTC. Смещение крайней даты может вывести её за диапазон."""
        try:
            return value.astimezone(UTC) if value is not None else None
        except OverflowError:
            raise ValueError("Дата выходит за допустимый диапазон UTC.") from None

    @model_validator(mode="after")
    def check_order(self) -> Self:
        """Перевёрнутый или пустой интервал — ошибка параметров запроса."""
        if self.start is not None and self.end is not None and self.end <= self.start:
            raise ValueError("Конец интервала должен быть позже начала.")
        return self


class CyclePageQuery(TimeWindow):
    """Курсор — последний выданный номер цикла внутри выбранной смены."""

    cursor: int = Field(default=0, ge=0, le=2147483647)
    limit: int = Field(default=100, ge=1, le=500)


class CycleOut(BaseModel):
    """Подтверждённое завершение цикла и выпуск в штуках."""

    no: int
    end: AwareDatetime
    duration_s: float
    produced: int


class CyclePage(BaseModel):
    """Продолжение отсутствует, если в текущем снимке данных страница последняя."""

    data: list[CycleOut]
    next_cursor: int | None


class EpisodeOut(BaseModel):
    """Границы непрерывной серии и потери относительно норматива."""

    index: int
    start: AwareDatetime
    end: AwareDatetime
    first_cycle_no: int
    last_cycle_no: int
    cycles: int
    produced: int
    avg_duration_s: float
    ideal_cycle_s: float
    loss_seconds: float
    loss_units: float


class EpisodeList(BaseModel):
    """Полные эпизоды, пересекающие окно, и правило их обнаружения."""

    data: list[EpisodeOut]
    method: str


class AccountingReceipt(BaseModel):
    """Номер и время положительного ответа принимающей системы для данного сменного итога."""

    reference: str = Field(min_length=1)
    accepted_at: AwareDatetime


class AccountingSummary(BaseModel):
    """Готовность сменного факта и распределение STOP по проверенным причинам. Обмен пока не подключён."""

    readiness: Literal["open", "incomplete", "needs_review", "ready"]
    pending_events: int
    confirmed_counts: dict[str, int] = Field(
        default_factory=dict,
        description="Число остановок смены по актуальной подтверждённой категории. Отсутствующая категория означает ноль.",
    )
    downtime_by_category_seconds: dict[str, float]
    receipt: AccountingReceipt | None = None

    @computed_field
    @property
    def exchange_status(self) -> Literal["not_connected", "accepted"]:
        """Принятие может подтвердить только квитанция. Действующий отчёт пока не получает её от 1С."""
        return "accepted" if self.receipt is not None else "not_connected"


class ShiftAnalysisReport(BaseModel, extra="allow"):
    """Разбор смены сохраняет существующие поля отчёта и добавляет проверенный итог для учёта."""

    accounting: AccountingSummary
    observed_period: ObservedOee | UnavailableObservedOee | None
    cycle_modes: CycleModes | UnavailableCycleModes


class ImportedFile(BaseModel):
    """Ссылка на подтверждённый пакет и тип схемы, определённый по заголовку CSV."""

    batch_id: str
    schema_type: str
    filename: str
    readable_records: int | None
    status: Literal["committed"] = "committed"


class SignalInterval(BaseModel):
    """Конец открытого интервала ограничен моментом последнего известного факта."""

    start: AwareDatetime
    end: AwareDatetime
    open: bool


class SignalWarning(BaseModel):
    """Потеря связи и основание для перехода к карточке смены."""

    shift_id: str
    shift: str
    machine: str
    no_signal_seconds: float
    coverage: float | None
    quality_scope: str | None
    intervals: list[SignalInterval]


class SourceProduction(BaseModel):
    """Сводка по сменам станков из производственной области пользователя."""

    shift_count: int
    machine_count: int
    signal_warnings: list[SignalWarning]


class SourceDetail(BaseModel):
    """Метаданные источника и разрешённые сведения о строках CSV и работе станков."""

    slug: str
    title: str
    kind: str
    files: list[ImportedFile]
    duplicate_records: int | None
    records_by_schema: dict[str, int] | None
    production: SourceProduction | None


class CorrelationMetric(BaseModel):
    """Показатель строки и столбца матрицы."""

    key: str
    title: str
    unit: str


class CorrelationCell(BaseModel):
    """Коэффициент пары показателей по сменам, где известны оба."""

    r: float | None = Field(description="Коэффициент Пирсона от -1 до 1; null — см. reason.")
    n: int = Field(description="Число смен, по которым посчитан коэффициент.")
    reason: Literal["too_few_shifts", "constant"] | None
    definitional: bool = Field(description="Пара связана расчётной формулой, высокая связь ожидаема.")


class CorrelationShift(BaseModel):
    """Исходные показатели смены для матрицы или причины её исключения."""

    shift_id: str
    shift: str
    machine: str
    date: str
    values: dict[str, float | None] | None
    excluded_reasons: list[str]


class CorrelationReport(BaseModel):
    """Матрица корреляций показателей полных смен источника; cells[i][j] — пара metrics[i] и metrics[j]."""

    source: str
    machine: str | None
    machines: list[str] = Field(description="Станки источника в области пользователя — для выбора фильтра.")
    method: Literal["pearson"]
    min_shifts: int
    shifts_used: int
    shifts_excluded: int
    excluded_reasons: dict[str, int] = Field(description="Код причины неполноты → число смен с этой причиной.")
    metrics: list[CorrelationMetric]
    cells: list[list[CorrelationCell]]
    shifts: list[CorrelationShift] | None = Field(default=None, description="Исходные смены при include_shifts=true.")


SearchKind = Literal["machine", "shift", "event", "scenario"]


class SearchQuery(BaseModel):
    """Фильтры поиска страницы. Курсор указывает на ранее видимый результат того же запроса."""

    q: str = Field(
        min_length=1,
        max_length=200,
        pattern=r"^[^\x00]+$",
        description="Код или буквальная подстрока. В названиях и свидетельствах слова также ищутся по русским словоформам.",
    )
    source: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[^\x00]+$")
    kind: SearchKind | None = None
    machine: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[^\x00]+$")
    cursor: str | None = Field(default=None, pattern=r"^(machine|shift|event|scenario)\.[A-Za-z0-9-]{1,36}$")
    limit: int = Field(default=20, ge=1, le=100)

    @field_validator("q")
    @classmethod
    def strip_query(cls, value: str) -> str:
        """Пробельный запрос не должен открывать перечень всех объектов."""
        if not value.strip():
            raise ValueError("Введите поисковый запрос.")
        return value.strip()


class SearchItem(BaseModel):
    """Ссылка на конкретный доступный объект и поле, по которому он попал в выдачу."""

    kind: SearchKind
    id: str
    title: str
    machine: str
    source: str | None
    matched_field: str
    snippet: str
    link: str


class SearchData(BaseModel):
    items: list[SearchItem]
    counts: dict[SearchKind, int]
    total: int
    next_cursor: str | None


class SearchResponse(BaseModel):
    data: SearchData


class HistoryPart(BaseModel):
    """Отрезок ленты состояний смены в секундах от её начала."""

    state: str
    from_s: float
    to_s: float


class HistoryShift(BaseModel):
    """Смена станка в истории: итог, лента от начала смены и средний цикл по 15-минутным ячейкам."""

    shift_id: str
    shift: str
    date: str
    product: str
    start: str
    end: str
    complete: bool
    open: bool
    incomplete_reasons: list[str]
    good: int | None
    target_good: int
    fulfillment: float | None
    oee: float | None
    stop_seconds: float
    no_signal_seconds: float
    ideal_cycle_s: float
    timeline: list[HistoryPart]
    cycle_bins: list[float | None] = Field(description="Средний цикл в ячейке, с; null — циклов не было.")


class HourStats(BaseModel):
    """Час смены по всем сменам станка: секунды состояний и в скольких сменах они были."""

    hour: int
    run_seconds: float
    stop_seconds: float
    no_signal_seconds: float
    stop_shifts: int
    no_signal_shifts: int


class HistoryFinding(BaseModel):
    """Повторяющаяся закономерность по часам смены — не причина; число смен рядом."""

    state: Literal["STOP", "NO_SIGNAL"]
    from_hour: int
    to_hour: int
    share: float = Field(description="Доля минут состояния за все смены, пришедшаяся на окно часов.")
    shifts_in_window: int
    shift_ids: list[str] = Field(description="Доступные смены с этим состоянием в найденном окне часов.")
    shifts_with_state: int
    shifts_total: int


class StopCauseTotal(BaseModel):
    """Подтверждённые случаи одной категории на станке в выбранном источнике."""

    event_count: int = 0
    planned_stop_seconds: float = 0
    shift_ids: list[str] = Field(default_factory=list, description="Смены с подтверждённой причиной в порядке начала.")


class MachineStopCauses(BaseModel):
    """Последние решения по остановкам выбранного станка и объём оставшегося разбора."""

    by_category: dict[str, StopCauseTotal]
    pending_events: int = Field(description="Закрытые остановки без решения или с решением на пересмотре.")


class MachineHistory(BaseModel):
    """История станка в источнике: смены, разбивка по часам смены, находки и профиль цикла (медиана по сменам)."""

    machine: str
    source: str
    machines: list[str]
    hours: int
    cycle_bin_minutes: int
    shifts: list[HistoryShift]
    by_hour: list[HourStats]
    repairs: list[RepairOrderOut]
    stop_causes: MachineStopCauses
    findings: list[HistoryFinding]
    cycle_profile: list[float | None]


class SuggestedCheck(BaseModel, extra="forbid"):
    """Проверка в конкретной смене. Тип проверки задаёт экран, на который ведёт ссылка."""

    action: Literal["stops", "signal", "output", "timeline"]
    shift: str


class MachineCheckBasis(BaseModel):
    """Показания выбранной смены на момент запроса. Из них интерфейс подписывает основание проверки."""

    open: bool
    complete: bool
    good: int | None
    target_good: int
    rejected: int | None
    stop_seconds: float
    no_signal_seconds: float
    pending_events: int


class MachineCheck(SuggestedCheck):
    """Внутренний идентификатор ссылки подставляет сервер из разрешённого снимка."""

    shift_id: str
    basis: MachineCheckBasis


class MachineExplanation(BaseModel):
    """Разовое пояснение к наблюдаемым сменам станка с проверенными ссылками."""

    explanation: str
    checks: list[MachineCheck]
    shifts_considered: int
    model: str


class DashboardTotals(BaseModel):
    """Ряд KPI дашборда. OEE, выполнение и брак — только по полным сменам; неизвестное — null, а не 0."""

    shifts: int
    complete_shifts: int
    oee: float | None = Field(description="OEE полных смен, взвешенный по плановому времени.")
    fulfillment: float | None = Field(description="Сумма годных к сумме заданий полных смен.")
    reject_share: float | None = Field(description="Брак к выпуску полных смен.")
    stop_seconds: float = Field(description="Простой (STOP в плановое время) всех смен.")
    unreviewed_stop_seconds: float = Field(description="Часть простоя без решения мастера и без предложения ИИ.")
    ai_stop_seconds: float = Field(
        description="Часть простоя, где причина — только предложение ИИ, без решения мастера."
    )
    no_signal_seconds: float = Field(description="Интервалы без связи — неизвестно, а не простой.")


class DashboardCause(BaseModel):
    """Строка Pareto: категория причины и откуда она — решение мастера, предложение ИИ или не разобрано."""

    category: str
    title: str
    origin: Literal["master", "ai", "unreviewed"]
    seconds: float
    events: int
    shift_ids: list[str]
    share: float | None
    cumulative_share: float | None


class DashboardPareto(BaseModel):
    total_seconds: float
    items: list[DashboardCause]


class DashboardShift(BaseModel):
    """Смена для тренда и строки тепловой карты (секунды по часам смены от её начала)."""

    shift_id: str
    shift: str
    machine: str
    date: str
    complete: bool
    open: bool
    incomplete_reasons: list[str]
    oee: float | None
    fulfillment: float | None
    stop_seconds: float
    no_signal_seconds: float
    stop_by_hour: list[float]
    no_signal_by_hour: list[float]


class DashboardMachine(DashboardTotals):
    """Карточка станка: его итоги, главные причины и закономерности по часам смены."""

    machine: str
    top_causes: list[DashboardCause]
    findings: list[HistoryFinding]


class UnreviewedStop(BaseModel):
    """Слагаемое неразобранного простоя. Без доступной карточки можно открыть смену."""

    shift_id: str
    shift: str
    machine: str
    start: AwareDatetime
    end: AwareDatetime | None
    planned_seconds: float
    event_id: str | None


class AnalyticsDashboard(BaseModel):
    """Дашборд «Аналитика» по источнику (и станку): итоги, причины, часы, тренд, станки."""

    source: str
    machine: str | None
    machines: list[str] = Field(description="Станки источника в области пользователя — для выбора фильтра.")
    hours: int = Field(description="Число часов смены — ширина тепловой карты.")
    totals: DashboardTotals
    unreviewed_stops: list[UnreviewedStop] | None = Field(
        default=None, description="При include_unreviewed — интервалы строки «Не разобрано»."
    )
    pareto: DashboardPareto
    shifts: list[DashboardShift]
    machine_cards: list[DashboardMachine]


ScreenCheckAction = Literal["timeline", "stops", "output", "signal", "episode", "cause", "finding"]


class ScreenCheckChoice(BaseModel, extra="forbid"):
    """Выбор модели из перечня проверок снимка: действие и ссылка ref из того же перечня."""

    action: ScreenCheckAction
    ref: str


class ScreenCheck(ScreenCheckChoice):
    """Проверка с подставленными сервером ссылкой и числами. Модель задаёт только action и ref."""

    title: str = Field(description="Подпись объекта проверки: смена, эпизод, причина или закономерность.")
    machine: str
    shift: str
    shift_id: str
    episode: int | None = Field(default=None, description="Номер эпизода замедления (с 1) для action=episode.")
    basis: dict[str, bool | int | float | None] = Field(
        description="Посчитанные сервером показатели, на которых модель выбрала проверку."
    )


class ScreenExplanation(BaseModel):
    """Разовое пояснение ИИ к экрану (день, смена, аналитика) с проверенными ссылками."""

    kind: Literal["day", "shift", "analytics"]
    explanation: str
    checks: list[ScreenCheck]
    machines: list[str] = Field(description="Станки, данные которых получила модель.")
    shifts_considered: int
    model: str


class RecoveryCondition(BaseModel, extra="forbid"):
    """Процент возврата подтверждённого STOP и сокращения превышения цикла над нормативом."""

    stop_percent: float = Field(ge=0, le=100, allow_inf_nan=False)
    pace_percent: float = Field(ge=0, le=100, allow_inf_nan=False)


class RecoveryPair(BaseModel, extra="forbid"):
    """Два пользовательских варианта в порядке отображения."""

    variants: tuple[RecoveryCondition, RecoveryCondition]


class RecoveryResult(RecoveryCondition):
    """Ожидаемый выпуск при заданных условиях одной смены."""

    recovered_stop_seconds: float
    target_cycle_s: float | None
    produced: float
    good: float
    remaining_good: float


class RecoveryReport(BaseModel):
    """Общие основания и результаты вариантов, рассчитанные по одной версии исходных данных."""

    target_good: int
    original_good: int
    ideal_cycle_s: float
    active_cavities: int
    good_share: float
    confirmed_stop_seconds: float
    slow_cycle_s: float | None
    variants: tuple[RecoveryResult, RecoveryResult]


class AnalyticsReport(BaseModel):
    """Отчёт ИИ по аналитике: факты сервера (единицы экрана) и текст модели, где каждое число из фактов."""

    source: str
    machine: str | None
    generated_at: str
    model: str
    facts: dict = Field(description="Итоги, причины, часы, смены и станки — из GET analytics/dashboard.")
    narrative: dict = Field(description="Разделы текста: summary, totals, causes, timing, trend, machines, actions.")


class OutlookShift(BaseModel):
    shift: str
    shift_id: str
    date: str
    complete: bool
    good: int | None
    target_good: int


class OutlookPlan(BaseModel):
    """Следующая смена — допущение (assumed=true): как последняя смена станка, через обычный интервал."""

    date: str
    start: str
    end: str
    target_good: int
    assumed: bool


class OutlookForecast(BaseModel):
    plan_delta_good: int | None = Field(
        description="Прогноз годных минус положительное задание, шт. Без задания — null."
    )
    shortfall_warning: bool | None
    predicted_good: int
    range_low: int
    range_high: int
    n_observations: int
    fulfillment: float | None
    fulfillment_low: float | None
    fulfillment_high: float | None
    slope_per_shift: float = Field(description="Наклон тренда годных, шт за смену: знак — растёт или падает.")
    inputs: list[str]
    excluded_incomplete: list[str]
    model: str


class MachineOutlook(BaseModel):
    machine: str
    product: str
    history: list[OutlookShift]
    next: OutlookPlan | None
    forecast: OutlookForecast | None
    reason: str | None = Field(description="Почему прогноза нет (мало полных смен) — вместо нуля.")


class OutlookReport(BaseModel):
    """Прогноз следующей смены по фактическим сменам каждого станка источника."""

    source: str
    machine: str | None
    machines: list[MachineOutlook]
