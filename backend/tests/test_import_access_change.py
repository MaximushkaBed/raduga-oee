"""Отзыв доступа во время ожидания источника должен распространяться и на повторы импорта."""

import pytest
from sqlalchemy import select, update

from app.db import session as db
from app.db.models.accounts import Membership, Organization, User
from app.db.models.sources import ImportBatch
from app.sources import ingestion


def test_revoked_membership_cannot_read_saved_report(as_user, monkeypatch):
    if db.engine().dialect.name != "postgresql":
        pytest.skip("Для изменения членства в отдельной транзакции используется PostgreSQL")
    client = as_user("sergey")
    with db.session_factory()() as session:
        org = session.scalar(select(Organization).where(Organization.slug == "raduga-demo"))
        user = session.scalar(select(User).where(User.username == "sergey"))
        membership_id = session.scalar(
            select(Membership.id).where(Membership.organization_id == org.id, Membership.user_id == user.id)
        )
        batch_id = session.scalars(
            select(ImportBatch.id).where(ImportBatch.organization_id == org.id, ImportBatch.status == "committed")
        ).first()
    assert membership_id and batch_id

    def set_status(status):
        with db.engine().begin() as conn:
            conn.execute(update(Membership).where(Membership.id == membership_id).values(status=status))

    lock = ingestion._lock_source_and_batch

    def revoke_at_lock(session, organization, selected_batch):
        result = lock(session, organization, selected_batch)
        # Отдельная транзакция имитирует отзыв, зафиксированный к моменту получения блокировки.
        set_status("disabled")
        return result

    monkeypatch.setattr(ingestion, "_lock_source_and_batch", revoke_at_lock)
    try:
        response = client.post(f"/api/v1/organizations/raduga-demo/imports/{batch_id}/commit")
        assert response.status_code == 404
        assert "report" not in response.json()
    finally:
        set_status("active")
