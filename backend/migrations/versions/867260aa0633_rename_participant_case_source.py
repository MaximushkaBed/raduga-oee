"""Единое название выданных CSV на ранее заполненных демонстрационных стендах."""

import sqlalchemy as sa
from alembic import op

revision = "867260aa0633"
down_revision = "047a381f71b6"
branch_labels = None
depends_on = None


def _rename(old: str, new: str) -> None:
    sources = sa.table(
        "data_sources", sa.column("organization_id"), sa.column("slug"), sa.column("kind"), sa.column("title")
    )
    orgs = sa.table("organizations", sa.column("id"), sa.column("slug"))
    op.execute(
        sources.update()
        .where(
            sources.c.organization_id.in_(
                sa.select(orgs.c.id).where(orgs.c.slug.in_(("raduga-demo", "raduga-demo-roles")))
            ),
            sources.c.slug == "training-01",
            sources.c.kind == "import",
            sources.c.title == old,
        )
        .values(title=new)
    )


def upgrade() -> None:
    """Меняет только стандартное название источника двух демонстрационных организаций."""
    _rename("Учебный набор", "Данные кейса · S01–S10")


def downgrade() -> None:
    """Возвращает прежнее название при откате стенда."""
    _rename("Данные кейса · S01–S10", "Учебный набор")
