.PHONY: up check backend-check frontend-check mcp-check inbox-check desktop desktop-check migrate

up:
	docker compose up --build

migrate:
	cd backend && alembic upgrade head

backend-check:
	cd backend && ruff check app tests migrations && ruff format --check app tests migrations && mypy app && pytest

frontend-check:
	cd frontend && npm run lint && npm run typecheck && npm test && npm run build

mcp-check:
	cd mcp-server && ruff check . && ruff format --check . && mypy intuitread_mcp && pytest

# The receiver of bug reports and feedback. Needs only Node.
inbox-check:
	cd feedback-inbox && npm test

check: backend-check frontend-check mcp-check inbox-check

# The app for this kind of computer, in desktop/release. Needs uv.
desktop:
	cd desktop && npm ci && npm run stage && npm run package

desktop-check:
	cd desktop && npm run typecheck && npm test
