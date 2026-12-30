"""Keep a copy of every email ControlOps sends in the sender's own Sent folder.

Why this exists: SMTP only *submits* a message for delivery. It never writes to the
sender's mailbox. A "Sent" copy is made by the mail client (Apple Mail, Spark, Outlook...)
which, after sending, uploads the message to the Sent folder over IMAP. ControlOps sends
straight over SMTP, so nothing ever put the message in Sent, and it was invisible in every
mail app. Gmail and Microsoft 365 save a copy on their own; most other hosts do not.

So after a successful SMTP send we upload the exact message to the mailbox's Sent folder
over IMAP, the way a mail client does. This is best effort: the email has already been
delivered, so a failure here is logged and never fails (or repeats) the send.
"""

from __future__ import annotations

import imaplib
import logging
import re
import ssl
import time
from typing import Any, Optional

logger = logging.getLogger(__name__)

_IMAP_TIMEOUT = 10

# These providers file a copy of everything sent through their SMTP server themselves, so
# uploading another would put every email in Sent twice.
_AUTO_SAVE_SMTP_HOSTS = (
    "smtp.gmail.com",
    "smtp.googlemail.com",
    "smtp-relay.gmail.com",
    "smtp.office365.com",
    "smtp-mail.outlook.com",
)

# Used when the server does not mark a folder with the \Sent special-use flag.
_SENT_NAME_FALLBACKS = (
    "Sent",
    "INBOX.Sent",
    "Sent Items",
    "Sent Messages",
    "INBOX.Sent Items",
    "Sent Mail",
    "[Gmail]/Sent Mail",
)

_LIST_RE = re.compile(r'^\((?P<flags>[^)]*)\)\s+(?P<delim>"(?:[^"\\]|\\.)*"|NIL)\s+(?P<name>.+)$')


def provider_saves_sent_copy(smtp_host: Optional[str]) -> bool:
    host = (smtp_host or "").strip().lower()
    return any(host == h or host.endswith("." + h) for h in _AUTO_SAVE_SMTP_HOSTS)


def derive_imap_host(smtp_host: Optional[str]) -> str:
    """Best guess at the IMAP host for an SMTP host: smtp.example.com -> imap.example.com.

    Hosts that don't follow that pattern (mail.example.com, cPanel and similar, serve both
    from one name) are kept as they are. A tenant can always set the host explicitly.
    """
    host = (smtp_host or "").strip().lower()
    if not host:
        return ""
    for prefix in ("smtp.", "smtp-", "outgoing.", "submission."):
        if host.startswith(prefix):
            return "imap." + host[len(prefix):]
    return host


def should_save_copy(cfg: dict[str, Any]) -> bool:
    """Only for senders that opted in (tenant mailboxes) and whose host won't do it itself."""
    if not cfg.get("save_to_sent"):
        return False
    if not (cfg.get("mail_username") and cfg.get("mail_password")):
        return False
    explicit_host = (cfg.get("imap_server") or "").strip()
    if not explicit_host and provider_saves_sent_copy(cfg.get("mail_server")):
        return False
    return bool(explicit_host or derive_imap_host(cfg.get("mail_server")))


def _quote(folder: str) -> str:
    return '"' + folder.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _parse_list(lines: list) -> list[tuple[set[str], str]]:
    out: list[tuple[set[str], str]] = []
    for raw in lines or []:
        if not isinstance(raw, (bytes, bytearray)):
            continue
        m = _LIST_RE.match(raw.decode("latin-1").strip())
        if not m:
            continue
        name = m.group("name").strip()
        if name.startswith('"') and name.endswith('"') and len(name) >= 2:
            name = name[1:-1].replace('\\"', '"').replace("\\\\", "\\")
        flags = {f.lower() for f in m.group("flags").split()}
        out.append((flags, name))
    return out


def find_sent_folder(imap: imaplib.IMAP4, configured: Optional[str] = None) -> Optional[str]:
    """The mailbox's Sent folder: the one the tenant named, else the server's \\Sent folder,
    else a conventional name that exists."""
    explicit = (configured or "").strip()
    if explicit:
        return explicit
    typ, data = imap.list()
    if typ != "OK":
        return None
    folders = _parse_list(data)
    for flags, name in folders:
        if "\\sent" in flags and "\\noselect" not in flags:
            return name
    by_lower = {name.lower(): name for _, name in folders}
    for candidate in _SENT_NAME_FALLBACKS:
        if candidate.lower() in by_lower:
            return by_lower[candidate.lower()]
    return None


def _connect(host: str, port: int) -> imaplib.IMAP4:
    ctx = ssl.create_default_context()
    if port == 143:
        imap = imaplib.IMAP4(host, port, timeout=_IMAP_TIMEOUT)
        imap.starttls(ssl_context=ctx)
        return imap
    return imaplib.IMAP4_SSL(host, port, ssl_context=ctx, timeout=_IMAP_TIMEOUT)


def save_to_sent(cfg: dict[str, Any], message_bytes: bytes) -> bool:
    """Upload [message_bytes] to the sender's Sent folder, flagged as read. Never raises."""
    try:
        if not should_save_copy(cfg):
            return False
        host = (cfg.get("imap_server") or "").strip() or derive_imap_host(cfg.get("mail_server"))
        port = int(cfg.get("imap_port") or 993)
        imap = _connect(host, port)
        try:
            imap.login(cfg["mail_username"], cfg["mail_password"])
            folder = find_sent_folder(imap, cfg.get("imap_sent_folder"))
            if not folder:
                logger.warning("No Sent folder found on %s; message was sent but not filed", host)
                return False
            typ, _ = imap.append(_quote(folder), "\\Seen", imaplib.Time2Internaldate(time.time()), message_bytes)
            if typ != "OK":
                logger.warning("IMAP append to %r on %s was refused (%s)", folder, host, typ)
                return False
            return True
        finally:
            try:
                imap.logout()
            except Exception:
                pass
    except Exception as exc:  # the email itself was already delivered
        logger.warning("Could not save a copy to the Sent folder: %s", type(exc).__name__, exc_info=True)
        return False
