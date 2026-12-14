from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from app.database import get_db
from app.models import Company, SubscriptionReceipt
from app.schemas import ReceiptPublicResponse, SubscriptionReceiptResponse
from app.services.receipt_service import receipt_by_ref

router = APIRouter(prefix="/receipts", tags=["receipts"])


def _receipt_out(db: Session, r: SubscriptionReceipt) -> SubscriptionReceiptResponse:
    co = db.query(Company).filter(Company.id == r.company_id).first()
    u = r.user
    return SubscriptionReceiptResponse(
        id=r.id,
        ref_id=r.ref_id,
        company_id=r.company_id,
        company_name=co.name if co else None,
        user_email=u.email if u else None,
        subscription_tier=r.subscription_tier,
        amount=r.amount,
        period_days=r.period_days,
        status=r.status,
        period_start=r.period_start,
        period_end=r.period_end,
        paid_at=r.paid_at,
        created_at=r.created_at,
    )


@router.get("/public/{ref_id}", response_model=ReceiptPublicResponse)
def get_public_receipt(ref_id: str, db: Session = Depends(get_db)):
    r = receipt_by_ref(db, ref_id)
    if not r:
        raise HTTPException(status_code=404, detail="Receipt not found")
    co = db.query(Company).filter(Company.id == r.company_id).first()
    from app.services import trial_service

    trial = trial_service.active_trial_for_company(db, r.company_id) if co else None
    status = (co.subscription_status or "").lower() if co else ""
    next_payment = None
    if co and status in ("trialing", "active", "past_due") and co.subscription_end:
        next_payment = co.subscription_end
    elif trial:
        next_payment = trial.ends_at
    elif r.status == "paid" and r.period_end:
        next_payment = r.period_end
    company_login_id = None
    if co:
        from app.services.company_login_id_service import ensure_company_login_id

        company_login_id = ensure_company_login_id(db, co)
        db.commit()
    return ReceiptPublicResponse(
        ref_id=r.ref_id,
        company_name=co.name if co else "",
        subscription_tier=r.subscription_tier,
        amount=r.amount,
        period_days=r.period_days,
        billing_cycle=r.billing_cycle or "monthly",
        status=r.status,
        created_at=r.created_at,
        trial_ends_at=trial.ends_at if trial else None,
        subscription_status=status or None,
        next_payment_date=next_payment,
        card_on_file=bool(co and co.stripe_subscription_id),
        company_login_id=company_login_id,
    )
