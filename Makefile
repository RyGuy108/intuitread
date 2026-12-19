.PHONY: up check backend-check frontend-check migrate

up:
	docker compose up --build

migrate:
	cd backend && alembic upgrade head

backend-check:
	cd backend && ruff check app tests migrations && ruff format --check app tests migrations && mypy app && pytest

frontend-check:
	cd frontend && npm run lint && npm run typecheck && npm test && npm run build

check: backend-check frontend-check
