"""Учебная организация с недоступной для входа учёткой мастера и исходными файлами выбранной смены."""

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.accounts.dependencies import org_context
from app.core.errors import not_found
from app.db.crud import accounts as accounts_crud
from app.db.crud import demo as demo_crud
from app.db.models.demo import DemoSession
from app.db.models.shifts import StopEvent
from app.db.models.sources import RawRecord
from app.demo.tours import datasets
from app.sources import ingestion


def provision(db: Session, session_id: str, author: str, dataset: datasets.Dataset) -> tuple[str, str, str]:
    """Подготовить копию в транзакции вызывающего кода, включая оба шага штатного импорта."""
    org, actor, member, source = demo_crud.create_workspace(db, session_id, author, dataset.tour, dataset.machine)
    if isinstance(dataset, datasets.ShiftDataset):
        files = datasets.files(dataset)
        # Штатные commit импорта завершают только savepoint: сбой откатывает всю личную копию.
        with Session(
            bind=db.connection(), join_transaction_mode="create_savepoint", expire_on_commit=False
        ) as importing:
            batch = ingestion.create_preview(importing, org, source, files, actor.id)
            if not batch.report["can_commit"] or batch.checksum != dataset.checksum:
                raise datasets.DatasetUnavailable("Учебный набор не прошёл проверку.")
            ingestion.commit_batch(importing, org, source, batch)
    source.kind = "demo"
    db.flush()
    return org.id, source.id, member.id


def local_context(db: Session, tour: DemoSession) -> OrgContext:
    """Внутреннее членство используется только после проверки владельца демосессии."""
    org = accounts_crud.get_organization(db, tour.workspace_id)
    member = accounts_crud.get_membership(db, tour.membership_id)
    return org_context(org.slug, accounts_crud.get_user(db, member.user_id), db)


def target(db: Session, tour: DemoSession) -> StopEvent:
    """Карточка показывает целевую остановку версии сценария в личной копии."""
    dataset = datasets.BY_VERSION[tour.dataset_version]
    if not isinstance(dataset, datasets.ShiftDataset):
        raise not_found("Событие не найдено.")
    return demo_crud.training_stop(db, tour.workspace_id, tour.source_id, dataset.event_record)


def signal_gap(db: Session, tour: DemoSession) -> RawRecord:
    """Единственная исходная строка потери связи в личной копии версии advanced/S10-v1."""
    return demo_crud.gap_record(db, tour.workspace_id, tour.source_id)
