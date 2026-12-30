"""Emails sent over SMTP are also filed in the sender's Sent folder (over IMAP)."""

from __future__ import annotations

import email
from unittest.mock import patch

import pytest

from app.services import platform_smtp_service as smtp_service
from app.services import sent_copy_service as sent


class FakeIMAP:
    """Just enough IMAP4 to log in, list folders and append."""

    instances: list["FakeIMAP"] = []
    folders: list[bytes] = [
        b'(\\HasNoChildren) "/" "INBOX"',
        b'(\\HasNoChildren \\Sent) "/" "Sent Items"',
        b'(\\HasNoChildren \\Trash) "/" "Deleted Items"',
    ]
    append_status = "OK"

    def __init__(self, host, port=993, **kw):
        self.host, self.port = host, port
        self.logged_in = None
        self.appended: list[tuple] = []
        self.loggedout = False
        FakeIMAP.instances.append(self)

    def starttls(self, **kw):
        pass

    def login(self, user, password):
        self.logged_in = (user, password)

    def list(self):
        return "OK", list(FakeIMAP.folders)

    def append(self, folder, flags, date, message):
        self.appended.append((folder, flags, message))
        return FakeIMAP.append_status, [b"done"]

    def logout(self):
        self.loggedout = True


@pytest.fixture(autouse=True)
def fake_imap():
    FakeIMAP.instances = []
    FakeIMAP.folders = [
        b'(\\HasNoChildren) "/" "INBOX"',
        b'(\\HasNoChildren \\Sent) "/" "Sent Items"',
        b'(\\HasNoChildren \\Trash) "/" "Deleted Items"',
    ]
    FakeIMAP.append_status = "OK"
    with patch.object(sent.imaplib, "IMAP4_SSL", FakeIMAP), patch.object(sent.imaplib, "IMAP4", FakeIMAP):
        yield


def cfg(**over):
    base = {
        "mail_server": "smtp.example.com",
        "mail_port": 587,
        "mail_username": "ops@example.com",
        "mail_password": "pw",
        "mail_from": "ops@example.com",
        "mail_from_name": "Acme",
        "save_to_sent": True,
    }
    base.update(over)
    return base


def test_imap_host_is_derived_from_the_smtp_host():
    assert sent.derive_imap_host("smtp.example.com") == "imap.example.com"
    assert sent.derive_imap_host("SMTP.Zoho.com") == "imap.zoho.com"
    assert sent.derive_imap_host("smtp.mail.me.com") == "imap.mail.me.com"
    assert sent.derive_imap_host("mail.example.com") == "mail.example.com"  # cPanel-style: one host
    assert sent.derive_imap_host("") == ""


def test_uploads_the_message_to_the_servers_sent_folder_marked_read():
    assert sent.save_to_sent(cfg(), b"Subject: hi\r\n\r\nbody") is True
    imap = FakeIMAP.instances[0]
    assert imap.host == "imap.example.com" and imap.port == 993
    assert imap.logged_in == ("ops@example.com", "pw")
    folder, flags, message = imap.appended[0]
    assert folder == '"Sent Items"'  # found by the \Sent flag, not by guessing the name
    assert flags == "\\Seen"
    assert message == b"Subject: hi\r\n\r\nbody"
    assert imap.loggedout


def test_explicit_host_port_and_folder_win():
    ok = sent.save_to_sent(cfg(imap_server="mail.other.com", imap_port=143, imap_sent_folder="INBOX.Sent"), b"x")
    assert ok
    imap = FakeIMAP.instances[0]
    assert (imap.host, imap.port) == ("mail.other.com", 143)
    assert imap.appended[0][0] == '"INBOX.Sent"'


def test_falls_back_to_a_conventional_name_when_no_sent_flag():
    FakeIMAP.folders = [b'(\\HasNoChildren) "." "INBOX"', b'(\\HasNoChildren) "." "INBOX.Sent"']
    assert sent.save_to_sent(cfg(), b"x") is True
    assert FakeIMAP.instances[0].appended[0][0] == '"INBOX.Sent"'


def test_no_sent_folder_means_nothing_is_filed_and_nothing_raises():
    FakeIMAP.folders = [b'(\\HasNoChildren) "/" "INBOX"']
    assert sent.save_to_sent(cfg(), b"x") is False
    assert FakeIMAP.instances[0].appended == []


@pytest.mark.parametrize("host", ["smtp.gmail.com", "smtp.office365.com", "smtp-mail.outlook.com"])
def test_providers_that_save_their_own_copy_are_not_doubled(host):
    assert sent.save_to_sent(cfg(mail_server=host), b"x") is False
    assert FakeIMAP.instances == []


def test_opt_out_and_missing_credentials_skip_the_upload():
    assert sent.save_to_sent(cfg(save_to_sent=False), b"x") is False
    assert sent.save_to_sent(cfg(mail_password=""), b"x") is False
    assert FakeIMAP.instances == []


def test_an_imap_failure_never_raises():
    def boom(*a, **k):
        raise OSError("connection refused")

    with patch.object(sent.imaplib, "IMAP4_SSL", boom):
        assert sent.save_to_sent(cfg(), b"x") is False


def test_a_refused_append_is_reported_as_not_saved():
    FakeIMAP.append_status = "NO"
    assert sent.save_to_sent(cfg(), b"x") is False


class FakeSMTP:
    sent: list = []

    def login(self, u, p):
        pass

    def send_message(self, msg):
        FakeSMTP.sent.append(msg)

    def quit(self):
        pass


def test_sending_over_smtp_also_files_the_identical_message_in_sent():
    FakeSMTP.sent = []
    with patch.object(smtp_service, "open_smtp", lambda c: FakeSMTP()):
        smtp_service.send_with_config(cfg(), "client@example.org", "Invoice INV-1", "<p>Hi</p>")
    assert len(FakeSMTP.sent) == 1
    imap = FakeIMAP.instances[0]
    filed = email.message_from_bytes(imap.appended[0][2])
    delivered = FakeSMTP.sent[0]
    # Same message: same id and time, so the mail app shows one copy with the right date.
    assert filed["Message-ID"] == delivered["Message-ID"] and filed["Message-ID"]
    assert filed["Date"] == delivered["Date"] and filed["Date"]
    assert filed["To"] == "client@example.org" and filed["Subject"] == "Invoice INV-1"
    assert filed["From"] == "Acme <ops@example.com>"


def test_a_failed_smtp_send_files_nothing():
    class Refusing(FakeSMTP):
        def send_message(self, msg):
            raise RuntimeError("550 rejected")

    with patch.object(smtp_service, "open_smtp", lambda c: Refusing()):
        with pytest.raises(RuntimeError):
            smtp_service.send_with_config(cfg(), "client@example.org", "s", "b")
    assert FakeIMAP.instances == []


def test_an_imap_outage_does_not_fail_the_email():
    FakeSMTP.sent = []

    def boom(*a, **k):
        raise OSError("imap down")

    with patch.object(smtp_service, "open_smtp", lambda c: FakeSMTP()), patch.object(sent.imaplib, "IMAP4_SSL", boom):
        smtp_service.send_with_config(cfg(), "client@example.org", "s", "b")  # must not raise
    assert len(FakeSMTP.sent) == 1


def test_system_emails_without_the_setting_are_not_uploaded():
    """Platform (Super Admin) SMTP has no mailbox settings: unchanged behaviour."""
    plain = cfg()
    plain.pop("save_to_sent")
    with patch.object(smtp_service, "open_smtp", lambda c: FakeSMTP()):
        smtp_service.send_with_config(plain, "client@example.org", "s", "b")
    assert FakeIMAP.instances == []


def test_company_config_carries_the_sent_copy_settings():
    from types import SimpleNamespace

    from app.services import email_service

    company = SimpleNamespace(
        smtp_server="smtp.example.com", smtp_port=587, smtp_username="u", smtp_password="p",
        smtp_from=None, smtp_from_name=None, email=None, name="Acme",
        imap_server="mail.example.com", imap_port=993, imap_sent_folder="Sent", smtp_save_to_sent=True,
    )
    c = email_service.company_smtp_config(company)
    assert c["save_to_sent"] is True and c["imap_server"] == "mail.example.com"
    company.smtp_save_to_sent = False
    assert email_service.company_smtp_config(company)["save_to_sent"] is False
