"""Site assignment instructions must be acknowledged per staff member."""

from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.models import Base, SiteInstructionAck
from app.services.site_service import (
    _instructions_hash,
    attach_instruction_ack,
    instructions_acknowledged_for,
)


def _session():
    engine = create_engine("sqlite:///:memory:")
    # Only the ack table is required for isolation assertions.
    SiteInstructionAck.__table__.create(bind=engine)
    return sessionmaker(bind=engine)()


def test_instruction_ack_is_per_staff_member_not_shared():
    db = _session()
    try:
        site = SimpleNamespace(
            id=501,
            assignment_instructions="Check fire exits and radio battery before duty.",
        )
        user_a = SimpleNamespace(id=11, guard_id=101)
        user_b = SimpleNamespace(id=22, guard_id=102)
        digest = _instructions_hash(site.assignment_instructions)

        assert instructions_acknowledged_for(db, user_a, site) is False
        assert instructions_acknowledged_for(db, user_b, site) is False

        # Staff A completes — row stored against A's user_id only.
        db.add(
            SiteInstructionAck(
                site_id=site.id,
                user_id=user_a.id,
                guard_id=user_a.guard_id,
                instructions_hash=digest,
                acknowledged_at=datetime.now(timezone.utc),
            )
        )
        db.commit()

        assert instructions_acknowledged_for(db, user_a, site) is True
        assert instructions_acknowledged_for(db, user_b, site) is False

        stamped_a = attach_instruction_ack(db, user_a, [site])
        assert stamped_a[0].instructions_acknowledged is True
        stamped_b = attach_instruction_ack(db, user_b, [site])
        assert stamped_b[0].instructions_acknowledged is False

        rows = db.query(SiteInstructionAck).filter(SiteInstructionAck.site_id == site.id).all()
        assert len(rows) == 1
        assert rows[0].user_id == user_a.id

        # Same site instructions remain available; Staff B acknowledges independently.
        db.add(
            SiteInstructionAck(
                site_id=site.id,
                user_id=user_b.id,
                guard_id=user_b.guard_id,
                instructions_hash=digest,
                acknowledged_at=datetime.now(timezone.utc),
            )
        )
        db.commit()

        assert instructions_acknowledged_for(db, user_a, site) is True
        assert instructions_acknowledged_for(db, user_b, site) is True
        rows = (
            db.query(SiteInstructionAck)
            .filter(SiteInstructionAck.site_id == site.id)
            .order_by(SiteInstructionAck.user_id.asc())
            .all()
        )
        assert len(rows) == 2
        assert {r.user_id for r in rows} == {user_a.id, user_b.id}
        assert all(r.instructions_hash == digest for r in rows)
    finally:
        db.close()


def test_ack_lookup_never_matches_other_user_rows():
    db = _session()
    try:
        site = SimpleNamespace(id=777, assignment_instructions="Lock all gates.")
        digest = _instructions_hash(site.assignment_instructions)
        db.add(
            SiteInstructionAck(
                site_id=site.id,
                user_id=1,
                guard_id=None,
                instructions_hash=digest,
                acknowledged_at=datetime.now(timezone.utc),
            )
        )
        db.commit()
        other = SimpleNamespace(id=2, guard_id=None)
        assert instructions_acknowledged_for(db, other, site) is False
    finally:
        db.close()
