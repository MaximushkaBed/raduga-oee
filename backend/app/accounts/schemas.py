"""HTTP-контракты пользователей, назначений и приглашений."""

from pydantic import BaseModel, Field


class LoginIn(BaseModel):
    """Логин и пароль личной учётной записи."""

    username: str
    password: str


class AssignmentIn(BaseModel):
    """Назначение роли: scope_type — organization / area / machine; scope_ids — slug участков или станки."""

    role: str
    scope_type: str
    scope_ids: list[str] = []


class AssignmentsIn(BaseModel):
    """Полный новый набор назначений участника; expected_revision — версия, которую видел клиент."""

    assignments: list[AssignmentIn]
    expected_revision: int


class InvitationIn(BaseModel):
    """Приглашение с заранее заданными назначениями и необязательной подписью."""

    assignments: list[AssignmentIn]
    label: str | None = Field(default=None, max_length=128)


class AcceptIn(BaseModel):
    """Токен приглашения из ссылки."""

    token: str


class AcceptNewIn(BaseModel):
    """Токен приглашения и данные новой личной учётной записи."""

    token: str
    username: str = Field(max_length=64)
    display_name: str = Field(max_length=128)
    password: str = Field(max_length=256)
