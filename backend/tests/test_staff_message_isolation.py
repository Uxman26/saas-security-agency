"""Staff chats and shift lists stay limited to the signed-in staff member."""

from __future__ import annotations

from datetime import date

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import get_password_hash
from app.database import Base, get_db
from app.main import app
from app.models import (
    AppNotification,
    Assignment,
    Company,
    Guard,
    PortalMessage,
    PortalMessageThread,
    Role,
    Site,
    User,
)
from app.services.company_login_id_service import ensure_company_login_id
from app.services.module_service import ensure_app_modules
from app.services.role_service import ensure_roles_for_company

DAY = date(2026, 12, 30)


@pytest.fixture()
def world():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False)
    db = Session()
    ensure_app_modules(db)
    admin = User(
        email="admin.iso@example.com",
        full_name="Ada Admin",
        password_hash=get_password_hash("AdminTest1!"),
        role="admin",
        is_active=True,
        email_verified=True,
    )
    db.add(admin)
    db.flush()
    company = Company(
        name="Iso Co", admin_id=admin.id, account_status="active", subscription_status="active"
    )
    db.add(company)
    db.flush()
    admin.company_id = company.id
    ensure_roles_for_company(db, company.id)
    admin.role_id = db.query(Role).filter(Role.company_id == company.id, Role.slug == "admin").one().id
    login_id = ensure_company_login_id(db, company)
    site = Site(company_id=company.id, name="Gate A")
    sam = Guard(company_id=company.id, full_name="Sam Staff", email="sam.iso@example.com")
    olly = Guard(company_id=company.id, full_name="Olly Other", email="olly.iso@example.com")
    db.add_all([site, sam, olly])
    db.flush()
    staff_role = db.query(Role).filter(Role.company_id == company.id, Role.slug == "staff").one()
    sam_user = User(
        email="sam.iso@example.com",
        full_name="Sam Staff",
        password_hash=get_password_hash("StaffPass1!"),
        role="staff",
        role_id=staff_role.id,
        company_id=company.id,
        guard_id=sam.id,
        is_active=True,
        email_verified=True,
    )
    olly_user = User(
        email="olly.iso@example.com",
        full_name="Olly Other",
        password_hash=get_password_hash("StaffPass1!"),
        role="staff",
        role_id=staff_role.id,
        company_id=company.id,
        guard_id=olly.id,
        is_active=True,
        email_verified=True,
    )
    db.add_all([sam_user, olly_user])
    db.flush()
    db.add(Assignment(guard_id=sam.id, site_id=site.id, date=DAY, shift_start="08:00", shift_end="16:00"))
    db.add(Assignment(guard_id=olly.id, site_id=site.id, date=DAY, shift_start="16:00", shift_end="23:00"))
    db.commit()

    def override():
        session = Session()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override
    client = TestClient(app)
    yield {
        "client": client,
        "db": db,
        "login_id": login_id,
        "admin": admin,
        "sam": sam_user,
        "olly": olly_user,
    }
    app.dependency_overrides.clear()
    db.close()
    engine.dispose()


def _login(client, login_id, email, password="StaffPass1!"):
    res = client.post(
        "/auth/login",
        json={"company_id": login_id, "email": email, "password": password, "remember_me": True},
        headers={"User-Agent": "ControlOpsMobile/1.0", "X-Client-App": "mobile"},
    )
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_each_staff_member_sees_only_their_own_shifts(world):
    client = world["client"]
    sam = _login(client, world["login_id"], "sam.iso@example.com")
    olly = _login(client, world["login_id"], "olly.iso@example.com")
    sam_rows = client.get("/assignments", headers=sam).json()
    olly_rows = client.get("/assignments", headers=olly).json()
    assert {r["guard_id"] for r in sam_rows} == {world["sam"].guard_id}
    assert {r["guard_id"] for r in olly_rows} == {world["olly"].guard_id}
    assert all("Olly" not in str(r) for r in sam_rows)
    assert all("Sam" not in str(r) for r in olly_rows)

    admin = _login(client, world["login_id"], "admin.iso@example.com", "AdminTest1!")
    admin_rows = client.get("/assignments", headers=admin).json()
    assert {r["guard_id"] for r in admin_rows} == {world["sam"].guard_id, world["olly"].guard_id}


def test_staff_chat_hides_company_rota_broadcasts(world):
    client, db = world["client"], world["db"]
    admin = world["admin"]
    sam = world["sam"]
    thread = PortalMessageThread(
        company_id=admin.company_id,
        user_a_id=min(admin.id, sam.id),
        user_b_id=max(admin.id, sam.id),
        last_message="Rota published — Published January Week 1: 24 created, 0 skipped.",
    )
    db.add(thread)
    db.flush()
    db.add(
        PortalMessage(
            company_id=admin.company_id,
            thread_id=thread.id,
            sender_user_id=admin.id,
            body="See you at the gate.",
            client_message_id="chat_1",
        )
    )
    leak = "Rota assignment updated — Rota: January Week 1 · Staff → Olly Other"
    db.add(
        PortalMessage(
            company_id=admin.company_id,
            thread_id=thread.id,
            sender_user_id=admin.id,
            body=leak,
            client_message_id="rota_1_user:2",
        )
    )
    db.add(
        AppNotification(
            company_id=admin.company_id,
            user_id=sam.id,
            kind="message",
            title="Message from Ada Admin",
            body=leak,
            entity_type="message_thread",
            entity_id=thread.id,
        )
    )
    db.add(
        AppNotification(
            company_id=admin.company_id,
            user_id=sam.id,
            kind="message",
            title="Message from Ada Admin",
            body="See you at the gate.",
            entity_type="message_thread",
            entity_id=thread.id,
        )
    )
    db.commit()

    staff = _login(client, world["login_id"], "sam.iso@example.com")
    detail = client.get(f"/portal/messages/threads/t{thread.id}", headers=staff)
    assert detail.status_code == 200, detail.text
    bodies = [m["body"] for m in detail.json()["messages"]]
    assert bodies == ["See you at the gate."]
    assert "Olly" not in detail.text
    assert "24 created" not in detail.text

    threads = client.get("/portal/messages/threads", headers=staff).json()
    assert threads[0]["last_message"] == "See you at the gate."

    inbox = client.get("/portal/notifications", headers=staff).json()
    inbox_bodies = [n.get("body") or "" for n in inbox]
    assert "See you at the gate." in inbox_bodies
    assert all("Olly" not in body and "24 created" not in body for body in inbox_bodies)
    unread = client.get("/portal/notifications/unread-count", headers=staff).json()
    assert unread["count"] == 1
    staff_leak = (
        db.query(AppNotification)
        .filter(AppNotification.user_id == sam.id, AppNotification.body == leak)
        .one()
    )
    hidden = client.post(f"/portal/notifications/{staff_leak.id}/read", headers=staff)
    assert hidden.status_code == 404

    manager = _login(client, world["login_id"], "admin.iso@example.com", "AdminTest1!")
    manager_detail = client.get(f"/portal/messages/threads/t{thread.id}", headers=manager)
    manager_bodies = [m["body"] for m in manager_detail.json()["messages"]]
    assert any("Olly Other" in b for b in manager_bodies)

    dropped = client.post(
        f"/portal/messages/threads/t{thread.id}",
        headers=manager,
        json={
            "body": "Rota published — Published January Week 1: 24 created, 0 skipped.",
            "client_message_id": "rota_2_user:2",
        },
    )
    assert dropped.status_code == 200, dropped.text
    again = client.get(f"/portal/messages/threads/t{thread.id}", headers=staff).json()
    assert [m["body"] for m in again["messages"]] == ["See you at the gate."]
    stored = db.query(PortalMessage).filter(PortalMessage.client_message_id == "rota_2_user:2").count()
    assert stored == 0
