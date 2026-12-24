class ProviderResponseError(RuntimeError):
    """Raised when a metadata provider returns an unusable response.

    ``advice`` is set when asking again soon won't help: it tells the reader why the service turned
    the request away and what to do about it."""

    def __init__(self, message: str, *, advice: str | None = None) -> None:
        super().__init__(message)
        self.advice = advice


class PaperNotFoundError(LookupError):
    """Raised when a provider has no record for the requested identifier."""
