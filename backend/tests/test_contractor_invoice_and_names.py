"""Contractor-billed invoices, expense links, client status, delete lists, AI name matching.

The database tests build their own data and only run on a throwaway SQLite database.
"""

import json
from datetime import date
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.config import settings
from app.services.assistant_rota import _score_name, same_person_name
from app.services.rota_ai_batch import _best_person

sqlite_only = pytest.mark.skipif(not settings.database_url.startswith("sqlite"), reason="writes data: SQLite only")


@pytest.mark.parametrize(
    "typed,stored,same",
    [
        ("Muhammad Uzair", "Muhammad Zubair", False),
        ("Muhammad Uzair", "Muhammad Uzair", True),
        ("Muhammed Uzair", "Muhammad Uzair", True),
        ("Mohammad Uzair", "Muhammad Uzair Khan", True),
        ("Uzair", "Muhammad Uzair", True),
        ("Uzair Muhammad", "Muhammad Uzair", True),
        ("Haroon Haroon", "Haroon Ali", False),
        ("Sheraz Ali", "Shiraz Ali", True),
        ("", "Muhammad Uzair", False),
    ],
)
def test_same_person_name(typed, stored, same):
    assert same_person_name(typed, stored) is same


def test_near_miss_is_offered_but_never_picked():
    cands, pick = _best_person([(1, "Muhammad Zubair"), (2, "Edwin Pacheco")], "Muhammad Uzair", 60)
    assert pick is None
    assert [c["id"] for c in cands] == [1]


def test_right_person_wins_over_a_similar_name():
    people = [(1, "Muhammad Zubair"), (2, "Muhammad Uzair Khan"), (3, "Muhammad Asim")]
    cands, pick = _best_person(people, "Muhammad Uzair", 60)
    assert pick["id"] == 2 and cands[0]["id"] == 2
    assert _best_person([(1, "Uzair Khan"), (2, "Muhammad Uzair")], "Uzair", 60)[1] is None


def test_chat_assistant_does_not_match_a_similar_name():
    assert _score_name("Muhammad Uzair", "Muhammad Zubair") < 55
    assert _score_name("uzair", "Muhammad Zubair") < 55
    assert _score_name("Muhammed Uzair", "Muhammad Uzair") >= 55


@pytest.fixture
def world():
    from app.auth import get_password_hash
    from app.database import SessionLocal
    from app.models import Client, Company, Contractor, ContractorKind, Guard, RotaPlan, Site, SiteRate, User

    db = SessionLocal()
    tag = uuid4().hex[:8]
    user = User(email=f"{tag}@example.com", full_name="A", password_hash=get_password_hash("AdminTest1!"), role="admin", is_active=True)
    db.add(user)
    db.flush()
    co = Company(name=f"Co {tag}", admin_id=user.id, account_status="active", subscription_status="active", subscription_tier="enterprise")
    db.add(co)
    db.flush()
    user.company_id = co.id
    main = Contractor(
        company_id=co.id, name="Prime Security", type=ContractorKind.main, billing_name="Prime Security Ltd",
        contact_email="ap@prime.test", billing_address="1 High St", billing_postcode="AB1 2CD",
    )
    client = Client(company_id=co.id, name="Heathrow", email="c@heathrow-client.com")
    db.add_all([main, client])
    db.flush()
    s1 = Site(company_id=co.id, name="Hive", site_type=1, contractor_id=main.id)
    s2 = Site(company_id=co.id, name="Arena", site_type=1, contractor_id=main.id)
    other = Site(company_id=co.id, name="Elsewhere", site_type=1, client_id=client.id)
    # Supplied by the contractor, but also works on somebody else's site.
    guard = Guard(company_id=co.id, full_name="Muhammad Uzair", contractor_id=main.id)
    db.add_all([s1, s2, other, guard])
    db.flush()
    for s in (s1, s2, other):
        for kind in ("morning", "afternoon", "evening", "night"):
            db.add(SiteRate(site_id=s.id, shift_type=kind, hourly_rate=20))
    shift = lambda site: {"start": "09:00", "end": "17:00", "site": site}  # noqa: E731
    db.add(
        RotaPlan(
            company_id=co.id, name="W1", start_date=date(2026, 10, 5), end_date=date(2026, 10, 11), day_count=7,
            status="published",
            planner_data=json.dumps({"shifts": {str(guard.id): {
                "2026-10-05": [shift("Hive")], "2026-10-06": [shift("Arena")], "2026-10-07": [shift("Elsewhere")]}}}),
        )
    )
    db.commit()
    yield dict(db=db, uid=user.id, co=co, main=main, client=client, s1=s1, s2=s2, other=other, guard=guard)
    db.close()


START, END = date(2026, 10, 5), date(2026, 10, 11)


@sqlite_only
def test_generate_for_a_contractor_bills_only_its_own_sites(world):
    from app.routers.invoices import _serialize_invoice, _unpaid_positions
    from app.services import invoice_service as svc
    from app.services.invoice_pdf import render_invoice_pdf
    from app.services.payment_documents import _billed_party

    db, uid, main = world["db"], world["uid"], world["main"]
    inv = svc.generate_from_rota(db, START, END, uid, bill_contractor_id=str(main.id), invoice_number="PS-001")
    assert {ln.site_id for ln in inv.lines if ln.guard_id} == {world["s1"].id, world["s2"].id}
    assert inv.client_id is None and inv.billed_site_id is None and inv.billed_contractor_id == main.id
    inv = svc.get_invoice(db, inv.id, uid)
    out = _serialize_invoice(inv, True, db)
    assert out.client_name == "Prime Security" and out.client_email == "ap@prime.test"
    assert out.bill_to_name == "Prime Security Ltd" and out.bill_to_address == "1 High St\nAB1 2CD"
    assert _billed_party(inv) == ("Prime Security", "ap@prime.test")
    from app.services.reports_hub_service import financial_invoice_rows

    assert [r["billed_to"] for r in financial_invoice_rows(db, uid, START, END)] == ["Prime Security Ltd"]
    assert render_invoice_pdf(db, inv, inv.company, inv.client, list(inv.lines), None)[:4] == b"%PDF"

    with pytest.raises(HTTPException) as e:
        svc.generate_from_rota(db, START, END, uid, bill_contractor_id=main.id)
    assert e.value.status_code == 409
    # One of its sites on its own is the same work, too.
    with pytest.raises(HTTPException) as e:
        svc.generate_from_rota(db, START, END, uid, site_id=world["s1"].id)
    assert e.value.status_code == 409

    assert svc.next_invoice_number(db, world["co"].id, contractor_id=main.id) == ("PS-002", "PS-001")
    copy = svc.duplicate_invoice(db, inv.id, uid)
    assert copy.billed_contractor_id == main.id and copy.invoice_number == "PS-002"
    again = svc.regenerate_from_rota(db, inv.id, uid, START, date(2026, 10, 5))
    assert {ln.site_id for ln in again.lines if ln.guard_id} == {world["s1"].id}
    again.status = "sent"
    db.commit()
    assert _unpaid_positions(db, world["co"].id)[again.id] == (1, 1)
    assert {i.id for i in svc.get_invoices(db, uid, contractor_id=str(main.id))} == {inv.id, copy.id}


@sqlite_only
def test_custom_contractor_invoice_and_changing_the_customer(world):
    from app.schemas import InvoiceCreate, InvoiceLineBase, InvoiceUpdate
    from app.services import invoice_service as svc

    db, uid, main = world["db"], world["uid"], world["main"]
    inv = svc.create_invoice(
        db, InvoiceCreate(contractor_id=main.id, lines=[InvoiceLineBase(description="Call-out", amount=50, hours=0, rate=0)]), uid
    )
    assert inv.billed_contractor_id == main.id and inv.client_id is None
    assert [i.id for i in svc.get_invoices(db, uid, contractor_id=str(main.id))] == [inv.id]
    inv = svc.update_invoice(db, inv.id, InvoiceUpdate(client_id=world["client"].id), uid)
    assert inv.client_id == world["client"].id and inv.billed_contractor_id is None
    inv = svc.update_invoice(db, inv.id, InvoiceUpdate(contractor_id=main.id), uid)
    assert inv.client_id is None and inv.billed_contractor_id == main.id
    with pytest.raises(HTTPException):
        svc.create_invoice(db, InvoiceCreate(contractor_id=uuid4()), uid)


@sqlite_only
def test_expense_links_client_status_and_delete_lists(world):
    from app.models import Expense, UpcomingBooking
    from app.schemas import ClientCreate, DeleteImpactResponse, ExpenseCreate, ExpenseUpdate
    from app.services import client_service, contractor_service, expense_service, guard_service, site_service

    db, uid, main, client = world["db"], world["uid"], world["main"], world["client"]
    exp = expense_service.create_expense(
        db, ExpenseCreate(expense_date=START, category="fuel", amount_ex_vat=10, contractor_id=main.id, client_id=client.id), uid
    )
    assert exp["contractor_name"] == "Prime Security" and exp["client_name"] == "Heathrow"
    exp = expense_service.update_expense(db, exp["id"], ExpenseUpdate(contractor_id=None), uid)
    assert exp["contractor_id"] is None and exp["client_id"] == client.id
    with pytest.raises(HTTPException):
        expense_service.update_expense(db, exp["id"], ExpenseUpdate(contractor_id=uuid4()), uid)

    body = dict(name="Heathrow", email="c@heathrow-client.com")
    assert client_service.update_client(db, client.id, ClientCreate(**body, status="inactive"), uid).status == "inactive"
    assert client_service.update_client(db, client.id, ClientCreate(**body), uid).status == "inactive"

    db.add(UpcomingBooking(company_id=world["co"].id, client_id=client.id, site_id=world["other"].id, title="Gala",
                           date=date(2026, 12, 31), shift_start="18:00", shift_end="02:00"))
    db.commit()
    impact = DeleteImpactResponse(**client_service.client_delete_impact(db, client.id, uid))
    by = {r.label: r for r in impact.records}
    assert by["upcoming booking"].items == ["31/12/2026 · 18:00–02:00 · Gala · Elsewhere"]
    assert by["site that will be left without a client"].items == ["Elsewhere"]
    assert by["expense that will be kept without a client"].count == 1
    site = DeleteImpactResponse(**site_service.site_delete_impact(db, world["other"].id, uid))
    assert {r.label: r.items for r in site.records}["upcoming bookings"] == ["31/12/2026 · 18:00–02:00 · Gala · Elsewhere"]
    DeleteImpactResponse(**guard_service.guard_delete_impact(db, world["guard"].id, uid))

    client_service.delete_client(db, client.id, uid)
    assert db.query(Expense).filter(Expense.id == exp["id"]).one().client_id is None

    db.query(Expense).filter(Expense.id == exp["id"]).update({"contractor_id": main.id})
    db.commit()
    with pytest.raises(HTTPException) as e:
        contractor_service.delete_contractor(db, world["co"].id, main.id, None)
    assert "1 expense" in e.value.detail
