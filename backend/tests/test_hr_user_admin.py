"""Human Resources can be granted user administration without roles.view.

The grant itself already saved. What failed was everything that grant is for: the
Users list, the role picker, and creating a staff login for the mobile app.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import get_password_hash
from app.database import Base, get_db
from app.main import app
from app.models import Company, Guard, Role, User
from app.services.company_login_id_service import ensure_company_login_id
from app.services.module_service import ensure_app_modules
from app.services.role_service import ensure_roles_for_company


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
        email="admin.hr@example.com",
        full_name="Ada Admin",
        password_hash=get_password_hash("AdminTest1!"),
        role="admin",
        is_active=True,
        email_verified=True,
    )
    db.add(admin)
    db.flush()
    company = Company(
        name="HR Co", admin_id=admin.id, account_status="active", subscription_status="active"
    )
    db.add(company)
    db.flush()
    admin.company_id = company.id
    ensure_roles_for_company(db, company.id)
    admin.role_id = db.query(Role).filter(Role.company_id == company.id, Role.slug == "admin").one().id
    login_id = ensure_company_login_id(db, company)
    guard = Guard(
        company_id=company.id,
        full_name="Sam Staff",
        email="sam.staff@example.com",
        phone="07700900123",
    )
    other = Guard(
        company_id=company.id,
        full_name="Olly Other",
        email="olly.other@example.com",
        phone="07700900124",
    )
    db.add_all([guard, other])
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
        "company": company,
        "admin": admin,
        "login_id": login_id,
        "guard": guard,
        "other": other,
        "Session": Session,
    }
    app.dependency_overrides.clear()
    db.close()
    engine.dispose()


def _login(client, login_id, email, password):
    res = client.post(
        "/auth/login",
        json={"company_id": login_id, "email": email, "password": password, "remember_me": True},
        headers={"User-Agent": "ControlOpsMobile/1.0", "X-Client-App": "mobile"},
    )
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _matrix(client, headers, grants):
    mods = client.get("/modules", headers=headers)
    assert mods.status_code == 200, mods.text
    matrix = {m["key"]: {a["key"]: False for a in m["actions"]} for m in mods.json()}
    for key, actions in grants.items():
        for action in actions:
            matrix[key][action] = True
    return matrix


def test_hr_granted_add_users_can_create_a_mobile_login(world):
    client, login_id = world["client"], world["login_id"]
    admin = _login(client, login_id, "admin.hr@example.com", "AdminTest1!")
    created = client.post(
        "/roles",
        headers=admin,
        json={
            "name": "Human Resources",
            "matrix": _matrix(client, admin, {"roles": ["users_create"], "guards": ["view", "create"]}),
        },
    )
    assert created.status_code == 201, created.text
    role = created.json()
    assert role["matrix"]["roles"]["users_create"] is True
    assert role["matrix"]["roles"]["view"] is False

    hr = client.post(
        "/users",
        headers=admin,
        json={
            "email": "hr.user@example.com",
            "password": "HrUser12!",
            "full_name": "HR User",
            "role_id": role["id"],
        },
    )
    assert hr.status_code == 201, hr.text

    headers = _login(client, login_id, "hr.user@example.com", "HrUser12!")
    me = client.get("/auth/me", headers=headers)
    assert me.status_code == 200, me.text
    roles_access = next(m for m in me.json()["module_access"] if m["key"] == "roles")
    assert roles_access["actions"]["users_create"] is True
    assert roles_access["actions"]["view"] is False
    assert roles_access["can_view"] is True

    roles = client.get("/roles", headers=headers)
    assert roles.status_code == 200, roles.text
    staff_role = next(r for r in roles.json() if r["slug"] == "staff")
    assert staff_role["matrix"] == {}

    users = client.get("/users", headers=headers)
    assert users.status_code == 200, users.text

    staff = client.post(
        "/users",
        headers=headers,
        json={
            "email": "sam.staff@example.com",
            "password": "StaffPass1!",
            "full_name": "Sam Staff",
            "role_id": staff_role["id"],
            "guard_id": world["guard"].id,
        },
    )
    assert staff.status_code == 201, staff.text

    mobile = _login(client, login_id, "sam.staff@example.com", "StaffPass1!")
    me_staff = client.get("/auth/me", headers=mobile)
    assert me_staff.status_code == 200, me_staff.text
    assert me_staff.json()["role"] == "staff"

    # The same grant must not let HR rewrite role permissions.
    denied = client.put(
        f"/roles/{role['id']}",
        headers=headers,
        json={"matrix": role["matrix"]},
    )
    assert denied.status_code == 403


def test_staff_create_without_add_users_cannot_provision_a_login(world):
    client, login_id = world["client"], world["login_id"]
    admin = _login(client, login_id, "admin.hr@example.com", "AdminTest1!")
    created = client.post(
        "/roles",
        headers=admin,
        json={"name": "Recruiter", "matrix": _matrix(client, admin, {"guards": ["view", "create"]})},
    )
    assert created.status_code == 201, created.text
    client.post(
        "/users",
        headers=admin,
        json={
            "email": "recruiter@example.com",
            "password": "Recruit12!",
            "full_name": "Rita",
            "role_id": created.json()["id"],
        },
    )
    headers = _login(client, login_id, "recruiter@example.com", "Recruit12!")
    res = client.post(
        "/guards",
        headers=headers,
        json={
            "full_name": "No Login",
            "first_name": "No",
            "last_name": "Login",
            "email": "nologin@example.com",
            "phone": "07700900125",
            "create_login": True,
            "login_password": "StaffPass1!",
        },
    )
    assert res.status_code == 403

    admin_create = client.post(
        "/guards",
        headers=admin,
        json={
            "full_name": "With Login",
            "first_name": "With",
            "last_name": "Login",
            "email": "withlogin@example.com",
            "phone": "07700900126",
            "create_login": True,
            "login_password": "StaffPass1!",
        },
    )
    assert admin_create.status_code == 201, admin_create.text
    mobile = _login(client, login_id, "withlogin@example.com", "StaffPass1!")
    assert client.get("/auth/me", headers=mobile).json()["role"] == "staff"


def test_hr_can_create_an_employee_portal_login_from_staff(world):
    """Add/Edit employee uses the staff portal-login endpoints, not only the Users tab."""
    client, login_id = world["client"], world["login_id"]
    admin = _login(client, login_id, "admin.hr@example.com", "AdminTest1!")
    created = client.post(
        "/roles",
        headers=admin,
        json={
            "name": "Human Resources",
            "matrix": _matrix(
                client,
                admin,
                {"roles": ["users_create"], "guards": ["view", "create", "edit"]},
            ),
        },
    )
    assert created.status_code == 201, created.text
    client.post(
        "/users",
        headers=admin,
        json={
            "email": "hr.user@example.com",
            "password": "HrUser12!",
            "full_name": "HR User",
            "role_id": created.json()["id"],
        },
    )
    headers = _login(client, login_id, "hr.user@example.com", "HrUser12!")
    me = client.get("/auth/me", headers=headers).json()
    assert "guards.write" in me["permissions"]
    roles_access = next(m for m in me["module_access"] if m["key"] == "roles")
    assert roles_access["actions"]["users_create"] is True

    listed = client.get(f"/guards/{world['guard'].id}/portal-logins", headers=headers)
    assert listed.status_code == 200, listed.text
    assert listed.json() == []

    created_login = client.post(
        f"/guards/{world['guard'].id}/portal-logins",
        headers=headers,
        json={"email": "sam.staff@example.com", "password": "StaffPass1!"},
    )
    assert created_login.status_code == 201, created_login.text

    web = client.post(
        "/auth/login",
        json={
            "company_id": login_id,
            "email": "sam.staff@example.com",
            "password": "StaffPass1!",
            "remember_me": True,
        },
    )
    assert web.status_code == 200, web.text
    mobile = _login(client, login_id, "sam.staff@example.com", "StaffPass1!")
    assert client.get("/auth/me", headers=mobile).json()["role"] == "staff"


def test_staff_edit_without_add_users_cannot_create_a_portal_login(world):
    client, login_id = world["client"], world["login_id"]
    admin = _login(client, login_id, "admin.hr@example.com", "AdminTest1!")
    created = client.post(
        "/roles",
        headers=admin,
        json={
            "name": "Staff Editor",
            "matrix": _matrix(client, admin, {"guards": ["view", "create", "edit"]}),
        },
    )
    assert created.status_code == 201, created.text
    client.post(
        "/users",
        headers=admin,
        json={
            "email": "editor@example.com",
            "password": "Editor12!",
            "full_name": "Ed Editor",
            "role_id": created.json()["id"],
        },
    )
    headers = _login(client, login_id, "editor@example.com", "Editor12!")
    assert client.get(f"/guards/{world['guard'].id}/portal-logins", headers=headers).status_code == 403
    denied = client.post(
        f"/guards/{world['guard'].id}/portal-logins",
        headers=headers,
        json={"email": "sam.staff@example.com", "password": "StaffPass1!"},
    )
    assert denied.status_code == 403


def test_staff_role_still_cannot_list_users(world):
    client, login_id = world["client"], world["login_id"]
    admin = _login(client, login_id, "admin.hr@example.com", "AdminTest1!")
    staff_role = next(r for r in client.get("/roles", headers=admin).json() if r["slug"] == "staff")
    client.post(
        "/users",
        headers=admin,
        json={
            "email": "sam.staff@example.com",
            "password": "StaffPass1!",
            "full_name": "Sam Staff",
            "role_id": staff_role["id"],
            "guard_id": world["guard"].id,
        },
    )
    headers = _login(client, login_id, "sam.staff@example.com", "StaffPass1!")
    assert client.get("/users", headers=headers).status_code == 403
    assert client.get("/roles", headers=headers).status_code == 403
    assert client.post(
        "/users",
        headers=headers,
        json={
            "email": "olly.other@example.com",
            "password": "StaffPass1!",
            "full_name": "Olly Other",
            "role_id": staff_role["id"],
            "guard_id": world["other"].id,
        },
    ).status_code == 403
