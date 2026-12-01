"""HTTP-контракты очереди остановок, карточки, оценки и команд мастера."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from app.investigations.policy import CATEGORY_TITLES


class DecisionIn(BaseModel):
    """Решение мастера; expected_version — версия решения, которую видел клиент (0 — решения не было)."""

    category: str
    comment: str | None = Field(
        default=None,
        max_length=1000,
        description="Что произошло и какие меры принял персонал, по записи автора решения.",
    )
    expected_version: int
    expected_evidence_hash: str | None = Field(
        default=None,
        pattern=r"^[0-9a-f]{64}$",
        min_length=64,
        max_length=64,
        description="Отпечаток свидетельств открытой карточки. Несовпадение даёт 409 evidence_changed.",
    )
    based_on_assessment_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=36,
        pattern=r"^[^\x00]+$",
        description="ID завершённой оценки этой остановки, выбранной клиентом. null — ручное решение. "
        "Совместимость: без поля сервер связывает решение с последней оценкой, если она завершилась успешно.",
    )

    @field_validator("comment")
    @classmethod
    def strip_comment(cls, value: str | None) -> str | None:
        return (value or "").strip() or None


class MessageReference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["controller_message"]
    record_id: str = Field(min_length=1, max_length=64)


class NoteReference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["master_note"]
    record_id: str = Field(min_length=1, max_length=64)
    revision: int = Field(ge=1)


ProposalReference = Annotated[MessageReference | NoteReference, Field(discriminator="kind")]


class ProposalIn(BaseModel):
    """Автор выбирает категорию и может сослаться на конкретные свидетельства из карточки."""

    model_config = ConfigDict(extra="forbid")
    category: str
    comment: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000, pattern=r"^[^\x00]+$")]
        | None
    ) = None
    evidence: list[ProposalReference] = Field(default_factory=list, max_length=100)

    @field_validator("category")
    @classmethod
    def known_category(cls, value: str) -> str:
        if value not in CATEGORY_TITLES:
            raise ValueError("Выберите категорию причины остановки.")
        return value


class ProposedMessage(MessageReference):
    text: str


class ProposedNote(NoteReference):
    text: str


class ProposalOut(BaseModel):
    """Ссылки и тексты выбранных записей на момент предложения."""

    id: str
    category: str
    comment: str | None
    evidence: list[Annotated[ProposedMessage | ProposedNote, Field(discriminator="kind")]]
    author: str
    author_roles: list[str] | None = Field(description="Роли на станке при подаче; null у прежних записей.")
    withdrawn_at: str | None
    can_withdraw: bool
    created_at: str


class NoteIn(BaseModel):
    """Новое наблюдение мастера: интервал внутри смены (время со смещением) и текст."""

    shift_id: str
    start: datetime
    end: datetime
    comment: str = Field(max_length=1000)


class NoteRevisionIn(BaseModel):
    """Новая версия своей заметки; не заданные start / end берутся из прежней версии."""

    comment: str = Field(max_length=1000)
    start: datetime | None = None
    end: datetime | None = None
    expected_revision: int


class DecisionOut(BaseModel):
    """Действующая версия решения, автор и оценка, доступная при подтверждении."""

    id: str
    revision: int
    category: str
    category_title: str
    comment: str | None
    author: str
    created_at: str
    based_on_assessment_id: str | None


class ShiftInvariants(BaseModel):
    """Простой и OEE рассчитаны по производственным фактам смены."""

    stop_seconds: float
    oee: float | None


class StopAllocation(BaseModel):
    """Категории до и после принятой ревизии и учтённые секунды этой остановки."""

    from_category: Literal["pending", "failure", "changeover", "material_wait", "other"]
    to_category: Literal["failure", "changeover", "material_wait", "other"]
    seconds: float


class DecisionResult(BaseModel):
    """Ревизия команды может отличаться от текущей при повторе с ключом идемпотентности."""

    decision: DecisionOut
    applied_revision: int
    allocation: StopAllocation
    replayed: bool
    pending_count: int
    downtime_by_category_seconds: dict[str, float]
    invariants: ShiftInvariants


class NoteResult(BaseModel):
    """Идентификатор версии и общий для версий идентификатор свидетельства."""

    note_id: str
    record_id: str
    revision: int


class AssessmentLinks(BaseModel):
    """Адрес карточки остановки, где появятся вывод и его основания."""

    event: str


AssessmentStatus = Literal["running", "proposed", "needs_clarification", "insufficient_evidence", "error"]


class AssessmentAccepted(BaseModel):
    """Новое задание, уже выполняемое или сохранённый результат при открытии панели."""

    assessment_id: str
    status: AssessmentStatus
    links: AssessmentLinks


class AssessmentError(BaseModel):
    """Ошибка исполнения. Код invalid_snapshot означает, что сохранённый вход не удалось прочитать перед вызовом модели."""

    code: str | None
    message: str | None


class AssessmentOut(BaseModel):
    """Вывод, ссылки на переданные записи и проверка актуальности набора свидетельств."""

    id: str
    status: AssessmentStatus
    category: str | None
    category_title: str | None
    explanation: str | None
    evidence_ids: list[str]
    conflict: bool | None
    provider: str
    model: str
    served_model: str | None
    prompt_version: str
    error: AssessmentError | None
    created_at: str
    finished_at: str | None
    stale: bool


class EventRow(BaseModel):
    """Производственный факт остановки и текущее состояние её разбора."""

    id: str
    record_id: str
    shift_id: str
    shift: str
    machine: str
    start: str
    end: str
    duration_seconds: float
    active_proposal_count: int
    review_status: Literal["pending", "confirmed", "needs_clarification", "needs_review"]
    assessment: AssessmentOut | None
    decision: DecisionOut | None


class EventQueue(BaseModel):
    """Остановки после фильтра по источнику, смене и правам на станки."""

    data: list[EventRow]
    total: int


class ControllerEvidence(BaseModel):
    """Момент и текст сообщения, которое контроллер записал во время остановки."""

    record_id: str
    kind: Literal["controller_message"]
    source_schema: Literal["messages"] = Field(alias="schema")
    origin: Literal["import"]
    time: str
    text: str


class NoteEvidence(BaseModel):
    """Действующая версия наблюдения, пересекающего остановку."""

    record_id: str
    kind: Literal["master_note"]
    source_schema: Literal["notes"] = Field(alias="schema")
    origin: Literal["import", "user"]
    note_id: str
    start: str
    end: str
    text: str
    revision: int
    author: str | None
    created_at: str | None
    editable: bool


class EventPermissions(BaseModel):
    """Доступные текущему пользователю действия для станка остановки."""

    propose: bool
    decide: bool
    ask_ai: bool
    raw_read: bool


class StateOut(BaseModel):
    """Отрезок состояния; для открытого интервала конец соответствует горизонту наблюдения."""

    record_id: str
    start: str
    end: str
    state: Literal["RUN", "STOP", "BREAK", "NO_SIGNAL"]
    open: bool


class SimilarStop(BaseModel):
    """Подтверждённый прошлый случай с совпавшим сообщением контроллера."""

    event_id: str
    shift_id: str
    shift: str
    start: datetime
    matched_message: str
    category: str
    category_title: str
    revision: int
    comment: str | None


class RepairOrderOut(BaseModel):
    """Поручение ремонтной службе, связанное с конкретной версией причины."""

    event_id: str
    decision_revision: int
    version: Literal[1, 2, 3]
    assigned_by: str
    assigned_at: datetime
    assignee: str | None
    accepted_at: datetime | None
    closed_at: datetime | None
    result: str | None
    repair_seconds: float | None
    can_accept: bool
    can_close: bool


class LocalCauseProposal(BaseModel):
    """Локальная гипотеза со ссылками на записи из доступного интервала остановки."""

    status: Literal["proposed"]
    category: Literal["failure", "changeover", "material_wait", "other"]
    evidence_ids: list[str] = Field(min_length=1)
    method: Literal["naive_bayes_v1"]


class NoLocalCause(BaseModel):
    """Если записи не дают согласованного основания, у подсказки нет категории и ссылок."""

    status: Literal["insufficient_evidence"]
    category: None
    evidence_ids: list[str] = Field(max_length=0)
    method: Literal["naive_bayes_v1"]


class EventDetail(EventRow):
    """Карточка остановки со свидетельствами, историей решений и доступными действиями."""

    source: str
    product: str
    shift_start: datetime
    shift_end: datetime
    evidence_hash: str
    local_cause_hint: Annotated[LocalCauseProposal | NoLocalCause, Field(discriminator="status")]
    evidence: list[Annotated[ControllerEvidence | NoteEvidence, Field(discriminator="kind")]]
    states: list[StateOut]
    proposals: list[ProposalOut]
    decision_history: list[DecisionOut]
    assessment_history: list[AssessmentOut]
    version: int
    permissions: EventPermissions
    repairs: list[RepairOrderOut]
    can_assign_repair: bool


class RepairCommand(BaseModel):
    """Действие над прочитанной версией поручения. Итог обязателен только при закрытии."""

    model_config = ConfigDict(extra="forbid")
    action: Literal["assign", "accept", "close"]
    expected_version: int = Field(ge=0, le=2)
    result: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000, pattern=r"^[^\x00]+$")]
        | None
    ) = None

    @model_validator(mode="after")
    def valid_transition(self):
        """Каждое действие соответствует единственной предыдущей версии."""
        if self.expected_version != ("assign", "accept", "close").index(self.action):
            raise ValueError("Действие не соответствует ожидаемой версии.")
        if (self.action == "close") != (self.result is not None):
            raise ValueError("Укажите результат только при закрытии поручения.")
        return self
