class ProviderResponseError(RuntimeError):
    """Raised when a metadata provider returns an unusable response."""


class ProviderConfigurationError(RuntimeError):
    """Raised when a provider is missing required local configuration."""


class PaperNotFoundError(LookupError):
    """Raised when a provider has no record for the requested identifier."""
