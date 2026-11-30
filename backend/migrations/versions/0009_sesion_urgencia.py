"""`planning_sessions.urgencia`: la sesión se abrió por la vía rápida de urgencia.

La marca la pone el guardado y nunca se quita: sirve para que «Reanudar» sepa
dónde abrir la sesión y para listar las urgencias sin paciente. Las filas
existentes quedan en falso. `init_db` llama a `create_all` antes de migrar: en
una base nueva la columna ya existe, así que se comprueba.

Revision ID: 0009_sesion_urgencia
Revises: 0008_avatar_y_onboarding
Create Date: 2026-11-30
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy import inspect

revision = "0009_sesion_urgencia"
down_revision = "0008_avatar_y_onboarding"
branch_labels = None
depends_on = None

_TABLE = "planning_sessions"
_COLUMN = "urgencia"


def _tiene_columna() -> bool:
    return any(c["name"] == _COLUMN for c in inspect(op.get_bind()).get_columns(_TABLE))


def upgrade() -> None:
    if not _tiene_columna():
        with op.batch_alter_table(_TABLE) as batch:
            batch.add_column(sa.Column(_COLUMN, sa.Boolean(), nullable=False,
                                       server_default=sa.false()))


def downgrade() -> None:
    if _tiene_columna():
        with op.batch_alter_table(_TABLE) as batch:
            batch.drop_column(_COLUMN)
