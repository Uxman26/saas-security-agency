from __future__ import annotations

import re
from datetime import date, datetime, timezone
from enum import Enum
from typing import Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, ValidationInfo, field_validator


_HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")

# General details a contractor shares with clients and sites. Kept in one list so the
# create path, the update path and the read model stay in step.
CONTRACTOR_EXTRA_FIELDS = (
    "contact_person", "mobile", "website", "reference", "vat_number", "company_number",
    "billing_name", "billing_address", "billing_address_line_2", "billing_town_city",
    "billing_county", "billing_postcode", "billing_country", "payment_terms_days",
    "contract_start_date", "contract_end_date", "color", "notes",
)


class ContractorExtra(BaseModel):
    contact_person: Optional[str] = Field(None, max_length=100)
    mobile: Optional[str] = Field(None, max_length=50)
    website: Optional[str] = Field(None, max_length=255)
    reference: Optional[str] = Field(None, max_length=200)
    vat_number: Optional[str] = Field(None, max_length=50)
    company_number: Optional[str] = Field(None, max_length=50)
    billing_name: Optional[str] = Field(None, max_length=200)
    billing_address: Optional[str] = Field(None, max_length=500)
    billing_address_line_2: Optional[str] = Field(None, max_length=200)
    billing_town_city: Optional[str] = Field(None, max_length=200)
    billing_county: Optional[str] = Field(None, max_length=100)
    billing_postcode: Optional[str] = Field(None, max_length=20)
    billing_country: Optional[str] = Field(None, max_length=100)
    payment_terms_days: Optional[int] = Field(None, ge=0, le=365)
    contract_start_date: Optional[date] = None
    contract_end_date: Optional[date] = None
    color: Optional[str] = None
    notes: Optional[str] = Field(None, max_length=5000)

    @field_validator("color")
    @classmethod
    def color_hex(cls, v: Optional[str]) -> Optional[str]:
        if v is None or not str(v).strip():
            return None
        if not _HEX_COLOR.match(str(v).strip()):
            raise ValueError("colour must be a hex value like #3B82F6")
        return str(v).strip()

    @field_validator(
        "contact_person", "mobile", "website", "reference", "vat_number", "company_number",
        "billing_name", "billing_address", "billing_address_line_2", "billing_town_city",
        "billing_county", "billing_postcode", "billing_country", "notes",
        mode="before",
    )
    @classmethod
    def blank_to_none(cls, v):
        if isinstance(v, str):
            v = v.strip()
            return v or None
        return v

    @field_validator("contract_start_date", "contract_end_date", "payment_terms_days", mode="before")
    @classmethod
    def blank_value_to_none(cls, v):
        return None if v == "" else v


class ContractorTypeSchema(str, Enum):
    main = "main"
    sub = "sub"


class ContractorCreate(ContractorExtra):
    name: str = Field(..., max_length=120)
    type: ContractorTypeSchema
    contact_email: Optional[EmailStr] = None
    contact_phone: Optional[str] = None
    address: Optional[str] = Field(None, max_length=500)
    address_line_2: Optional[str] = Field(None, max_length=200)
    town_city: Optional[str] = Field(None, max_length=200)
    county: Optional[str] = Field(None, max_length=100)
    postcode: Optional[str] = Field(None, max_length=20)
    country: Optional[str] = Field(None, max_length=100)

    @field_validator("name")
    @classmethod
    def name_strip(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("name required")
        return s[:120]

    @field_validator("contact_phone")
    @classmethod
    def phone_format(cls, v: Optional[str]) -> Optional[str]:
        if v is None or not str(v).strip():
            return None
        s = str(v).strip()
        if not re.fullmatch(r"\+[0-9]{7,15}", s):
            raise ValueError("Invalid phone number")
        return s


class ContractorUpdate(ContractorExtra):
    name: Optional[str] = Field(None, max_length=120)
    type: Optional[ContractorTypeSchema] = None
    contact_email: Optional[EmailStr] = None
    contact_phone: Optional[str] = None
    address: Optional[str] = Field(None, max_length=500)
    address_line_2: Optional[str] = Field(None, max_length=200)
    town_city: Optional[str] = Field(None, max_length=200)
    county: Optional[str] = Field(None, max_length=100)
    postcode: Optional[str] = Field(None, max_length=20)
    country: Optional[str] = Field(None, max_length=100)
    is_active: Optional[bool] = None

    @field_validator("name")
    @classmethod
    def name_strip(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        s = v.strip()
        if not s:
            raise ValueError("name cannot be empty")
        return s[:120]

    @field_validator("contact_phone")
    @classmethod
    def phone_format(cls, v: Optional[str]) -> Optional[str]:
        if v is None or not str(v).strip():
            return None
        s = str(v).strip()
        if not re.fullmatch(r"\+[0-9]{7,15}", s):
            raise ValueError("Invalid phone number")
        return s


class ContractorListRead(BaseModel):
    model_config = ConfigDict(from_attributes=True, use_enum_values=True)
    id: UUID
    name: str
    type: ContractorTypeSchema
    is_active: bool
    contact_email: Optional[str] = None


class ContractorRead(BaseModel):
    model_config = ConfigDict(from_attributes=True, use_enum_values=True)
    id: UUID
    company_id: int
    name: str
    type: ContractorTypeSchema
    contact_email: Optional[str] = None
    contact_phone: Optional[str] = None
    address: Optional[str] = None
    address_line_2: Optional[str] = None
    town_city: Optional[str] = None
    county: Optional[str] = None
    postcode: Optional[str] = None
    country: Optional[str] = None
    contact_person: Optional[str] = None
    mobile: Optional[str] = None
    website: Optional[str] = None
    reference: Optional[str] = None
    vat_number: Optional[str] = None
    company_number: Optional[str] = None
    billing_name: Optional[str] = None
    billing_address: Optional[str] = None
    billing_address_line_2: Optional[str] = None
    billing_town_city: Optional[str] = None
    billing_county: Optional[str] = None
    billing_postcode: Optional[str] = None
    billing_country: Optional[str] = None
    payment_terms_days: Optional[int] = None
    contract_start_date: Optional[date] = None
    contract_end_date: Optional[date] = None
    color: Optional[str] = None
    notes: Optional[str] = None
    is_active: bool
    created_at: datetime
    updated_at: datetime

    @field_validator("created_at", mode="before")
    @classmethod
    def created_at_fallback(cls, v):
        if v is not None:
            return v
        return datetime.now(timezone.utc)

    @field_validator("updated_at", mode="before")
    @classmethod
    def updated_at_fallback(cls, v, info: ValidationInfo):
        if v is not None:
            return v
        c = info.data.get("created_at")
        if c is not None:
            return c
        return datetime.now(timezone.utc)


class AssignmentCreate(BaseModel):
    main_contractor_id: UUID
    sub_contractor_id: UUID
    site_id: Optional[int] = None
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    notes: Optional[str] = Field(None, max_length=2000)

    @field_validator("notes")
    @classmethod
    def notes_strip(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return re.sub(r"[<>]", "", v.strip())[:2000] if v else None


class AssignmentRead(BaseModel):
    model_config = ConfigDict(from_attributes=True, use_enum_values=True)
    id: UUID
    company_id: int
    main_contractor_id: UUID
    sub_contractor_id: UUID
    site_id: Optional[int] = None
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    notes: Optional[str] = None
    created_at: datetime
    main_contractor: ContractorListRead
    sub_contractor: ContractorListRead
