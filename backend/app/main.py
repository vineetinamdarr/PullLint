from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.db import init_db
from app.routes.auth import claim_router, router as auth_router
from app.routes.reviews import router as reviews_router
from app.routes.reviews_history import router as reviews_history_router
from app.routes.sniper import sniper_router, watchlists_router
from app.routes.webhooks import router as webhooks_router
from app.schemas import HealthResponse


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    init_db()
    yield


app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="Automated PR & static code review engine with deterministic risk scoring.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health", response_model=HealthResponse, tags=["system"])
def health_check() -> HealthResponse:
    return HealthResponse(
        status="ok",
        service=settings.app_name,
        version=settings.app_version,
    )


app.include_router(auth_router)
app.include_router(claim_router)
app.include_router(reviews_history_router)
app.include_router(watchlists_router)
app.include_router(sniper_router)
app.include_router(reviews_router)
app.include_router(webhooks_router)
