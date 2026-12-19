# Project instructions

- Backend entry point: `backend/app/main.py`; routes in `backend/app/api/routes/`; AI prompts and
  providers in `backend/app/ai/`.
- Frontend: `frontend/src/app/` (`/` library, `/papers/[paperId]` reader); the reader is
  `frontend/src/components/reader.tsx` with `pdf-page.tsx` and `side-panel.tsx`.
- Keep paid AI calls opt-in: tests use fakes or the demo explainer and never need an API key.
- Every AI quote shown to a reader must pass `validate_quotes`; never display unvalidated quotes.
- Model changes need a migration (`alembic revision --autogenerate`); CI runs `alembic check`.
- Run `make check` before calling a change ready, and exercise user-facing changes in a browser.
