"""Sends the few emails accounts need: invitations, codes, and links for forgotten passwords."""

import asyncio
import logging
import smtplib
import ssl
from email.message import EmailMessage

from app.core.config import Settings

logger = logging.getLogger(__name__)
SEND_WITHIN_SECONDS = 20


class Mailer:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    @property
    def on(self) -> bool:
        return bool(self._settings.smtp_host and self._settings.mail_from)

    async def send(self, to: str, subject: str, text: str) -> bool:
        """Whether the mail server took it. What it says when it doesn't is only logged."""
        if not self.on:
            return False
        message = EmailMessage()
        message["From"] = self._settings.mail_from
        message["To"] = to
        message["Subject"] = subject
        message.set_content(text)
        try:
            await asyncio.to_thread(self._deliver, message)
        except (OSError, smtplib.SMTPException):
            logger.warning("mailer.not_sent", exc_info=True)
            return False
        return True

    def _deliver(self, message: EmailMessage) -> None:
        s = self._settings
        host, port = s.smtp_host or "", s.smtp_port
        secure = ssl.create_default_context()
        server: smtplib.SMTP
        if port == 465:
            server = smtplib.SMTP_SSL(host, port, timeout=SEND_WITHIN_SECONDS, context=secure)
        else:
            server = smtplib.SMTP(host, port, timeout=SEND_WITHIN_SECONDS)
        with server:
            if port != 465:
                server.starttls(context=secure)
            if s.smtp_username and s.smtp_password:
                server.login(s.smtp_username, s.smtp_password.get_secret_value())
            server.send_message(message)


def reset_mail(settings: Settings, email: str, token: str) -> tuple[str, str, str]:
    return (
        email,
        "Set a new IntuitRead password",
        f"Open this link within two hours to set a new password:\n\n"
        f"{settings.web_url}/reset#{token}\n\n"
        "If you didn’t ask for this, ignore this email. Your password stays as it is.\n",
    )


def code_mail(email: str, code: str) -> tuple[str, str, str]:
    return (
        email,
        f"{code} is your IntuitRead code",
        f"Enter this code in IntuitRead within 30 minutes to show that this address is yours:\n\n"
        f"{code}\n\nIf you didn’t ask for this, ignore this email. Nobody can use your address "
        "without the code.\n",
    )


def email_changed_mail(old: str, new: str) -> tuple[str, str, str]:
    return (
        old,
        "Your IntuitRead email address was changed",
        f"You now sign in to IntuitRead with {new}.\n\nIf you didn’t change this, someone else "
        "can use your account. Tell whoever runs this IntuitRead.\n",
    )


def join_link(settings: Settings, token: str) -> str:
    return f"{settings.web_url}/join#{token}"


def invite_mail(settings: Settings, email: str, token: str) -> tuple[str, str, str]:
    return (
        email,
        "Your invitation to IntuitRead",
        f"You are invited to IntuitRead, for reading and annotating research papers.\n\n"
        f"Make your account within 14 days:\n\n{join_link(settings, token)}\n",
    )


def team_invite_mail(
    settings: Settings, email: str, token: str, *, team: str, inviter: str
) -> tuple[str, str, str]:
    return (
        email,
        "Your invitation to a team on IntuitRead",
        f"{inviter} invites you to the team “{team}” on IntuitRead, to read research papers "
        f"together.\n\nJoin within 14 days:\n\n{join_link(settings, token)}\n",
    )
