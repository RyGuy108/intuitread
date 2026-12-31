"""Which mailbox an address leads to.

One mailbox can have any number of addresses: ada+1@, ada+2@, and at Gmail a.d.a@ too. On a hosted
copy each gets one Free account, or one person could have as many allowances as they like.
"""

import unicodedata
from hashlib import sha256

from disposable_email_domains import blocklist

# Other names of the same service.
SAME_DOMAIN = {
    "googlemail.com": "gmail.com",
    "pm.me": "proton.me",
    "protonmail.com": "proton.me",
}
# What each service leaves out of the name.
LEFT_OUT = {"gmail.com": ".", "proton.me": ".-_"}


def plain_email(email: str) -> str:
    """The one way an address is written here. Unicode has several forms of most letters, and mail
    servers read "ｇmail.com" as gmail.com, so two that look different can be the same address."""
    found = email.strip()
    # Lower case can leave a letter in a form that is joined again.
    for _ in range(2):
        found = unicodedata.normalize("NFKC", found).lower()
    return unicodedata.normalize("NFKC", found).strip()


def mailbox_of(email: str) -> str:
    """A hash that is the same for every address of the mailbox."""
    name, _, domain = plain_email(email).rpartition("@")
    domain = SAME_DOMAIN.get(domain, domain)
    name = name.split("+", 1)[0] or name
    for mark in LEFT_OUT.get(domain, ""):
        name = name.replace(mark, "")
    return sha256(f"{name}@{domain}".encode()).hexdigest()


def is_throwaway(email: str) -> bool:
    """Whether it is from a service that hands out addresses to use once."""
    parts = plain_email(email).rpartition("@")[2].split(".")
    return any(".".join(parts[at:]) in blocklist for at in range(len(parts) - 1))
