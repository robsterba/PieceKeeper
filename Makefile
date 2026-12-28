.PHONY: openapi release backend-lint backend-typecheck backend-test frontend-install frontend-test frontend-dev build up down logs backup e2e cloud-parity cloud-parity-down

# Backend ------------------------------------------------------------

openapi:  ## Regenerate backend/openapi.json (contract snapshot)
	cd backend && JWT_SECRET=snapshot uv run python -c "import json; from app.core.app import create_app; print(json.dumps(create_app().openapi(), indent=2, sort_keys=True))" > openapi.json

# The openapi.json snapshot embeds the app version, so a VERSION bump without
# a snapshot refresh fails the parity test in CI (seen after v0.24.0). Always
# bump through this target, never by editing VERSION directly.
release:  ## Bump the version: make release VERSION=x.y.z (refreshes openapi.json too)
	@test -n "$(VERSION)" || { echo "Usage: make release VERSION=x.y.z"; exit 1; }
	printf '%s' "$(VERSION)" > VERSION
	$(MAKE) openapi
	@echo "Bumped VERSION to $(VERSION) and refreshed backend/openapi.json — commit both together."

backend-lint:  ## Same gates as CI: lint + format check
	cd backend && uv run ruff check app alembic tests
	cd backend && uv run ruff format --check .

backend-typecheck:
	cd backend && uv run mypy app

backend-test:  ## Full suite with coverage (testcontainers Postgres required)
	cd backend && uv run pytest --cov=app --cov-report=term-missing --cov-fail-under=85

# Frontend -----------------------------------------------------------

frontend-install:
	cd frontend && npm install

frontend-test:
	cd frontend && npm test -- --run

frontend-dev:  ## Vite dev server (HMR), proxies /api to localhost:8000
	cd frontend && npm run dev

# Docker / E2E -------------------------------------------------------

build:
	docker compose build

up:
	docker compose up -d

down:
	docker compose down

logs:
	docker compose logs -f api worker

backup:  ## Run one backup now (needs the db up; writes ./backups)
	docker compose --profile backup run --rm backup /usr/local/bin/backup.sh

e2e:
	docker compose --profile lookup down -v --remove-orphans
	URL_LOOKUP_ALLOW_PRIVATE_TARGETS=true \
	LOOKUP_PROVIDERS='["http"]' \
	LOOKUP_HTTP_URL=http://lookup:8000/api/barcode \
	LOOKUP_BOOTSTRAP_IMPORT=/app/fixtures/sample-corpus.tsv \
	MSP_FIXTURE_ENABLED=true \
	MSP_BASE_URL=http://api:8000/msp-fixture \
	docker compose --profile lookup up -d --build --wait
	cd e2e && npm install && npx playwright install chromium && npx playwright test

# Cloud parity (plan §11/§12 Phase 5): boots the SAME image under the cloud
# compose file — external-style DB, S3-compatible storage (SeaweedFS), open
# registration — proving zero code divergence offline.
cloud-parity:
	docker compose build
	JWT_SECRET=$$(openssl rand -hex 32) docker compose -f compose.cloud.yaml --profile parity up -d --wait
	@echo "Cloud parity stack up: http://localhost:8000 (open registration)"

cloud-parity-down:
	docker compose -f compose.cloud.yaml --profile parity down -v --remove-orphans
